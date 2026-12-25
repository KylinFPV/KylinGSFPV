"""Shramko helper for DJI controllers: the DJI RC 2's sticks for the simulator page, on Windows with no driver change.

On Windows the RC 2's stick channel (USB interface 0, class FF.43.01) belongs to DJI's own libusb0 driver once DJI
Assistant 2 is installed, so Chrome cannot open it over WebUSB. This program reads the sticks through DJI's own
64-bit libusb0_dji.dll (the stage 1 read of lane rc2, docs/wip/rc2.md) and serves the six raw values on a WebSocket:

    ws://127.0.0.1:47310/

* Bound to 127.0.0.1 only: nothing on the network can reach it.
* Only the site https://gsfpv.flyreelstudio.eu and the staging site https://gsfpv-staging.flyreelstudio.eu may
  connect (the Origin header); http://localhost[:port] only with --dev. Only under the Host 127.0.0.1:<port> or
  localhost:<port> (a page on another name that points at 127.0.0.1 is refused).
* Read-only towards the controller: the only frame ever sent to it is the DUML stick request (set 06, id 01, empty
  payload), the frame the reference github.com/rusty407/dji-rc2-linux-joystick sends. Nothing is written to it.
* The controller is opened once at start (one stick answer, so the window can say whether it is read), then only
  while a page is connected, and let go when the last page leaves.
* Only the DJI RC 2 (USB 2CA3:1021) is opened. Another DJI device on DJI's driver (most of them are drones, goggles and
  air units) only with --other-dji, and never the drone 2CA3:0020.
* A second copy started while one runs says so in one line and ends (the port is taken).

Messages to the page (text, JSON):
    {"hello": "shramko-rc-bridge", "version": 1}       once, after the handshake
    {"state": "reading"}                               the controller answers
    {"state": "no-controller", "why": "..."}          not found, or it could not be opened (retried every 2 s)
    {"v": [roll, pitch, throttle, yaw, leftDial, rightDial]}   every stick answer, raw 364..1684, centre 1024

Usage:
    python rc_bridge.py [--port 47310] [--dll <libusb0_dji.dll>]
    python rc_bridge.py --replay <frames.json> [--wiggle]   (recorded frames of evidence/2026-11-13/rc2, no device)
    python rc_bridge.py --replay <record.jsonl> [--start S] [--end S]   (a --record file at its recorded pace)
Standard library only (Python 3.8 or newer).
"""
import argparse
import base64
import ctypes as C
import glob
import hashlib
import json
import math
import os
import socket
import struct
import sys
import threading
import time

PORT = 47310  # chosen for this bridge (unassigned by IANA); not a measured number
ALLOWED_ORIGINS = ("https://gsfpv.flyreelstudio.eu", "https://gsfpv-staging.flyreelstudio.eu")  # the site, staging
ALLOWED_LOCAL_ORIGIN_HOSTS = ("localhost",)  # http://localhost and http://localhost:<port>, only with --dev
SEND_TIMEOUT_S = 0.5  # a page that takes no data for this long is dropped (estimate: a reading page takes it at once)
MAX_CLIENT_FRAME = 125  # the page sends only close and ping, whose bodies are at most 125 bytes (RFC 6455 5.5)
RAW_MIN, RAW_MAX, RAW_MARGIN = 364, 1684, 40  # the reference's stick range; the margin is an estimate (dji-duml.ts)
VID, PID = 0x2CA3, 0x1021
NOT_CONTROLLERS = (0x0020,)  # DJI product ids never opened as a controller: 0x0020 is both the Avata 360 drone and DJI Goggles 3
POLL_S = 0.01  # one request every 10 ms: the reference's default 100 Hz, not measured here
REPLY_S = 0.1  # a request with no answer after this is given up (stage 1 saw every answer within 100 ms)
RETRY_S = 2.0  # look for the controller again after this (estimate)
SILENT_S = 1.0  # an open controller with no answer for this long is said lost and let go (estimate, review GR-4)
DEV_DESC_OFF = 1048  # usb_device.descriptor in libusb0_dji.dll 4.8.13 amd64, measured by layout_probe.py (stage 1)
BUS_DEVICES_OFF = 528  # usb_bus.devices in the same DLL, measured in stage 1
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"  # RFC 6455


