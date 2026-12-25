// The live video recorder (docs/architecture-v03.md F.1, F.2; items 19 and 14; decisions D34, D36).
// Every scan records (since v0.7, D36: the pilot who records answers for the video), and every
// recorded frame carries the scene credit burned into the picture (scan, author, licence,
// KylinGSFPV; apps/fly/src/scene-facts.ts videoCredit), whole in a frame of any shape
// (cinema-credit.ts: shrunk, else broken into lines), so a clip shared anywhere keeps it.
// WebCodecs' VideoEncoder encodes; Mediabunny (MPL-2.0) only writes the MP4 container.
//
// 60 fps (item 19): the v0.2 recorder declared a 30 fps track and added every rendered frame, so a
// 60 Hz render wrote 29 duplicate timestamps a second (research-b 3.1, D-j). Here a FramePacer puts
// the rendered frames on a fixed 1/fps grid: each slot k gets the first frame within half a period
// of k/fps and is stamped exactly k/fps, so the file has a constant frame rate (DaVinci needs it).
// Missed slots (a render hitch, a render slower than the grid) repeat the previous frame, up to one
// second; a longer gap is dropped. Both are counted and shown after stop. (The design said two; on
// the owner's PC the page has 50-200 ms render hitches even without recording, and with two the
// 10 s check lost 41 slots: the file was no longer constant-rate. A repeat is what the screen showed.) The file goes to disk while it is written (StreamTarget, fastStart false) into
// the pilot's folder or the browser's own storage (OPFS); memory only as the last fallback, capped.
//
// Everything above the targets line is pure (no DOM, no clock): tools/bench/test/rec.test.ts.
// Mediabunny is loaded with the first recording, so the flight page can import this module.
import type * as Mediabunny from 'mediabunny';
import type { Output, Mp4OutputFormat, StreamTarget, StreamTargetChunk } from 'mediabunny';
import { creditFont, creditLayout } from './cinema-credit';
import type { CreditLayout } from './cinema-credit';

/** Mediabunny loads with the first recording: the flight page itself never needs it. */
let mediabunnyP: Promise<typeof Mediabunny> | null = null;
const mediabunny = (): Promise<typeof Mediabunny> => (mediabunnyP ??= import('mediabunny'));

export type RecFps = 30 | 60;
export type RecResolution = '1080p' | '1440p' | '2160p' | 'native';

// ------------------------------------------------------------------ pacing (pure)

/** What one rendered frame becomes: the slots to stamp now, and the slots lost before them. */
export interface PaceResult {
    /** ascending; the last one is this frame, any before it repeat the previous frame (missed slots) */
    slots: number[];
    /** missed slots beyond the repeat limit: not encoded at all (a gap in the file, counted) */
    dropped: number;
}

const NOTHING: PaceResult = Object.freeze({ slots: [], dropped: 0 }) as PaceResult;

/**
 * Rendered frames onto a fixed 1/fps grid (F.1). Slot k sits at t0 + k/fps, t0 being the first
 * frame. A frame takes every slot whose window [k - 1/2, k + 1/2) periods it has reached: at a
 * render as fast as the grid each frame takes one slot even when vsync jitters by a few ms; a
 * faster render leaves frames without a slot (not encoded); a slower one makes a frame reach
 * several slots, and the missed ones repeat the previous frame (at most `maxRepeat`, one second by
 * default, else dropped).
 */
export class FramePacer {
    readonly fps: number;
    readonly periodMs: number;
    readonly maxRepeat: number;
    private t0 = Number.NaN;
    private next = 0;
    private paused = false;
    private regrid = false;
    /** frames seen, frames that took no slot, slots stamped, repeated slots, dropped slots */
    rendered = 0;
    unused = 0;
    stamped = 0;
    duplicated = 0;
    dropped = 0;

    constructor(fps: RecFps, o: { maxRepeat?: number } = {}) {
        this.fps = fps;
        this.periodMs = 1000 / fps;
        this.maxRepeat = Math.max(0, Math.floor(o.maxRepeat ?? fps));
    }

    onRendered(nowMs: number): PaceResult {
        this.rendered++;
        if (this.paused || !Number.isFinite(nowMs)) {
            this.unused++;
            return NOTHING;
        }
        // the first frame, or the first after a pause: this frame is the next slot, the grid follows it
        if (Number.isNaN(this.t0) || this.regrid) {
            this.t0 = nowMs - this.next * this.periodMs;
            this.regrid = false;
        }
        const reach = Math.floor((nowMs - this.t0) / this.periodMs + 0.5);
        if (reach < this.next) {
            this.unused++;
            return NOTHING;
        }
        const missed = reach - this.next;
        const repeat = Math.min(missed, this.maxRepeat);
        const slots: number[] = [];
        for (let k = this.next; k < this.next + repeat; k++) slots.push(k);
        slots.push(reach);
        const dropped = missed - repeat;
        this.next = reach + 1;
        this.stamped += slots.length;
        this.duplicated += repeat;
        this.dropped += dropped;
        return { slots, dropped };
    }

    /** Slots passed so far (the next slot's index): the recording's length in frames. */
    get slotCount(): number {
        return this.next;
    }

    /**
     * While paused no frame takes a slot; the first frame after it takes the next slot and the grid
     * restarts there, so a pause (or a hidden tab) leaves neither a frozen stretch nor drops.
     */
    pause(on: boolean): void {
        if (on === this.paused) return;
        this.paused = on;
        if (!on) this.regrid = true;
    }

    get isPaused(): boolean {
        return this.paused;
    }
}

/** A slot's timestamp in microseconds (VideoFrame), exactly k/fps s up to the microsecond. */
export function slotUs(k: number, fps: number): number {
    return Math.round((k * 1_000_000) / fps);
}

// ------------------------------------------------------------------ names, sizes, rules (pure)

/** gsfpv-<scene>-<YYYYMMDD-HHMMSS>.mp4 in local time; n > 1 adds -n (two files in one second). */
export function recordingName(scene: string, d: Date, n = 1): string {
    const p = (x: number) => String(x).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const safe = scene.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'scene';
    return `gsfpv-${safe}-${stamp}${n > 1 ? `-${n}` : ''}.mp4`;
}

const RES_HEIGHT: Record<Exclude<RecResolution, 'native'>, number> = { '1080p': 1080, '1440p': 1440, '2160p': 2160 };

/**
 * The video size: the canvas as flown ('native'), or the canvas scaled to that height (the pilot
 * asked for a 1080p file; the frame governor may draw the canvas smaller). Even sizes: H.264 needs them.
 */
export function outputSize(canvasW: number, canvasH: number, res: RecResolution): { width: number; height: number } {
    const w = Math.max(2, Math.floor(canvasW)), h = Math.max(2, Math.floor(canvasH));
    const even = (x: number) => Math.max(2, Math.round(x) & ~1);
    if (res === 'native' || !(res in RES_HEIGHT)) return { width: even(w), height: even(h) };
    const target = RES_HEIGHT[res];
    return { width: even((w * target) / h), height: even(target) };
}

