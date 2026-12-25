// FPV link latency (lane w6-latency): what the pilot sets, and the ring of past camera poses the delayed view
// is read from. Render side only: the flight model never sees the video delay. The control delay lives in
// SimClock (the input samples are stamped `controlMs` later), so the input log holds the sticks as they reached
// the model and a replay shows the flight as flown.
import { S } from '@gsfpv/sim-core';
import type { Sim } from '@gsfpv/sim-core';

/** The two delays of the FPV link, in milliseconds. 0 and 0 is the simulator without any added delay. */
export interface LinkLatency {
    /** camera to goggles: the view and the on-screen display show the world as it was this long ago */
    videoMs: number;
    /** sticks to drone: every input sample reaches the flight model this much later */
    controlMs: number;
}

export const NO_LATENCY: Readonly<LinkLatency> = Object.freeze({ videoMs: 0, controlMs: 0 });
/** the largest delay a pilot can set (the Custom range is 0 to this) */
export const MAX_LATENCY_MS = 250;

/** A whole number of ms in 0..MAX_LATENCY_MS; anything else (NaN, negative, text) is 0. */
export function clampLatencyMs(v: unknown): number {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0;
    return Math.max(0, Math.min(MAX_LATENCY_MS, n));
}

export function cleanLatency(l: Partial<LinkLatency> | null | undefined): LinkLatency {
    return { videoMs: clampLatencyMs(l?.videoMs), controlMs: clampLatencyMs(l?.controlMs) };
}

/** A camera pose as drawn: position and the body quaternion (w, x, y, z), at sim time tUs. */
export interface DelayedPose {
    tUs: number;
    pos: [number, number, number];
    quat: [number, number, number, number];
}

/** The on-screen display numbers of one past physics tick (the HUD reads them while the video is delayed). */
export interface DelayedOsd {
    tick: number;
    armed: boolean;
    crashed: boolean;
    /** throttle channel, -1..1 */
    thr: number;
    speed: number;
    py: number;
    volts: number;
    /** w, x, y, z */
    quat: [number, number, number, number];
}

// one record per physics tick: tick, px py pz, vx vy vz, qw qx qy qz, volt, armed, crashed, thr
const F = 15;
const T = 0, PX = 1, VX = 4, QW = 7, VOLT = 11, ARMED = 12, CRASHED = 13, THR = 14;
/** 1 kHz ticks kept: the largest delay plus room for a frame and a hitch */
const CAP = 1024;
const DT_US = 1000;

/**
 * The last CAP physics ticks of the camera pose and the OSD numbers, filled after every step (Runner.onStep)
 * and read `videoMs` back with interpolation between the two ticks around that moment.
 */
export class PoseDelay {
    private readonly buf = new Float64Array(CAP * F);
    /** tick of the newest record; -1 when empty */
    private newest = -1;
    private count = 0;

    reset(): void {
        this.newest = -1;
        this.count = 0;
    }

    get size(): number {
        return this.count;
    }

    /** Record the state after a step. A tick at or before the newest one is a new flight model: start again. */
    record(sim: Sim): void {
        const tick = sim.tick;
        if (tick <= this.newest || (this.count > 0 && tick !== this.newest + 1)) this.reset();
        const s = sim.s;
        const o = (tick % CAP) * F;
        const b = this.buf;
        b[o + T] = tick;
        b[o + PX] = s[S.px]; b[o + PX + 1] = s[S.py]; b[o + PX + 2] = s[S.pz];
        b[o + VX] = s[S.vx]; b[o + VX + 1] = s[S.vy]; b[o + VX + 2] = s[S.vz];
        b[o + QW] = s[S.qw]; b[o + QW + 1] = s[S.qx]; b[o + QW + 2] = s[S.qy]; b[o + QW + 3] = s[S.qz];
        b[o + VOLT] = s[S.volt];
        b[o + ARMED] = s[S.armed];
        b[o + CRASHED] = s[S.crashed];
        b[o + THR] = sim.ch[2];
        this.newest = tick;
        if (this.count < CAP) this.count++;
    }

    /** the record's tick clamped into what is kept */
    private clampTick(tick: number): number {
        const oldest = this.newest - this.count + 1;
        return Math.max(oldest, Math.min(this.newest, tick));
    }