# ---- DUML (the same frames as packages/input/src/dji-duml.ts) ----
def _table(poly):
    t = []
    for i in range(256):
        c = i
        for _ in range(8):
            c = (c >> 1) ^ poly if c & 1 else c >> 1
        t.append(c)
    return t


_CRC8 = _table(0x8C)
_CRC16 = _table(0x8408)


def crc8(b):
    c = 0x77
    for x in b:
        c = _CRC8[(x ^ c) & 0xFF]
    return c


def crc16(b):
    c = 0x3692
    for x in b:
        c = (c >> 8) ^ _CRC16[(x ^ c) & 0xFF]
    return c & 0xFFFF


def build(seq, sender=0x0A, receiver=0x06, typ=0x40, cset=0x06, cid=0x01, payload=b""):
    n = 13 + len(payload)
    b = bytearray(n)
    b[0] = 0x55
    struct.pack_into("<H", b, 1, n | (1 << 10))
    b[3] = crc8(b[:3])
    b[4], b[5] = sender, receiver
    struct.pack_into("<H", b, 6, seq & 0xFFFF)
    b[8], b[9], b[10] = typ, cset, cid
    b[11:11 + len(payload)] = payload
    struct.pack_into("<H", b, n - 2, crc16(b[:n - 2]))
    return bytes(b)


def parse(buf):
    """Whole frames out of `buf` (a bytearray, consumed); bad bytes are skipped one at a time."""
    out = []
    while buf:
        if buf[0] != 0x55:
            del buf[0]
            continue
        if len(buf) < 4:
            break
        if crc8(buf[:3]) != buf[3]:
            del buf[0]
            continue
        n = (buf[1] | (buf[2] << 8)) & 0x3FF
        if n < 13:
            del buf[0]
            continue
        if len(buf) < n:
            break
        if crc16(buf[:n - 2]) != (buf[n - 2] | (buf[n - 1] << 8)):
            del buf[0]
            continue
        out.append(bytes(buf[:n]))
        del buf[:n]
    return out


def stick_values(frame):
    """The six raw values of a stick reply (receiver 0x0a, response, set 06 id 01), else None."""
    if len(frame) < 13 or frame[5] != 0x0A or not frame[8] & 0x80 or frame[9] != 0x06 or frame[10] != 0x01:
        return None
    p = frame[11:-2]
    # only the recorded layout (packages/input/src/dji-duml.ts stickValues): byte 0 is 0, each value followed by its
    # channel number 1..6, every value in range; anything else is never sent to the page as stick positions
    if len(p) < 19 or p[0] != 0 or any(p[o + 2] != i + 1 for i, o in enumerate((1, 4, 7, 10, 13, 16))):
        return None
    v = [struct.unpack_from("<H", p, o)[0] for o in (1, 4, 7, 10, 13, 16)]
    return v if all(RAW_MIN - RAW_MARGIN <= x <= RAW_MAX + RAW_MARGIN for x in v) else None


def pick_device(ids, other=False):
    """Index of the device to open in a list of (vendor id, product id): the DJI RC 2 (2CA3:1021), else None. Only
    with `other` (the --other-dji option, the pilot's own choice) the first other DJI device that is not a drone (an
    untested DJI controller, sent only the stick request). DJI's driver also lists drones, goggles and air units, and
    the helper cannot see which of them has a stick channel, so none of them is asked by default (review CN-3)."""
    for i, (vid, pid) in enumerate(ids):
        if (vid, pid) == (VID, PID):
            return i
    if not other:
        return None
    for i, (vid, pid) in enumerate(ids):
        if vid == VID and pid not in NOT_CONTROLLERS:
            return i
    return None


def descriptor_ok(desc):
    """The 18 bytes read at DEV_DESC_OFF are a USB device descriptor (length 0x12, type 0x01): the DLL has the measured
    layout. Another libusb0_dji.dll version could put other memory there."""
    return len(desc) == 18 and desc[0] == 0x12 and desc[1] == 0x01


# ---- sources of stick values ----
class Closed(Exception):
    pass


READ_LINE = "Your DJI controller is read: the simulator gets its sticks. Leave this window open while you fly."