/** Bits per second for this size and rate: w x h x fps x 0.1 (F.1). */
export function bitrateFor(width: number, height: number, fps: number): number {
    return Math.round(width * height * fps * 0.1);
}

/** Chrome offers hardware H.264 at a declared 60 fps only up to 1920 x 1080 (research-b 3.2). */
export function declareFramerate(width: number, height: number): boolean {
    return width * height <= 1920 * 1080;
}

/** The flight events auto-record follows (the runner's SimEvent, reduced to what matters here). */
export type AutoEvent = { type: 'arm' } | { type: 'disarm'; reason: string } | { type: 'crash' } | { type: 'respawn' } | { type: string; reason?: string };

/**
 * When auto-record starts and stops (F.2): it starts at arm and stops 3 s after a disarm that is
 * not a crash. A crash stops it only when auto-respawn is off (then 3 s after it, so the crash is
 * in the clip); with auto-respawn on the pilot is put back and flies on in the same recording. A
 * respawn that leaves the craft disarmed (R while flying) counts as a disarm. Any arm in between
 * cancels a pending stop.
 */
export class AutoRecordRules {
    static readonly STOP_AFTER_MS = 3000;
    private stopAt: number | null = null;
    private crashed = false;

    /** 'start' at arm; stops come from tick(). */
    onEvent(e: AutoEvent, nowMs: number, autoRespawn: boolean): 'start' | null {
        switch (e.type) {
            case 'arm':
                this.stopAt = null;
                this.crashed = false;
                return 'start';
            case 'disarm':
                if (e.reason === 'crash') {
                    this.crashed = true;
                    if (!autoRespawn) this.stopAt = nowMs + AutoRecordRules.STOP_AFTER_MS;
                } else this.stopAt = nowMs + AutoRecordRules.STOP_AFTER_MS;
                return null;
            case 'respawn':
                // an arm that keeps the craft armed follows in the same step and cancels this
                if (!(this.crashed && autoRespawn) && this.stopAt === null) this.stopAt = nowMs + AutoRecordRules.STOP_AFTER_MS;
                return null;
            default:
                return null;
        }
    }

    /** 'stop' once a pending stop is due. */
    tick(nowMs: number): 'stop' | null {
        if (this.stopAt !== null && nowMs >= this.stopAt) {
            this.stopAt = null;
            return 'stop';
        }
        return null;
    }

    get pendingStopAt(): number | null {
        return this.stopAt;
    }

    reset(): void {
        this.stopAt = null;
        this.crashed = false;
    }
}

// ------------------------------------------------------------------ targets: where the file goes