    /**
     * The camera pose at sim time tUs: linear between the two ticks around it (the quaternion normalised),
     * the oldest kept pose before them, the newest after. Null when nothing is recorded yet.
     */
    poseAt(tUs: number): DelayedPose | null {
        if (this.count === 0) return null;
        const t = tUs / DT_US;
        const k0 = this.clampTick(Math.floor(t));
        const k1 = this.clampTick(k0 + 1);
        const a = k1 === k0 ? 0 : Math.max(0, Math.min(1, t - k0));
        const b = this.buf;
        const o0 = (k0 % CAP) * F, o1 = (k1 % CAP) * F;
        const lerp = (i: number): number => b[o0 + i] + (b[o1 + i] - b[o0 + i]) * a;
        // the shorter way round: q and -q are the same turn
        const dot = b[o0 + QW] * b[o1 + QW] + b[o0 + QW + 1] * b[o1 + QW + 1] + b[o0 + QW + 2] * b[o1 + QW + 2] + b[o0 + QW + 3] * b[o1 + QW + 3];
        const sg = dot < 0 ? -1 : 1;
        const q = [0, 1, 2, 3].map((i) => b[o0 + QW + i] + (sg * b[o1 + QW + i] - b[o0 + QW + i]) * a);
        const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
        const tick = k0 + a;
        return {
            tUs: tick * DT_US,
            pos: [lerp(PX), lerp(PX + 1), lerp(PX + 2)],
            quat: [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
        };
    }

    /** The OSD numbers of the last tick at or before sim time tUs (the oldest kept when earlier). */
    osdAt(tUs: number): DelayedOsd | null {
        if (this.count === 0) return null;
        const k = this.clampTick(Math.floor(tUs / DT_US));
        const o = (k % CAP) * F;
        const b = this.buf;
        return {
            tick: k,
            armed: b[o + ARMED] > 0,
            crashed: b[o + CRASHED] > 0,
            thr: b[o + THR],
            speed: Math.hypot(b[o + VX], b[o + VX + 1], b[o + VX + 2]),
            py: b[o + PX + 1],
            volts: b[o + VOLT],
            quat: [b[o + QW], b[o + QW + 1], b[o + QW + 2], b[o + QW + 3]]
        };
    }
}

/** The FPV link a pilot picks (Settings, Camera, "FPV link"; the options of camera.fpvLink in @gsfpv/prefs). */
export type FpvLink = 'off' | 'analog' | 'hdzero' | 'walksnail' | 'djiO3' | 'djiO4' | 'custom';

/** Where a preset's number comes from (the research note on FPV latency; AGENTS.md's preset marks). */
export type LatencySource = 'measured' | 'manufacturer' | 'community' | 'estimate';

export interface LatencyNumber { ms: number; source: LatencySource; ref: string }
export interface LinkPreset { video: LatencyNumber; control: LatencyNumber }

/**
 * The control delay of every preset: ExpressLRS at 150 to 250 Hz, a packet every 4 to 6.7 ms plus the flight
 * controller. ESTIMATE: no end-to-end measurement of ExpressLRS by packet rate was found, only packet intervals
 * and blogs; the same 7 ms in every preset until a pilot can pick the radio as well.
 */
const CONTROL_ELRS: LatencyNumber = { ms: 7, source: 'estimate', ref: 'https://www.expresslrs.org/info/signal-health/' };

/**
 * Glass to glass (camera to goggles screen) by FPV system, the typical value of the default mode.
 * The status file docs/wip/w6-latency.md, "## Estimates", has the same table with the ranges.
 */
export const LINK_PRESETS: Readonly<Record<Exclude<FpvLink, 'off' | 'custom'>, LinkPreset>> = Object.freeze({
    // whole chain 20 ms, 240 fps camera, +-4 ms (Oscar Liang); CMOS cameras alone 13 to 18 ms
    analog: { video: { ms: 20, source: 'measured', ref: 'https://oscarliang.com/betafpv-artlynk/' }, control: CONTROL_ELRS },
    // 14 ms at 90 fps, 20 ms at 60 fps: the maker's latency model (Helico Micro white paper), no independent measurement
    hdzero: { video: { ms: 15, source: 'manufacturer', ref: 'https://www.helicomicro.com/wp-content/uploads/2022/09/WhitePaper-LatencyAnalysis-AnalogvsHDZero.pdf' }, control: CONTROL_ELRS },
    // Race 23 to 24 ms, Standard 25 to 35 ms, flight tests without a stated method (Oscar Liang)
    walksnail: { video: { ms: 25, source: 'community', ref: 'https://oscarliang.com/walksnail-avatar-hd-nano-kit-v3' }, control: CONTROL_ELRS },
    // "up to 30 ms" at 1080p 100 fps with Goggles 2 / 3 / Integra (DJI's specification, open field)
    djiO3: { video: { ms: 30, source: 'manufacturer', ref: 'https://www.dji.com/o3-air-unit/info' }, control: CONTROL_ELRS },
    // normal mode 100 fps 28 ms, 240 fps camera, +-4 ms (Oscar Liang); DJI claims from 20 ms
    djiO4: { video: { ms: 28, source: 'measured', ref: 'https://oscarliang.com/dji-o4-air-unit-pro/' }, control: CONTROL_ELRS }
});

/** The delays of a link: a preset's own numbers, Off none, Custom the pilot's two numbers. */
export function latencyOfLink(link: string, custom: Partial<LinkLatency> | null | undefined): LinkLatency {
    if (link === 'custom') return cleanLatency(custom);
    const p = Object.hasOwn(LINK_PRESETS, link) ? LINK_PRESETS[link as keyof typeof LINK_PRESETS] : null;
    return p ? { videoMs: p.video.ms, controlMs: p.control.ms } : { ...NO_LATENCY };
}