def plain(why):
    """The reason a source could not be read, in words for a pilot who is not a programmer."""
    w = (why or "").lower()
    if "not found" in w and "dll" in w:
        return "DJI Assistant 2 is not installed on this computer; install it from dji.com (the helper uses its USB driver)"
    if "layout" in w:
        return "this DJI Assistant 2 version is not known to the helper yet; please send this window's text to the author"
    if "busy" in w:
        return "DJI Assistant 2 (or another program) holds the controller; close DJI Assistant 2"
    if "no dji controller" in w:
        return "no DJI controller found; connect it with a data cable and switch it on"
    if "no answer" in w:
        return "the controller does not answer; switch it on, or unplug it and plug it in again"
    return "the controller cannot be opened; unplug it and plug it in again"


def first_look(factory, tries=50):
    """At start, before any page: open the source, ask until one stick answer comes (at most `tries` asks), let it go.
    (True, None) when it answered, else (False, the reason). Only the stick request is sent."""
    s = factory()
    try:
        s.open()
    except Closed as e:
        return False, str(e)
    try:
        for _ in range(tries):
            if s.read():
                return True, None
        return False, "no answer"
    except Closed as e:
        return False, str(e)
    finally:
        s.close()


def find_dll():
    roots = [os.environ[key] for key in ("ProgramFiles(x86)", "ProgramFiles") if os.environ.get(key)]
    for r in roots:
        for p in sorted(glob.glob(os.path.join(r, "DJI Product", "*", "Drivers", "Drivers_Other", "DJI_BULK", "amd64", "libusb0_dji.dll"))):
            return p
    return None


class DjiUsb:
    """The RC 2 through DJI's libusb0_dji.dll (64-bit). open() raises Closed with the reason when it cannot."""

    def __init__(self, dll, other=False):
        self.dll = dll
        self.other = other
        self.L = None
        self.h = None
        self.seq = 1
        self.pid = None
        self.untested = False
        self.rx = bytearray()
        self.rbuf = C.create_string_buffer(16384)

    def _lib(self):
        if self.L:
            return self.L
        if not self.dll or not os.path.exists(self.dll):
            raise Closed("libusb0_dji.dll of DJI Assistant 2 not found (use --dll)")
        L = C.CDLL(self.dll)
        L.usb_get_busses.restype = C.c_void_p
        L.usb_open.restype = C.c_void_p
        L.usb_open.argtypes = [C.c_void_p]
        for f in ("usb_close", "usb_set_configuration", "usb_claim_interface", "usb_release_interface", "usb_bulk_write", "usb_bulk_read"):
            getattr(L, f).restype = C.c_int
        L.usb_close.argtypes = [C.c_void_p]
        L.usb_set_configuration.argtypes = [C.c_void_p, C.c_int]
        L.usb_claim_interface.argtypes = [C.c_void_p, C.c_int]
        L.usb_release_interface.argtypes = [C.c_void_p, C.c_int]
        L.usb_bulk_write.argtypes = [C.c_void_p, C.c_int, C.c_char_p, C.c_int, C.c_int]
        L.usb_bulk_read.argtypes = [C.c_void_p, C.c_int, C.c_char_p, C.c_int, C.c_int]
        L.usb_strerror.restype = C.c_char_p
        L.usb_init()
        self.L = L
        return L

    def open(self):
        L = self._lib()
        L.usb_find_busses()
        L.usb_find_devices()
        bus, found = L.usb_get_busses(), []
        while bus:
            d = C.c_void_p.from_address(bus + BUS_DEVICES_OFF).value
            while d:
                desc = C.string_at(d + DEV_DESC_OFF, 18)
                if not descriptor_ok(desc):
                    raise Closed("this libusb0_dji.dll (%s) does not have the layout the bridge was measured with "
                                 "(4.8.13 amd64): please send us its version" % self.dll)
                vid, pid = struct.unpack_from("<HH", desc, 8)
                found.append((d, vid, pid))
                d = C.c_void_p.from_address(d).value  # usb_device.next
            bus = C.c_void_p.from_address(bus).value  # usb_bus.next
        i = pick_device([(vid, pid) for _, vid, pid in found], self.other)
        if i is None:
            raise Closed("no DJI controller (USB 2CA3:1021" + (" or another DJI controller" if self.other else "") + ") on DJI's driver: "
                         "plug it in with a data cable and switch it on")
        dev, _, pid = found[i]
        self.pid = pid
        self.untested = pid != PID
        h = L.usb_open(dev)
        if not h:
            raise Closed("usb_open: " + L.usb_strerror().decode(errors="replace"))
        if L.usb_set_configuration(h, 1) < 0 or L.usb_claim_interface(h, 0) < 0:
            why = L.usb_strerror().decode(errors="replace")
            L.usb_close(h)
            raise Closed("the stick channel is busy (close DJI Assistant 2 and try again): " + why)
        self.h = h
        self.rx = bytearray()

    def read(self):
        """Ask once; the six values of the answer, or None when none came within REPLY_S."""
        L, h = self.L, self.h
        want = self.seq
        pkt = build(want)
        self.seq = (self.seq + 1) & 0xFFFF
        if L.usb_bulk_write(h, 0x01, pkt, len(pkt), 200) < 0:
            raise Closed("write: " + L.usb_strerror().decode(errors="replace"))
        t0 = time.monotonic()
        while time.monotonic() - t0 < REPLY_S:
            k = L.usb_bulk_read(h, 0x81, self.rbuf, 16384, 20)
            if k <= 0:
                continue
            self.rx += self.rbuf.raw[:k]
            for f in parse(self.rx):
                v = stick_values(f)
                if v and struct.unpack_from("<H", f, 6)[0] == want:
                    return v
        return None

    def close(self):
        if self.h:
            self.L.usb_release_interface(self.h, 0)
            self.L.usb_close(self.h)
            self.h = None