/** The File System Access parts that TypeScript's DOM library does not have (Chromium only). */
interface PermissionHandle {
    queryPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
    requestPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
interface DirectoryEntries {
    values?(): AsyncIterable<FileSystemHandle>;
}

export type FolderAccess = PermissionState | 'unsupported';

/** queryPermission readwrite, before every start (Chrome may revoke it after long background time). */
export async function folderAccess(dir: FileSystemDirectoryHandle): Promise<FolderAccess> {
    const h = dir as FileSystemDirectoryHandle & PermissionHandle;
    if (!h.queryPermission) return 'granted'; // OPFS-style handles without the call: always writable
    try {
        return await h.queryPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

/** requestPermission readwrite; only inside a click or key press (radio input cannot grant it). */
export async function askFolderAccess(dir: FileSystemDirectoryHandle): Promise<FolderAccess> {
    const h = dir as FileSystemDirectoryHandle & PermissionHandle;
    if (!h.requestPermission) return folderAccess(dir);
    try {
        return await h.requestPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

/** The OS folder picker (Chromium desktop); null where there is none (Firefox, Safari, phones). */
export function folderPicker(): ((o: { id: string; mode: 'readwrite'; startIn: string }) => Promise<FileSystemDirectoryHandle>) | null {
    const w = globalThis as unknown as { showDirectoryPicker?: (o: { id: string; mode: 'readwrite'; startIn: string }) => Promise<FileSystemDirectoryHandle> };
    return typeof w.showDirectoryPicker === 'function' ? w.showDirectoryPicker.bind(globalThis) : null;
}

export interface RecordSink {
    write(chunk: { data: Uint8Array; position: number }): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
}

export interface RecordTarget {
    /** folder: the pilot's folder; browser: the origin's private storage (OPFS); memory: RAM, capped */
    readonly kind: 'folder' | 'browser' | 'memory';
    /** the folder's name for the pilot ('folder'), else '' */
    readonly folder: string;
    open(name: string): Promise<RecordSink>;
    exists(name: string): Promise<boolean>;
    /** the written file, to offer after stop or to move into the folder later */
    file(name: string): Promise<Blob | null>;
    remove(name: string): Promise<void>;
    describe(): string;
}

function canWrite(): boolean {
    const p = (globalThis as unknown as { FileSystemFileHandle?: { prototype: object } }).FileSystemFileHandle?.prototype;
    return !!p && 'createWritable' in p;
}

/** Into a directory: the pilot's folder, or the OPFS one. Writes go to a swap file until close(). */
function dirTarget(kind: 'folder' | 'browser', getDir: () => Promise<FileSystemDirectoryHandle>, folder: string): RecordTarget {
    return {
        kind,
        folder,
        async open(name) {
            const dir = await getDir();
            const fh = await dir.getFileHandle(name, { create: true });
            const ws = await fh.createWritable({ keepExistingData: false });
            return {
                write: (c) => ws.write({ type: 'write', data: c.data as Uint8Array<ArrayBuffer>, position: c.position }),
                close: () => ws.close(),
                async abort() {
                    try { await ws.abort(); } catch { /* already closed */ }
                    try { await dir.removeEntry(name); } catch { /* never created */ }
                }
            };
        },
        async exists(name) {
            try {
                await (await getDir()).getFileHandle(name);
                return true;
            } catch {
                return false;
            }
        },
        async file(name) {
            try {
                return await (await (await getDir()).getFileHandle(name)).getFile();
            } catch {
                return null;
            }
        },
        async remove(name) {
            try { await (await getDir()).removeEntry(name); } catch { /* gone */ }
        },
        describe: () => (kind === 'folder' ? folder : 'browser storage')
    };
}

/** The pilot's chosen folder (its permission already granted). */
export function folderTarget(dir: FileSystemDirectoryHandle): RecordTarget {
    return dirTarget('folder', async () => dir, dir.name);
}

/** The folder in OPFS where recordings wait when no folder can be written. */
export const OPFS_DIR = 'recordings';

/** The origin private file system (Chrome, Firefox, Safari): no picker, offered after stop. */
export function opfsTarget(): RecordTarget | null {
    const sm = (globalThis as unknown as { navigator?: { storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> } } }).navigator?.storage;
    if (!sm?.getDirectory || !canWrite()) return null;
    let dir: Promise<FileSystemDirectoryHandle> | null = null;
    return dirTarget('browser', () => (dir ??= sm.getDirectory!().then((root) => root.getDirectoryHandle(OPFS_DIR, { create: true }))), '');
}

/**
 * The last fallback: the file in memory, offered after stop. Mediabunny warns that large outputs in
 * RAM can crash the page, so the recorder stops it at its cap (2 min, F.1).
 */
export function memoryTarget(): RecordTarget {
    const files = new Map<string, Blob>();
    return {
        kind: 'memory',
        folder: '',
        async open(name) {
            let buf = new Uint8Array(1 << 20);
            let size = 0;
            return {
                async write(c) {
                    const end = c.position + c.data.byteLength;
                    if (end > buf.length) {
                        let n = buf.length;
                        while (n < end) n *= 2;
                        const grown = new Uint8Array(n);
                        grown.set(buf.subarray(0, size));
                        buf = grown;
                    }
                    buf.set(c.data, c.position);
                    size = Math.max(size, end);
                },
                async close() {
                    files.set(name, new Blob([buf.slice(0, size)], { type: 'video/mp4' }));
                    buf = new Uint8Array(0);
                },
                async abort() {
                    buf = new Uint8Array(0);
                }
            };
        },
        exists: async (name) => files.has(name),
        file: async (name) => files.get(name) ?? null,
        remove: async (name) => { files.delete(name); },
        describe: () => 'memory'
    };
}

/** Copies a finished recording into another target and removes the source (browser -> folder). */
export async function moveRecording(from: RecordTarget, name: string, to: RecordTarget): Promise<boolean> {
    const blob = await from.file(name);
    if (!blob) return false;
    const sink = await to.open(name);
    try {
        const reader = blob.stream().getReader();
        let pos = 0;
        for (;;) {
            const r = await reader.read();
            if (r.done) break;
            await sink.write({ data: r.value, position: pos });
            pos += r.value.byteLength;
        }
        await sink.close();
    } catch (e) {
        await sink.abort();
        throw e;
    }
    await from.remove(name);
    return true;
}

/** Keeps the newest `keep` recordings in the browser's storage (they count against its quota). */
export async function pruneBrowserRecordings(keep: number): Promise<number> {
    const t = opfsTarget();
    if (!t) return 0;
    const sm = (navigator as Navigator & { storage: { getDirectory(): Promise<FileSystemDirectoryHandle> } }).storage;
    try {
        const dir = await (await sm.getDirectory()).getDirectoryHandle(OPFS_DIR, { create: true });
        const values = (dir as FileSystemDirectoryHandle & DirectoryEntries).values?.();
        if (!values) return 0;
        const files: { name: string; t: number }[] = [];
        for await (const h of values) if (h.kind === 'file' && h.name.endsWith('.mp4')) files.push({ name: h.name, t: (await (h as FileSystemFileHandle).getFile()).lastModified });
        files.sort((a, b) => b.t - a.t);
        let n = 0;
        for (const f of files.slice(keep)) {
            await t.remove(f.name);
            n++;
        }
        return n;
    } catch {
        return 0;
    }
}

// ------------------------------------------------------------------ the picture, made on the engine's GPU

/** WebGPU flags (the TypeScript DOM library has the types but not these constants). */
const TEX_COPY_SRC = 0x01, TEX_COPY_DST = 0x02, TEX_BINDING = 0x04, TEX_RENDER = 0x10;
const BUF_MAP_READ = 0x01, BUF_COPY_SRC = 0x04, BUF_COPY_DST = 0x08, BUF_UNIFORM = 0x40, BUF_STORAGE = 0x80;
const MAP_READ = 1;
/**
 * Pictures being read back at most: all of them busy means the encoder path is behind (the slot is
 * held). A readback comes back when the GPU has done the frame and the main thread has run its
 * callback: with a scan streaming (the main thread busy) that took over 4 frames often enough to
 * hold 5-16 % of the slots (W4-1, R6). Up to 8 while they total at most 24 MB (1080p: 2.8 MB each),
 * never fewer than 4 (4K: 12 MB each).
 */
export function readbacksFor(bytes: number): number {
    return Math.max(4, Math.min(8, Math.floor((24 * 1024 * 1024) / Math.max(1, bytes))));
}
/** The I420 pictures are BT.709, limited range. */
const REC709: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

/**
 * The canvas scaled to the video size with the credit laid over it, as I420: one invocation writes
 * 8 x 2 pixels (four words of Y, one of U, one of V). Rows are strideY bytes (width rounded up to 8).
 */
const I420_WGSL = /* wgsl */ `
struct Params { outW: u32, outH: u32, strideY: u32, cx: u32, cy: u32, cw: u32, ch: u32, pad: u32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var credit: texture_2d<f32>;
@group(0) @binding(3) var<uniform> p: Params;
@group(0) @binding(4) var<storage, read_write> outb: array<u32>;

fn pixel(x: u32, y: u32) -> vec3f {
    let uv = (vec2f(f32(x), f32(y)) + vec2f(0.5)) / vec2f(f32(p.outW), f32(p.outH));
    var c = clamp(textureSampleLevel(src, samp, uv, 0.0).rgb, vec3f(0.0), vec3f(1.0));
    if (x >= p.cx && x < p.cx + p.cw && y >= p.cy && y < p.cy + p.ch) {
        let k = textureLoad(credit, vec2u(x - p.cx, y - p.cy), 0);
        c = mix(c, k.rgb, k.a);
    }
    return c;
}

fn byte(v: f32) -> u32 { return u32(clamp(round(v), 0.0, 255.0)); }

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    if (id.x * 8u >= p.strideY || id.y * 2u >= p.outH) { return; }
    var ys = array<u32, 4>(0u, 0u, 0u, 0u);
    var acc = array<vec3f, 4>(vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0));
    for (var r = 0u; r < 2u; r++) {
        for (var i = 0u; i < 8u; i++) {
            let c = pixel(min(id.x * 8u + i, p.outW - 1u), id.y * 2u + r);
            ys[r * 2u + i / 4u] |= byte(16.0 + 219.0 * dot(c, vec3f(0.2126, 0.7152, 0.0722))) << (8u * (i % 4u));
            acc[i / 2u] += c;
        }
    }
    var u = 0u;
    var v = 0u;
    for (var j = 0u; j < 4u; j++) {
        let a = acc[j] * 0.25;
        u |= byte(128.0 + 224.0 * dot(a, vec3f(-0.1146, -0.3854, 0.5))) << (8u * j);
        v |= byte(128.0 + 224.0 * dot(a, vec3f(0.5, -0.4542, -0.0458))) << (8u * j);
    }
    let wY = p.strideY / 4u;
    for (var r = 0u; r < 2u; r++) {
        let at = (id.y * 2u + r) * wY + id.x * 2u;
        outb[at] = ys[r * 2u];
        outb[at + 1u] = ys[r * 2u + 1u];
    }
    let wC = p.strideY / 8u;
    let uBase = p.strideY * p.outH / 4u;
    let vBase = uBase + wC * (p.outH / 2u);
    outb[uBase + id.y * wC + id.x] = u;
    outb[vBase + id.y * wC + id.x] = v;
}`;

interface Rect { x: number; y: number; w: number; h: number }

/** A picture read back from the GPU, and the credit strip's luminance spread when it was measured. */
interface GpuPicture { frame: VideoFrame; stripStd: number | null }

/**
 * The video picture made on the engine's own WebGPU device (item 19). Measured on the owner's PC
 * (probe-rec-encoder.ts, the page drawing at 60 Hz on a 30 Hz display): a VideoFrame made from a
 * canvas reaches Chrome's hardware encoder through a copy on the GPU process' main thread, and while
 * that thread is busy the copies got one turn per display refresh (30 a second, 10-20 at worst, for
 * tens of seconds at a time), whatever the encoder settings; frames in CPU memory went in at 60 a
 * second, and so did this path: the drawn frame copied, scaled, the credit laid over and turned into
 * I420 in one compute pass on the engine's device, read back (mapAsync, not blocking), and handed
 * to the encoder as a frame in memory (2.8 MB at 1080p).
 */
class GpuPictures {
    readonly width: number;
    readonly height: number;
    private readonly strideY: number;
    private readonly bytes: number;
    private readonly out: GPUBuffer;
    private readonly params: GPUBuffer;
    private readonly sampler: GPUSampler;
    private readonly creditTex: GPUTexture;
    private readonly pool: GPUBuffer[] = [];
    private readonly free: GPUBuffer[] = [];
    private src: GPUTexture | null = null;
    private bind: GPUBindGroup | null = null;

    private constructor(private readonly device: GPUDevice, private readonly ctx: GPUCanvasContext, private readonly pipeline: GPUComputePipeline, width: number, height: number, credit: OffscreenCanvas, private readonly rect: Rect) {
        this.width = width;
        this.height = height;
        this.strideY = Math.ceil(width / 8) * 8;
        this.bytes = this.strideY * height * 1.5;
        const d = device;
        this.out = d.createBuffer({ size: this.bytes, usage: BUF_STORAGE | BUF_COPY_SRC });
        this.params = d.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST });
        d.queue.writeBuffer(this.params, 0, new Uint32Array([width, height, this.strideY, rect.x, rect.y, rect.w, rect.h, 0]));
        this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
        this.creditTex = d.createTexture({ size: [Math.max(1, rect.w), Math.max(1, rect.h)], format: 'rgba8unorm', usage: TEX_BINDING | TEX_COPY_DST | TEX_RENDER });
        if (rect.w > 0 && rect.h > 0) d.queue.copyExternalImageToTexture({ source: credit }, { texture: this.creditTex }, [rect.w, rect.h]);
        for (let i = 0, n = readbacksFor(this.bytes); i < n; i++) {
            const b = d.createBuffer({ size: this.bytes, usage: BUF_MAP_READ | BUF_COPY_DST });
            this.pool.push(b);
            this.free.push(b);
        }
    }

    /** For a canvas the engine draws with WebGPU (its texture copyable); null otherwise (the 2D canvas path then). */
    static async create(canvas: HTMLCanvasElement | undefined, width: number, height: number, credit: OffscreenCanvas, rect: Rect): Promise<GpuPictures | null> {
        try {
            if (!canvas || typeof canvas.getContext !== 'function' || typeof GPUCanvasContext === 'undefined') return null;
            const ctx = canvas.getContext('webgpu') as GPUCanvasContext | null;
            const conf = ctx?.getConfiguration?.();
            if (!ctx || !conf || !((conf.usage ?? 0) & TEX_COPY_SRC)) return null;
            const pipeline = await conf.device.createComputePipelineAsync({ layout: 'auto', compute: { module: conf.device.createShaderModule({ code: I420_WGSL }), entryPoint: 'main' } });
            return new GpuPictures(conf.device, ctx, pipeline, width, height, credit, rect);
        } catch {
            return null;
        }
    }

    /** A readback is free: a picture can be started now. */
    get ready(): boolean {
        return this.free.length > 0;
    }

    /** Starts the picture of the frame the engine just drew (it is only there in this task); null when every readback is busy. */
    capture(measureStrip: boolean): Promise<GpuPicture> | null {
        const buf = this.free.pop();
        if (!buf) return null;
        const d = this.device;
        const tex = this.ctx.getCurrentTexture();
        if (!this.src || this.src.width !== tex.width || this.src.height !== tex.height) {
            this.src?.destroy();
            this.src = d.createTexture({ size: [tex.width, tex.height], format: tex.format, usage: TEX_BINDING | TEX_COPY_DST });
            this.bind = d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
                { binding: 0, resource: this.src.createView() },
                { binding: 1, resource: this.sampler },
                { binding: 2, resource: this.creditTex.createView() },
                { binding: 3, resource: { buffer: this.params } },
                { binding: 4, resource: { buffer: this.out } }
            ] });
        }
        const enc = d.createCommandEncoder();
        enc.copyTextureToTexture({ texture: tex }, { texture: this.src }, [tex.width, tex.height]);
        const pass = enc.beginComputePass();
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, this.bind!);
        pass.dispatchWorkgroups(Math.ceil(this.strideY / 64), Math.ceil(this.height / 16));
        pass.end();
        enc.copyBufferToBuffer(this.out, 0, buf, 0, this.bytes);
        d.queue.submit([enc.finish()]);
        return buf.mapAsync(MAP_READ).then(() => {
            try {
                const data = new Uint8Array(buf.getMappedRange());
                const sY = this.strideY, sC = sY / 2, h = this.height;
                const stripStd = measureStrip ? this.stripStd(data) : null;
                const frame = new VideoFrame(data, {
                    format: 'I420', codedWidth: this.width, codedHeight: h, timestamp: 0, colorSpace: REC709,
                    layout: [{ offset: 0, stride: sY }, { offset: sY * h, stride: sC }, { offset: sY * h + sC * (h / 2), stride: sC }]
                });
                return { frame, stripStd };
            } finally {
                buf.unmap();
                this.free.push(buf);
            }
        });
    }

    /** Luminance spread of the credit strip, from the picture's Y plane (the acceptance's check that the credit is there). */
    private stripStd(y: Uint8Array): number {
        const r = this.rect;
        let s = 0, s2 = 0, n = 0;
        for (let row = r.y; row < r.y + r.h; row += 2) {
            for (let x = r.x; x < r.x + r.w; x += 4) {
                const L = (y[row * this.strideY + x] - 16) / 219;
                s += L; s2 += L * L; n++;
            }
        }
        const m = s / Math.max(1, n);
        return Math.sqrt(Math.max(0, s2 / Math.max(1, n) - m * m));
    }

    /** After the last picture came back. */
    destroy(): void {
        for (const b of this.pool) b.destroy();
        this.out.destroy();
        this.params.destroy();
        this.creditTex.destroy();
        this.src?.destroy();
    }
}