class Replay:
    """Recorded frames (packages/input/test/fixtures/dji-rc2/frames-rest*.json) in a loop; --wiggle moves roll slowly."""

    def __init__(self, path, wiggle=False):
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        self.values = []
        for fr in doc["frames"]:
            for raw in parse(bytearray(bytes.fromhex(fr["hex"]))):
                v = stick_values(raw)
                if v:
                    self.values.append(v)
        if not self.values:
            raise ValueError("no stick replies in " + path)
        self.wiggle = wiggle
        self.i = 0
        self.t0 = time.monotonic()

    def open(self):
        self.i = 0

    def read(self):
        v = list(self.values[self.i % len(self.values)])
        self.i += 1
        if self.wiggle:  # 0.5 Hz, 300 of the 660 per side (a visible move on the check screen)
            v[0] = int(1024 + 300 * math.sin((time.monotonic() - self.t0) * math.pi))
        return v

    def close(self):
        pass


def is_record(path):
    """The file is a --record file (JSON lines with "t" and "v"), not a frames JSON document."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    m = json.loads(line)
                except ValueError:
                    return False
                return isinstance(m, dict) and "t" in m and "v" in m
    return False


def load_record(path, start_s=None, end_s=None):
    """The lines of a --record file as (ms from the first kept line, six values), between start_s and end_s seconds
    counted from the record's first line. A line that does not read (cut by a stop) is skipped."""
    rows = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                m = json.loads(line)
            except ValueError:
                continue
            v = m.get("v") if isinstance(m, dict) else None
            if isinstance(m.get("t"), int) and isinstance(v, list) and len(v) == 6:
                rows.append((m["t"], [int(x) for x in v]))
    if not rows:
        raise ValueError("no stick answers in " + path)
    t0 = rows[0][0]
    lo = t0 + (start_s or 0) * 1000
    hi = t0 + end_s * 1000 if end_s is not None else None
    kept = [(t, v) for t, v in rows if t >= lo and (hi is None or t < hi)]
    if not kept:
        raise ValueError("no stick answers between the given seconds in " + path)
    k0 = kept[0][0]
    return [(t - k0, v) for t, v in kept]


class RecordReplay:
    """A --record file played at its recorded pace from the moment a page connects (open): each read waits until the
    next answer's recorded time and returns its values, so the page gets what the controller sent, when it sent it.
    Once the record ends, nothing more comes (read returns None): the bridge then says the controller gave no answer,
    as when a controller is switched off. `clock` and `sleep` are for the tests."""

    paced = True  # the read loop must not add its own poll pause

    def __init__(self, path, start_s=None, end_s=None, clock=time.monotonic, sleep=time.sleep):
        self.rows = load_record(path, start_s, end_s)
        self.clock = clock
        self.sleep = sleep
        self.i = 0
        self.t0 = clock()

    def open(self):
        self.i = 0
        self.t0 = self.clock()

    def read(self):
        if self.i >= len(self.rows):
            self.sleep(POLL_S)
            return None
        t, v = self.rows[self.i]
        wait = t / 1000.0 - (self.clock() - self.t0)
        if wait > 0:
            self.sleep(wait)
        self.i += 1
        return list(v)

    def close(self):
        pass