// ------------------------------------------------------------------ RECORDER (WebCodecs + Mediabunny)

/** One written file. */
export interface RecordedFile {
    name: string;
    bytes: number;
    frames: number;
    seconds: number;
}

export interface RecorderInfo {
    codec: string;
    width: number;
    height: number;
    fps: number;
    /** frames in the files (slots stamped) */
    frames: number;
    bytes: number;
    seconds: number;
    /** slots that repeat the previous picture, and slots with no picture at all (gaps, a busy encoder) */
    duplicated: number;
    /** of the repeated slots, those held because the encoder was behind (the rest: the render missed them) */
    heldForEncoder: number;
    /** of those held: every GPU readback still out (the GPU behind), or the encoder's queue full */
    heldWhy?: { readback: number; encoder: number };
    dropped: number;
    /** the last file's name, and every file of this recording (a long one is split) */
    file: string;
    files: RecordedFile[];
    where: RecordTarget['kind'];
    folder: string;
    /** why it ended without a stop from the pilot: the memory cap, or an error (disk full, access lost) */
    ended: 'stop' | 'cap' | 'error';
    error?: string;
    /** where the pictures were made: on the engine's WebGPU device, or through a 2D canvas */
    picture: 'webgpu' | '2d';
}

export interface RecorderOptions {
    width: number;
    height: number;
    fps: RecFps;
    credit: string;
    target: RecordTarget;
    /** the scene id, for the file names */
    scene: string;
    /** a new file every this many minutes (recording.splitMin) */
    splitMin?: number;
    /** stop by itself after this long (the memory target) */
    capSeconds?: number;
    /** wall clock for the names (tests) */
    now?: () => Date;
    /**
     * Test only, the negative control of F.5: v0.2's path. Every rendered frame is encoded with its
     * own render time into a track declared at 30 fps, which Mediabunny snaps to 1/30 s.
     */
    legacyV02?: boolean;
    /** the engine's canvas: when it is drawn with WebGPU, the pictures are made on its device (GpuPictures) */
    canvas?: HTMLCanvasElement;
    /**
     * The video export from the flight log (F.3): no pacing, every addExact() is the next slot with
     * a new picture; nothing is repeated or dropped, the caller waits while canTake is false.
     */
    exact?: boolean;
}