# ---- WebSocket (RFC 6455, the subset a browser client needs) ----
def accept_key(key):
    return base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()


def origin_allowed(origin, dev=False):
    """The site and staging; http://localhost[:port] (a local build) only with --dev, so no other local page reads the
    sticks."""
    if origin in ALLOWED_ORIGINS:
        return True
    if dev and origin.startswith("http://"):
        host = origin[len("http://"):]
        name, _, port = host.partition(":")
        return name in ALLOWED_LOCAL_ORIGIN_HOSTS and (port == "" or (port.isdigit() and len(port) <= 5))
    return False


def host_allowed(host, port):
    return host in ("127.0.0.1:%d" % port, "localhost:%d" % port)


def frame(text, opcode=1):
    data = text.encode() if isinstance(text, str) else text
    n = len(data)
    head = bytes([0x80 | opcode]) + (bytes([n]) if n < 126 else bytes([126]) + struct.pack(">H", n) if n < 65536 else bytes([127]) + struct.pack(">Q", n))
    return head + data


def read_request(conn):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(4096)
        if not chunk:
            return None, {}
        data += chunk
        if len(data) > 16384:
            return None, {}
    lines = data.split(b"\r\n\r\n", 1)[0].decode("latin-1").split("\r\n")
    headers = {}
    for ln in lines[1:]:
        k, _, v = ln.partition(":")
        headers[k.strip().lower()] = v.strip()
    return lines[0], headers


class Recorder:
    """--record: one JSON line per stick answer passed on, {"t": ms since the bridge started, "v": the six raw values}.
    Nothing else from the device is written (no serial number, no other frame). Appends, so a restart adds to it."""

    def __init__(self, path):
        self.f = open(path, "a", encoding="ascii", newline="\n")
        self.t0 = time.monotonic()
        self.lock = threading.Lock()

    def write(self, v):
        line = json.dumps({"t": int((time.monotonic() - self.t0) * 1000), "v": [int(x) for x in v]}, separators=(",", ":"))
        with self.lock:
            if self.f.closed:
                return
            self.f.write(line + "\n")
            self.f.flush()

    def close(self):
        with self.lock:
            self.f.close()