/**
 * How the encoder is asked, in order (item 19). Measured on the owner's PC (RTX 4090, Chrome 154,
 * 1728 x 1080 H.264, the page drawing at 60 Hz; tools/bench/src/probe-rec-encoder.ts): with no
 * hardwareAcceleration given and latencyMode 'quality' Chrome's encoder put out 30 frames a second
 * however fast it was fed, so a 60 fps recording repeated every other picture; 'prefer-hardware'
 * takes 188 a second, and 'realtime' with no preference 190. Where there is no hardware encoder,
 * 'realtime' is the mode made to keep up with a live source.
 */
const ENCODER_MODES: readonly Pick<VideoEncoderConfig, 'hardwareAcceleration' | 'latencyMode'>[] = [
    { hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality' },
    { hardwareAcceleration: 'no-preference', latencyMode: 'realtime' }
];

/** Encoder settings for this size: H.264 first (plays everywhere), VP9 as a fallback (D34); the hardware encoder first. */
async function pickCodec(width: number, height: number, fps: number): Promise<{ muxCodec: 'avc' | 'vp9'; config: VideoEncoderConfig } | null> {
    const candidates: { muxCodec: 'avc' | 'vp9'; codec: string }[] = [
        { muxCodec: 'avc', codec: 'avc1.640033' }, // High 5.1: up to 4K
        { muxCodec: 'avc', codec: 'avc1.640032' },
        { muxCodec: 'avc', codec: 'avc1.42003e' },
        { muxCodec: 'vp9', codec: 'vp09.00.51.08' }
    ];
    const declare = declareFramerate(width, height);
    for (const c of candidates) for (const mode of ENCODER_MODES) {
        // above 1920 x 1080 the hardware encoder refuses a declared 60 fps: leave it out there
        for (const withRate of declare ? [true, false] : [false]) {
            const config: VideoEncoderConfig = { codec: c.codec, width, height, bitrate: bitrateFor(width, height, fps), ...mode, ...(withRate ? { framerate: fps } : {}) };
            try {
                const s = await VideoEncoder.isConfigSupported(config);
                if (s.supported) return { muxCodec: c.muxCodec, config };
            } catch { /* try the next one */ }
        }
    }
    return null;
}

/** A key frame every 120 frames (2 s at 60 fps). */
const KEY_EVERY = 120;
/**
 * Pictures waiting in the encoder before a new one is given up (never stall the flight; each holds a
 * copy of the frame). Repeats share their picture with the frame they repeat, so only the total of
 * them is bounded. Measured on the owner's PC (H.264 hardware, 1728 x 1080): the encoder takes a few
 * hundred ms to start, and the queue as the page sees it lags while the main thread is busy; with a
 * bound of 16 calls that counted repeats too, a 30 Hz render with one repeat per frame lost every
 * other slot for the first 2 s.
 */
const PENDING_PICTURES_MAX = 30;
const PENDING_CALLS_MAX = 240;
/** v0.2's bound (the test-only control keeps v0.2's behaviour) */
const LEGACY_QUEUE_MAX = 8;

/** Chrome took back an encoder nobody fed for a while: "Codec reclaimed due to inactivity" (a QuotaExceededError). */
export function isReclaimed(e: unknown): boolean {
    const x = e as { name?: unknown; message?: unknown } | null | undefined;
    return !!x && (x.name === 'QuotaExceededError' || /reclaim/i.test(String(x.message ?? '')));
}

/** Times one file's encoder may be made again after Chrome reclaimed it. */
const REVIVALS_MAX = 8;

/**
 * Keeps a file's encoder alive across Chrome's reclaim (v0.9, the owner's item 3b: an export that waited
 * 10 minutes for its first frame lost its encoder: "Codec reclaimed due to inactivity"). Chrome reclaims
 * a codec that was idle for a while (a frame waiting for the scan, a hidden tab), which is only safe to
 * replace when nothing is in it: then a new encoder with the same settings goes on, its first frame a key
 * frame. The MP4 holds the first encoder's description of the stream, so the new encoder's must be the
 * same bytes (it is for the same settings on the same machine); if not, the file cannot go on and fails
 * with that reason. Pure bookkeeping: Part makes the encoders (both in tools/bench/test/encoder-revival.test.ts).
 */
export class EncoderRevival {
    revivals = 0;
    private keyNext = false;
    private checkNext = false;
    private first: Uint8Array | null = null;

    constructor(private readonly max = REVIVALS_MAX) {}

    /** The encoder failed with `e` while `inFlight` encodes were in it: true = make a new one and go on. */
    onError(e: unknown, inFlight: number): boolean {
        if (!isReclaimed(e) || inFlight > 0 || this.revivals >= this.max) return false;
        this.revivals++;
        this.keyNext = true;
        this.checkNext = true;
        return true;
    }

    /** Each packet's metadata: null when the stream goes on, else why it cannot. */
    onOutput(meta: EncodedVideoChunkMetadata | undefined): string | null {
        const d = meta?.decoderConfig?.description;
        const bytes = d ? new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : (d as ArrayBuffer).slice(0)) : null;
        if (this.checkNext && meta?.decoderConfig) {
            this.checkNext = false;
            const a = this.first;
            if (a && bytes && (a.length !== bytes.length || a.some((v, i) => v !== bytes[i]))) return 'the video encoder came back with other settings';
        }
        // the stream's description is the first one any encoder gave (also one made again before any packet)
        if (!this.first && bytes) this.first = bytes;
        return null;
    }

    /** The next frame must be a key frame (the first one of a new encoder). */
    takeKey(): boolean {
        const k = this.keyNext;
        this.keyNext = false;
        return k;
    }
}

/**
 * One file: its own encoder and MP4 output, so a split never waits for the previous file. Exported for
 * tools/bench/test/encoder-revival.test.ts (a fake encoder and Mediabunny drive the reclaim path).
 */
export class Part {
    readonly firstSlot: number;
    name = '';
    frames = 0;
    bytes = 0;
    failed: unknown = null;
    private readonly output: Output<Mp4OutputFormat, StreamTarget>;
    /** made again when Chrome reclaims it idle (EncoderRevival) */
    private encoder: VideoEncoder;
    private readonly revival = new EncoderRevival();
    private writes: Promise<void>;
    private readonly sink: Promise<RecordSink>;
    /** per encode call still in the encoder, in order: does it carry a picture of its own (not a repeat) */
    private readonly inFlight: boolean[] = [];
    /** encode calls with a picture of their own still in the encoder */
    pendingPictures = 0;
    /** packets the encoder gave back; fewer than `frames` when it dropped some ('realtime' may) */
    packets = 0;

    constructor(mb: typeof Mediabunny, firstSlot: number, name: Promise<string>, target: RecordTarget, muxCodec: 'avc' | 'vp9', config: VideoEncoderConfig, trackFps: number, onError: (e: unknown) => void) {
        this.firstSlot = firstSlot;
        this.sink = name.then((n) => { this.name = n; return target.open(n); });
        this.sink.catch(() => { /* reported through the stream */ });
        const sink = this.sink;
        const ws = new WritableStream<StreamTargetChunk>({
            write: async (c) => {
                await (await sink).write({ data: c.data, position: c.position });
                this.bytes = Math.max(this.bytes, c.position + c.data.byteLength);
            },
            close: async () => { await (await sink).close(); },
            abort: async () => { try { await (await sink).abort(); } catch { /* nothing to remove */ } }
        });
        // fastStart false: mdat first, moov at the end, so nothing waits in memory for the whole file
        this.output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: false }), target: new mb.StreamTarget(ws, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
        const track = new mb.EncodedVideoPacketSource(muxCodec);
        this.output.addVideoTrack(track, { frameRate: trackFps });
        const started = this.output.start();
        this.writes = started;
        const fail = (e: unknown) => {
            if (this.failed === null) {
                this.failed = e ?? new Error('recording failed');
                onError(this.failed);
            }
        };
        started.catch(fail);
        // packets must reach the container in decode order: chain the writes
        const init: VideoEncoderInit = {
            output: (chunk, meta) => {
                if (this.inFlight.shift()) this.pendingPictures--;
                const why = this.revival.onOutput(meta);
                if (why) return fail(new Error(why));
                this.packets++;
                const pkt = mb.EncodedPacket.fromEncodedChunk(chunk);
                this.writes = this.writes.then(() => track.add(pkt, meta)).catch(fail);
            },
            error: (e) => {
                // Chrome reclaimed it while idle and nothing was in it: the same encoder again, nothing lost
                if (!this.revival.onError(e, this.inFlight.length)) return fail(e);
                this.encoder = new VideoEncoder(init);
                this.encoder.configure(config);
            }
        };
        this.encoder = new VideoEncoder(init);
        this.encoder.configure(config);
    }

    /** Times this file's encoder was made again after Chrome reclaimed it. */
    get revivals(): number {
        return this.revival.revivals;
    }

    get queue(): number {
        return this.encoder.state === 'configured' ? this.encoder.encodeQueueSize : Infinity;
    }

    /** Can this encode go in now: a new picture, or a repeat of the last one? */
    room(repeat: boolean): boolean {
        if (this.encoder.state !== 'configured' || this.inFlight.length >= PENDING_CALLS_MAX) return false;
        return repeat || this.pendingPictures < PENDING_PICTURES_MAX;
    }

    encode(frame: VideoFrame, slot: number, fps: number, repeat: boolean): void {
        const ts = slotUs(slot - this.firstSlot, fps);
        const f = new VideoFrame(frame, { timestamp: ts, duration: slotUs(1, fps) });
        this.encoder.encode(f, { keyFrame: this.revival.takeKey() || this.frames % KEY_EVERY === 0 });
        f.close();
        this.inFlight.push(!repeat);
        if (!repeat) this.pendingPictures++;
        this.frames++;
    }

    /** v0.2's path (test-only control): the render time as the timestamp. */
    encodeAt(frame: VideoFrame, timestampUs: number): void {
        const f = new VideoFrame(frame, { timestamp: timestampUs });
        this.encoder.encode(f, { keyFrame: this.revival.takeKey() || this.frames % 60 === 0 });
        f.close();
        this.inFlight.push(true);
        this.pendingPictures++;
        this.frames++;
    }

    async finish(fps: number): Promise<RecordedFile> {
        if (this.failed === null) {
            await this.encoder.flush();
            this.encoder.close();
            await this.writes;
        }
        if (this.failed !== null) {
            await this.abort();
            throw this.failed;
        }
        await this.output.finalize();
        return { name: this.name, bytes: this.bytes, frames: this.packets, seconds: this.packets / fps };
    }

    async abort(): Promise<void> {
        try { if (this.encoder.state !== 'closed') this.encoder.close(); } catch { /* closed */ }
        try { await this.output.cancel(); } catch { /* not started */ }
        try { await (await this.sink).abort(); } catch { /* never opened */ }
    }
}