class Bridge:
    def __init__(self, source_factory, port=PORT, log=lambda s: print(s, flush=True), dev=False, record=None):
        self.record = Recorder(record) if record else None
        self.source_factory = source_factory
        self.port = port
        self.dev = dev
        self.wlocks = {}  # one write lock per page, so a pong and a stick message never interleave
        self.log = log
        self.clients = set()
        self.lock = threading.Lock()
        self.stopped = threading.Event()
        self.sock = None
        self.state = None
        # the page last said connected: said again only after the state changed, so a page that reconnects every 2 s
        # while it waits for the controller does not push the one line that says what is missing out of the window
        self.said_page = None

    # -- clients --
    def send_all(self, msg):
        data = frame(json.dumps(msg, separators=(",", ":")))
        with self.lock:
            clients = [(c, self.wlocks.get(c)) for c in self.clients]
        # written outside the shared lock, each page with its own send timeout (SEND_TIMEOUT_S): a page that stops
        # reading is dropped and does not hold up the others (review RC2-R5)
        for c, wl in clients:
            try:
                with wl or threading.Lock():
                    c.sendall(data)
            except OSError:
                self.drop(c)

    def drop(self, c):
        with self.lock:
            self.clients.discard(c)
            self.wlocks.pop(c, None)
        try:
            c.close()
        except OSError:
            pass

    def set_state(self, state, why=None):
        if state != self.state:
            if self.state is not None:
                self.said_page = None  # the first state after a page came is that page's answer, not a change
            self.state = state
            if state == "reading":
                self.log(READ_LINE)
            else:
                self.log("Not reading the controller: %s (%s)" % (plain(why), why))
        msg = {"state": state}
        if why:
            msg["why"] = why
        self.send_all(msg)

    def handle(self, conn):
        try:
            conn.settimeout(5)
            line, hd = read_request(conn)
            origin = hd.get("origin", "")
            ok = (line is not None and line.startswith("GET / ") and hd.get("upgrade", "").lower() == "websocket"
                  and "sec-websocket-key" in hd and origin_allowed(origin, self.dev) and host_allowed(hd.get("host", ""), self.port))
            if not ok:
                conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                self.log("refused a connection from origin %r" % origin[:80])
                conn.close()
                return
            conn.sendall(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                          "Sec-WebSocket-Accept: %s\r\n\r\n" % accept_key(hd["sec-websocket-key"])).encode())
            conn.sendall(frame(json.dumps({"hello": "shramko-rc-bridge", "version": 1})))
            conn.settimeout(SEND_TIMEOUT_S)
            with self.lock:
                self.clients.add(conn)
                self.wlocks[conn] = threading.Lock()
            if origin != self.said_page:
                self.said_page = origin
                self.log("page connected: %s" % origin)
            self.client_loop(conn)
        except OSError:
            pass
        finally:
            self.drop(conn)

    def client_loop(self, conn):
        """Reads the page's frames: close, ping and pong only (the page sends nothing else). A data frame or a frame
        longer than MAX_CLIENT_FRAME closes the connection, so a page cannot make the bridge hold its bytes (RC2-R6)."""
        buf = b""
        while not self.stopped.is_set():
            try:
                chunk = conn.recv(4096)
            except socket.timeout:
                continue  # the socket's timeout is for sending (SEND_TIMEOUT_S); a quiet page is fine
            if not chunk:
                return
            buf += chunk
            while len(buf) >= 2:
                op, n, at = buf[0] & 0x0F, buf[1] & 0x7F, 2
                if op not in (8, 9, 10) or n > MAX_CLIENT_FRAME:
                    return
                if n == 126:
                    if len(buf) < 4:
                        break
                    n, at = struct.unpack(">H", buf[2:4])[0], 4
                elif n == 127:
                    if len(buf) < 10:
                        break
                    n, at = struct.unpack(">Q", buf[2:10])[0], 10
                masked = buf[1] & 0x80
                if len(buf) < at + (4 if masked else 0) + n:
                    break
                mask = buf[at:at + 4] if masked else b"\0\0\0\0"
                at += 4 if masked else 0
                body = bytes(b ^ mask[i % 4] for i, b in enumerate(buf[at:at + n]))
                buf = buf[at + n:]
                with self.wlocks.get(conn) or threading.Lock():
                    if op == 8:
                        conn.sendall(frame(body[:2], 8))
                        return
                    if op == 9:
                        conn.sendall(frame(body, 10))

    # -- the controller --
    def read_loop(self):
        src = None
        while not self.stopped.is_set():
            with self.lock:
                wanted = bool(self.clients)
            if not wanted:
                if src:
                    src.close()
                    src = None
                    self.state = None
                    self.log("controller let go (no page connected)")
                time.sleep(0.2)
                continue
            if src is None:
                s = self.source_factory()
                try:
                    s.open()
                    src = s
                    heard = time.monotonic()
                    if getattr(s, "untested", False):
                        self.log("an untested DJI controller (USB 2CA3:%04X): only the stick request is sent" % s.pid)
                    self.set_state("reading")
                except Closed as e:
                    self.set_state("no-controller", str(e))
                    self.stopped.wait(RETRY_S)
                    continue
            t0 = time.monotonic()
            try:
                v = src.read()
            except Closed as e:
                src.close()
                src = None
                self.set_state("no-controller", str(e))
                continue
            if v:
                heard = time.monotonic()
                if self.record:
                    self.record.write(v)
                self.send_all({"v": v})
            elif time.monotonic() - heard >= SILENT_S:
                # still on the bus but silent (asleep, another mode): say so, let it go, look again later
                src.close()
                src = None
                self.set_state("no-controller", "no answer")
                self.stopped.wait(RETRY_S)
                continue
            left = POLL_S - (time.monotonic() - t0)
            if left > 0 and not getattr(src, "paced", False):
                time.sleep(left)
        if src:
            src.close()

    def bind(self):
        """Takes the port (no page can connect before start). OSError when another program, most often a copy of this
        helper started earlier, holds it."""
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", self.port))
        except OSError:
            s.close()
            raise
        self.sock = s
        self.port = s.getsockname()[1]
        return self.port

    def start(self):
        if self.sock is None:
            self.bind()
        self.sock.listen(8)
        threading.Thread(target=self.read_loop, daemon=True).start()
        threading.Thread(target=self.accept_loop, daemon=True).start()
        return self.port

    def accept_loop(self):
        while not self.stopped.is_set():
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self.handle, args=(conn,), daemon=True).start()

    def stop(self):
        self.stopped.set()
        try:
            self.sock.close()
        except OSError:
            pass
        with self.lock:
            for c in list(self.clients):
                try:
                    c.close()
                except OSError:
                    pass
            self.clients.clear()
        if self.record:
            # the read loop may still write one line: give it its poll period before closing the file
            time.sleep(POLL_S * 2)
            self.record.close()