export class CinemaRecorder {
    readonly width: number;
    readonly height: number;
    readonly fps: RecFps;
    readonly credit: string;
    readonly target: RecordTarget;
    readonly pacer: FramePacer;
    recording = false;
    /** luminance spread of the credit strip in the last composed frame (acceptance check) */
    lastCreditStripStd = 0;
    /** the recording ended by itself (memory cap, an error): the info as stop() gives it */
    onEnded: ((info: RecorderInfo) => void) | null = null;
    private readonly o: RecorderOptions;
    private readonly comp: OffscreenCanvas;
    private readonly ctx: OffscreenCanvasRenderingContext2D;
    private codec = '';
    private muxCodec: 'avc' | 'vp9' = 'avc';
    private config: VideoEncoderConfig | null = null;
    private mb: typeof Mediabunny | null = null;
    private part: Part | null = null;
    private done: Promise<RecordedFile>[] = [];
    private prev: VideoFrame | null = null;
    private composed = 0;
    private duplicated = 0;
    private held = 0;
    private heldReadback = 0;
    private dropped = 0;
    /** encode calls made; the files hold fewer pictures when the encoder dropped some */
    private encoded = 0;
    private usedNames = new Set<string>();
    private error: unknown = null;
    private ending: Promise<RecorderInfo> | null = null;
    private legacyT0 = -1;
    /** the WebGPU path: pictures come back later, so encodes go one after another through this chain */
    private gpu: GpuPictures | null = null;
    private chain: Promise<void> = Promise.resolve();
    /** encodes waiting in the chain, and whether any picture was started (a repeat needs one before it) */
    private queued = 0;
    private pictured = false;
    /** exact mode: slots encoded so far */
    private exactSlots = 0;
    /** where the credit sits in this recording's frames (creditBox: measured once) */
    private creditAt: CreditLayout | null = null;

    constructor(o: RecorderOptions) {
        this.o = o;
        // even sizes: H.264 needs them
        this.width = Math.max(2, o.width & ~1);
        this.height = Math.max(2, o.height & ~1);
        this.fps = o.fps;
        this.credit = o.credit;
        this.target = o.target;
        this.pacer = new FramePacer(o.fps);
        this.comp = new OffscreenCanvas(this.width, this.height);
        this.ctx = this.comp.getContext('2d', { willReadFrequently: false })!;
    }

    static get supported(): boolean {
        return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof WritableStream !== 'undefined';
    }

    /** Seconds recorded so far (slots / fps). */
    get seconds(): number {
        if (this.o.exact) return this.exactSlots / this.fps;
        return this.o.legacyV02 ? (this.legacyT0 < 0 ? 0 : (performance.now() - this.legacyT0) / 1000) : this.pacer.slotCount / this.fps;
    }

    private uniqueName(): Promise<string> {
        const now = (this.o.now ?? (() => new Date()))();
        return (async () => {
            for (let n = 1; n < 100; n++) {
                const name = recordingName(this.o.scene, now, n);
                if (this.usedNames.has(name)) continue;
                if (await this.target.exists(name)) continue;
                this.usedNames.add(name);
                return name;
            }
            throw new Error('no free file name');
        })();
    }

    private newPart(firstSlot: number): Part {
        const trackFps = this.o.legacyV02 ? 30 : this.fps;
        return new Part(this.mb!, firstSlot, this.uniqueName(), this.target, this.muxCodec, this.config!, trackFps, (e) => this.fail(e));
    }

    /** Picks the encoder and opens the first file; resolves with the codec string. */
    async start(): Promise<string> {
        if (this.recording) return this.codec;
        const fps = this.o.legacyV02 ? 30 : this.fps;
        this.mb = await mediabunny();
        const pick = await pickCodec(this.width, this.height, fps);
        if (!pick) throw new Error('no WebCodecs video encoder for this size');
        if (this.o.legacyV02) pick.config = { ...pick.config, framerate: 30, bitrate: Math.round(this.width * this.height * 30 * 0.15) };
        this.codec = pick.config.codec;
        this.muxCodec = pick.muxCodec;
        this.config = pick.config;
        if (!this.o.legacyV02) {
            const box = this.creditBox(this.ctx);
            const rect = { x: Math.round(box.x), y: Math.round(box.y), w: Math.min(Math.ceil(box.w), this.width - Math.round(box.x)), h: Math.min(Math.ceil(box.h), this.height - Math.round(box.y)) };
            const credit = new OffscreenCanvas(Math.max(1, rect.w), Math.max(1, rect.h));
            this.drawCredit(credit.getContext('2d')!, 0, 0, box);
            this.gpu = await GpuPictures.create(this.o.canvas, this.width, this.height, credit, rect);
        }
        this.part = this.newPart(0);
        this.recording = true;
        return this.codec;
    }

    /** Pause (the flight is paused, the tab hidden): no slots pass, and the grid restarts after it. */
    pause(on: boolean): void {
        this.pacer.pause(on);
    }

    /**
     * The credit's box, bottom left, readable on any scene (D34, D36: in every frame), whole in any
     * frame (cinema-credit.ts: shrunk, else broken into lines); measured once per recording.
     */
    private creditBox(c: OffscreenCanvasRenderingContext2D): CreditLayout {
        if (!this.creditAt) {
            const measure = (text: string, px: number): number => {
                c.font = creditFont(px);
                return c.measureText(text).width;
            };
            this.creditAt = creditLayout(this.credit, this.width, this.height, measure);
        }
        return this.creditAt;
    }

    /** The credit's box and lines with the box's top left at (x, y). */
    private drawCredit(c: OffscreenCanvasRenderingContext2D, x: number, y: number, b: CreditLayout): void {
        c.fillStyle = 'rgba(0,0,0,0.55)';
        c.fillRect(x, y, b.w, b.h);
        c.fillStyle = '#ffffff';
        c.font = creditFont(b.fontPx);
        c.textBaseline = 'middle';
        b.lines.forEach((line, i) => c.fillText(line, x + b.pad, y + b.pad + b.fontPx / 2 + i * b.lineH));
    }

    /** Draws the canvas and the credit into the video picture (the 2D canvas path). */
    private compose(source: CanvasImageSource): void {
        const c = this.ctx;
        c.drawImage(source, 0, 0, this.width, this.height);
        const b = this.creditBox(c);
        this.drawCredit(c, b.x, b.y, b);
        // a read back from the GPU: once a second is enough for the acceptance's check
        if (this.composed % 60 === 0) this.lastCreditStripStd = this.stripStd(b.x, b.y, Math.min(b.w, this.width - b.pad), b.h);
        this.composed++;
    }

    /** Call right after the engine rendered a frame (same task), with the WebGPU canvas. */
    addFrame(source: CanvasImageSource, nowMs: number): void {
        if (!this.recording || !this.part || this.o.exact) return;
        if (this.o.legacyV02) return this.addLegacy(source, nowMs);
        const pace = this.pacer.onRendered(nowMs);
        this.dropped += pace.dropped;
        if (pace.slots.length === 0) return;
        const last = pace.slots.length - 1;
        let cur: VideoFrame | null = null;
        for (let i = 0; i <= last; i++) {
            const slot = pace.slots[i];
            if (this.o.capSeconds && slot >= this.o.capSeconds * this.fps) {
                this.endBy('cap');
                break;
            }
            this.maybeSplit(slot);
            const part = this.part!;
            let repeat = i < last;
            const gpu = this.gpu;
            // the encoder is behind: hold the last picture for this slot (a cheap repeat) rather than leave a hole
            if (!repeat && (gpu ? this.pictured : this.prev) && (!part.room(false) || (gpu && !gpu.ready))) {
                repeat = true;
                this.held++;
                if (part.room(false)) this.heldReadback++;
            }
            if (!part.room(repeat) || (repeat && !(gpu ? this.pictured : this.prev)) || this.queued >= PENDING_CALLS_MAX) {
                this.dropped++; // even repeats would pile up: give the slot up, never stall the flight
                continue;
            }
            if (gpu) {
                this.queueGpu(gpu, part, slot, repeat);
                this.encoded++;
                if (repeat) this.duplicated++;
                continue;
            }
            if (!repeat) {
                this.compose(source);
                cur = new VideoFrame(this.comp, { timestamp: 0 });
            }
            part.encode(repeat ? this.prev! : cur!, slot, this.fps, repeat);
            this.encoded++;
            if (repeat) this.duplicated++;
        }
        if (cur) {
            this.prev?.close();
            this.prev = cur;
        }
    }

    /** The WebGPU path: the picture comes back later, so the encodes follow one another in slot order. */
    private queueGpu(gpu: GpuPictures, part: Part, slot: number, repeat: boolean): void {
        const pic = repeat ? null : gpu.capture(this.composed++ % 60 === 0);
        this.pictured = true;
        this.queued++;
        this.chain = this.chain.then(async () => {
            this.queued--;
            if (pic) {
                const p = await pic;
                if (p.stripStd !== null) this.lastCreditStripStd = p.stripStd;
                this.prev?.close();
                this.prev = p.frame;
            }
            part.encode(this.prev!, slot, this.fps, repeat);
        }).catch((e) => this.fail(e));
    }

    /** Exact mode (the export, F.3): a new picture can go in now, without waiting for a readback or the encoder. */
    get canTake(): boolean {
        const part = this.part;
        if (!this.recording || !part) return false;
        if (this.gpu && !this.gpu.ready) return false;
        return part.room(false) && this.queued < PENDING_CALLS_MAX;
    }

    /**
     * Exact mode: the frame the engine just drew (same task) is the next slot, stamped k/fps. Returns
     * the slot, or -1 when it could not go in (check canTake first; the memory cap ends the file).
     */
    addExact(source: CanvasImageSource): number {
        if (!this.o.exact || !this.canTake) return -1;
        const slot = this.exactSlots;
        if (this.o.capSeconds && slot >= this.o.capSeconds * this.fps) {
            this.endBy('cap');
            return -1;
        }
        this.exactSlots++;
        const part = this.part!;
        if (this.gpu) this.queueGpu(this.gpu, part, slot, false);
        else {
            this.compose(source);
            const cur = new VideoFrame(this.comp, { timestamp: 0 });
            part.encode(cur, slot, this.fps, false);
            this.prev?.close();
            this.prev = cur;
        }
        this.encoded++;
        return slot;
    }

    /** Cancel (the export's Cancel): nothing is kept, the file being written is removed. */
    async cancel(): Promise<void> {
        const last = this.part;
        if (!last) return;
        this.recording = false;
        this.part = null;
        await this.chain.catch(() => undefined);
        await last.abort();
        this.prev?.close();
        this.prev = null;
        this.gpu?.destroy();
        this.gpu = null;
    }

    private addLegacy(source: CanvasImageSource, nowMs: number): void {
        const part = this.part!;
        if (part.queue > LEGACY_QUEUE_MAX) { this.dropped++; return; }
        if (this.legacyT0 < 0) this.legacyT0 = nowMs;
        this.compose(source);
        const f = new VideoFrame(this.comp, { timestamp: 0 });
        part.encodeAt(f, Math.round((nowMs - this.legacyT0) * 1000));
        this.encoded++;
        f.close();
    }

    /** A new file every splitMin minutes: nothing reaches the disk before close(), so this bounds a tab crash's loss. */
    private maybeSplit(slot: number): void {
        const min = this.o.splitMin;
        if (!min || !(min > 0) || !this.part) return;
        const every = Math.max(1, Math.round(min * 60 * this.fps));
        if (slot - this.part.firstSlot < every) return;
        const old = this.part;
        // the WebGPU path: the encodes still in the chain go into this file first
        const finished = this.chain.then(() => old.finish(this.fps));
        finished.catch(() => { /* reported by stop() */ });
        this.done.push(finished);
        this.part = this.newPart(slot);
    }

    private fail(e: unknown): void {
        if (this.error !== null) return;
        this.error = e;
        this.endBy('error');
    }

    private endBy(why: 'cap' | 'error'): void {
        if (!this.recording) return;
        void this.finishAll(why).then((info) => this.onEnded?.(info));
    }

    /** Finishes every file; the info has the counts the pilot sees after stop. */
    stop(): Promise<RecorderInfo> {
        return this.finishAll('stop');
    }

    private finishAll(why: RecorderInfo['ended']): Promise<RecorderInfo> {
        if (this.ending) return this.ending;
        if (!this.part) return Promise.reject(new Error('not recording'));
        this.recording = false;
        const last = this.part;
        this.part = null;
        const all = [...this.done, this.chain.then(() => (why === 'error' ? last.abort().then(() => ({ name: last.name, bytes: 0, frames: 0, seconds: 0 })) : last.finish(this.fps)))];
        this.ending = Promise.allSettled(all).then((rs) => {
            this.prev?.close();
            this.prev = null;
            this.gpu?.destroy();
            const files: RecordedFile[] = [];
            let err: unknown = this.error;
            for (const r of rs) {
                if (r.status === 'fulfilled') { if (r.value.frames > 0 || r.value.bytes > 0) files.push(r.value); }
                else err ??= r.reason;
            }
            const frames = files.reduce((n, f) => n + f.frames, 0);
            const failed = err !== null && err !== undefined;
            const info: RecorderInfo = {
                codec: this.codec,
                width: this.width,
                height: this.height,
                fps: this.o.legacyV02 ? 30 : this.fps,
                frames,
                bytes: files.reduce((n, f) => n + f.bytes, 0),
                seconds: this.o.legacyV02 ? this.seconds : frames / this.fps,
                duplicated: this.duplicated,
                heldForEncoder: this.held,
                heldWhy: { readback: this.heldReadback, encoder: this.held - this.heldReadback },
                // slots the encoder took but gave no packet for are gaps in the file too
                dropped: this.dropped + (failed ? 0 : Math.max(0, this.encoded - frames)),
                file: files.length ? files[files.length - 1].name : '',
                files,
                where: this.target.kind,
                folder: this.target.folder,
                ended: failed ? 'error' : why,
                picture: this.gpu ? 'webgpu' : '2d',
                ...(failed ? { error: String((err as Error)?.message ?? err) } : {})
            };
            return info;
        });
        return this.ending;
    }

    private stripStd(x: number, y: number, w: number, h: number): number {
        const d = this.ctx.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
        let s = 0, s2 = 0, n = 0;
        for (let i = 0; i < d.length; i += 16) {
            const L = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
            s += L; s2 += L * L; n++;
        }
        const m = s / n;
        return Math.sqrt(Math.max(0, s2 / n - m * m));
    }
}