def main(argv=None):
    ap = argparse.ArgumentParser(description="Shramko RC bridge: DJI RC 2 sticks on ws://127.0.0.1 for the simulator page")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--dll", default=None, help="DJI's 64-bit libusb0_dji.dll (default: found under DJI Product)")
    ap.add_argument("--replay", default=None, help="instead of the controller: recorded frames JSON, or a --record "
                    "file (played at its recorded pace from the moment a page connects)")
    ap.add_argument("--wiggle", action="store_true", help="with --replay of frames JSON: move roll slowly")
    ap.add_argument("--start", type=float, default=None, help="with --replay of a --record file: start at this second")
    ap.add_argument("--end", type=float, default=None, help="with --replay of a --record file: stop at this second")
    ap.add_argument("--dev", action="store_true", help="also accept pages from http://localhost[:port] (a local build)")
    ap.add_argument("--record", default=None, help="append every stick answer passed on to this file, one JSON line "
                    "each: ms since start and the six raw values (tools/rc-bridge/analyze_record.py reads it)")
    ap.add_argument("--other-dji", action="store_true", help="when no DJI RC 2 is plugged in, also try another DJI "
                    "device on DJI's driver as a controller (untested; only the stick request is sent; never the drone 2CA3:0020)")
    a = ap.parse_args(argv)
    if a.replay and is_record(a.replay):
        load_record(a.replay, a.start, a.end)  # a file or a range with no answers stops here, before listening
        factory = lambda: RecordReplay(a.replay, a.start, a.end)  # noqa: E731
        what = "record replay of %s from %ss to %ss" % (a.replay, a.start or 0, "end" if a.end is None else a.end)
    elif a.replay:
        factory = lambda: Replay(a.replay, a.wiggle)  # noqa: E731
        what = "replay of " + a.replay
    else:
        if struct.calcsize("P") != 8:
            sys.exit("Use 64-bit Python: DJI's libusb0_dji.dll in the amd64 folder is 64-bit.")
        dll = a.dll or find_dll()
        factory = lambda: DjiUsb(dll, a.other_dji)  # noqa: E731
        what = ("DJI RC 2 or another DJI controller" if a.other_dji else "DJI RC 2") + " through " + str(dll)
    b = Bridge(factory, a.port, dev=a.dev, record=a.record)
    # the port is taken before the first look, so a second copy ends here and never opens the controller (review CN-8)
    try:
        b.bind()
    except OSError:
        if b.record:
            b.record.close()
        print("The helper is already running in another window (port %d is taken). This window can be closed." % a.port)
        sys.stdout.flush()
        return 1
    # the first look comes before listening, so a page cannot ask for the controller while it is open here
    ok, why = first_look(factory)
    port = b.start()
    print("Shramko helper for DJI controllers on ws://127.0.0.1:%d/ (%s)." % (port, what))
    if ok:
        print("Your DJI controller answers. Now open the simulator and press 'Connect my controller'.")
    else:
        print("Not reading the controller yet: %s (%s)." % (plain(why), why))
        print("This window keeps waiting; press 'Connect my controller' in the simulator when that is done.")
    print("Leave this window open while you fly; close it to stop.")
    sys.stdout.flush()
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        b.stop()


if __name__ == "__main__":
    sys.exit(main())
