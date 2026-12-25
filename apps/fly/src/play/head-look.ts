// Head look in the FPV view (the owner's message 86 of 2026-12-06): the pilot's head, tracked by the goggles, turns the
// camera relative to the drone, like a pan and tilt camera head that follows the goggles. Render only: the flight model
// never sees it (the same kind of thing as the camera uptilt and the game scheme's gimbal, session setPose).
// Pure: no DOM. The page side (app/builtin/head-look.ts) feeds it the events and asks it once per frame.
//
// The contract with Shramko Goggles Link (the vault note C:/dev/ggl-wt/review-30/gsfpv-headtrack-result.md, the lead of
// Goggles Link owns it): the program dispatches on the page's window
//   new CustomEvent('shramko-headpose', { detail: { yaw, pitch, roll, t } })
// about 100 times a second. Degrees; yaw > 0 the head turns right, pitch > 0 the head tips up, roll > 0 the head leans
// to the right shoulder; yaw is zeroed at the start of the session and on the program's R (plain R also reaches the
// page: back to the start) or Shift+R (yaw only); pitch and roll are measured from level (gravity), so pitch 0 is a level
// head and the camera at its uptilt (the amendment of 2026-12-06); t is the page's performance.now() in ms. No event for
// longer than 0.5 s means no tracking.

/** The pilot's head relative to straight ahead, degrees (the contract's signs). */
export interface HeadAngles {
    readonly yawDeg: number;
    readonly pitchDeg: number;
    readonly rollDeg: number;
}

/** A quaternion (w, x, y, z), the order the renderer's setPose takes. */
export type Quat4 = readonly [number, number, number, number];

/** No event for longer than this: the head is not tracked (the contract). */
export const HEAD_STALE_MS = 500;

/**
 * How far the camera follows the head, degrees. Yaw to 90: the pilot can look straight to the side; pitch to 60 (and
 * the camera's whole tilt, uptilt plus pitch, held inside +-89 by headLookQuat, so the view never folds over the top);
 * roll to 45: a lean of the head keeps the horizon where the eyes expect it, a larger roll reading is a tracker glitch.
 */
export const HEAD_LIMIT_DEG: HeadAngles = { yawDeg: 90, pitchDeg: 60, rollDeg: 45 };

/** The view comes in over this when tracking starts (or the switch turns on), so the first pose is not a jump. */
export const HEAD_FADE_IN_MS = 250;
/** The view goes back to straight ahead over this after tracking stops (or the switch turns off). */
export const HEAD_FADE_OUT_MS = 600;

const DEG = Math.PI / 180;

/** An angle into -180..180 (a source that sends 359 for -1 still means a small turn). */
export function wrapDeg(a: number): number {
    const r = ((((a + 180) % 360) + 360) % 360) - 180;
    return r === -180 ? 180 : r;
}

function clamp(v: number, lim: number): number {
    return v > lim ? lim : v < -lim ? -lim : v;
}

/** The event's detail as angles in the limits, or null when it is not the contract's shape (missing or not finite numbers). */
export function readHeadPose(detail: unknown, lim: HeadAngles = HEAD_LIMIT_DEG): (HeadAngles & { readonly t: number | null }) | null {
    if (!detail || typeof detail !== 'object') return null;
    const d = detail as Record<string, unknown>;
    const yaw = d.yaw, pitch = d.pitch, roll = d.roll ?? 0;
    if (typeof yaw !== 'number' || typeof pitch !== 'number' || typeof roll !== 'number') return null;
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(roll)) return null;
    const t = typeof d.t === 'number' && Number.isFinite(d.t) ? d.t : null;
    return { yawDeg: clamp(wrapDeg(yaw), lim.yawDeg), pitchDeg: clamp(wrapDeg(pitch), lim.pitchDeg), rollDeg: clamp(wrapDeg(roll), lim.rollDeg), t };
}

function smooth(x: number): number {
    const c = x < 0 ? 0 : x > 1 ? 1 : x;
    return c * c * (3 - 2 * c);
}

/**
 * The head pose the view uses, frame by frame. While events come and the switch is on, the view follows the latest
 * pose exactly (no filter: every millisecond of lag in goggles is felt). When they stop for HEAD_STALE_MS, or the
 * switch turns off, the view eases from the last pose back to straight ahead over HEAD_FADE_OUT_MS; when they come
 * again it eases in over HEAD_FADE_IN_MS. At rest straight ahead it returns null: the drone's own camera, untouched.
 */
export class HeadLookFilter {
    private last: HeadAngles | null = null;
    private lastAt = -Infinity;
    private weight = 0;
    private sampledAt: number | null = null;
    /** events taken, all time */
    count = 0;
    /** arrival times of the last second's events, for the rate */
    private recent: number[] = [];

    /** One event (already read by readHeadPose), at the page's time `now`. */
    push(p: HeadAngles, now: number): void {
        this.last = { yawDeg: p.yawDeg, pitchDeg: p.pitchDeg, rollDeg: p.rollDeg };
        this.lastAt = now;
        this.count++;
        this.recent.push(now);
        while (this.recent.length > 0 && now - this.recent[0] > 1000) this.recent.shift();
        if (this.recent.length > 400) this.recent.splice(0, this.recent.length - 400);
    }

    /** Events came within HEAD_STALE_MS of `now`. */
    tracking(now: number): boolean {
        return this.last !== null && now - this.lastAt <= HEAD_STALE_MS;
    }

    /** Events in the last second before `now`. */
    rate(now: number): number {
        let n = 0;
        for (const t of this.recent) if (now - t <= 1000) n++;
        return n;
    }

    /** The latest pose received (null before the first), and its age in ms at `now`. */
    latest(now: number): { pose: HeadAngles; ageMs: number } | null {
        return this.last ? { pose: this.last, ageMs: now - this.lastAt } : null;
    }

    /** How much of the head pose the view takes now, 0..1 (eased). */
    get share(): number {
        return smooth(this.weight);
    }

    /** The pose for this frame, or null for the drone's own camera. `on`: the switch. */
    sample(now: number, on: boolean): HeadAngles | null {
        const dt = this.sampledAt === null ? 0 : Math.max(0, Math.min(250, now - this.sampledAt));
        this.sampledAt = now;
        const want = on && this.tracking(now) ? 1 : 0;
        if (want > this.weight) this.weight = Math.min(1, this.weight + dt / HEAD_FADE_IN_MS);
        else if (want < this.weight) this.weight = Math.max(0, this.weight - dt / HEAD_FADE_OUT_MS);
        const k = smooth(this.weight);
        if (k <= 0 || !this.last) return null;
        return { yawDeg: this.last.yawDeg * k, pitchDeg: this.last.pitchDeg * k, rollDeg: this.last.rollDeg * k };
    }

    /** A new page state that must not carry an old pose (not used for a scene switch: the head stays where it is). */
    reset(): void {
        this.last = null;
        this.lastAt = -Infinity;
        this.weight = 0;
        this.sampledAt = null;
        this.recent = [];
    }
}

/** a * b, quaternions as (w, x, y, z) */
export function qmul(a: Quat4, b: Quat4): [number, number, number, number] {
    const [aw, ax, ay, az] = a, [bw, bx, by, bz] = b;
    return [
        aw * bw - ax * bx - ay * by - az * bz,
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw
    ];
}

function axisQuat(ax: 0 | 1 | 2, deg: number): Quat4 {
    const h = (deg * DEG) / 2, s = Math.sin(h);
    return ax === 0 ? [Math.cos(h), s, 0, 0] : ax === 1 ? [Math.cos(h), 0, s, 0] : [Math.cos(h), 0, 0, s];
}

/**
 * The camera's orientation for a camera mounted on a body at `body` with `uptiltDeg`, turned by the head: a pan about
 * the body's up axis, then the tilt (uptilt plus the head's pitch) about the panned camera's right axis, then the roll
 * about the view axis. The camera looks along its -z with +y up, so a head turned right is a rotation about +y by -yaw,
 * a head tipped up a rotation about +x by +pitch, a lean to the right shoulder a rotation about +z by -roll. Give the
 * result to setPose with an uptilt of 0. With a head of 0, 0, 0 it is the body turned by the uptilt alone. The whole tilt
 * stays inside +-89 degrees (a 50 degree uptilt and a head 60 up would look past the vertical).
 */
export function headLookQuat(body: Quat4, uptiltDeg: number, head: HeadAngles): [number, number, number, number] {
    let q = qmul(body, axisQuat(1, -head.yawDeg));
    q = qmul(q, axisQuat(0, Math.max(-89, Math.min(89, uptiltDeg + head.pitchDeg))));
    return qmul(q, axisQuat(2, -head.rollDeg));
}

/** The view axis roll of the head on top of an orientation (the game scheme's gimbal already holds yaw and pitch). */
export function withHeadRoll(q: Quat4, rollDeg: number): [number, number, number, number] {
    return qmul(q, axisQuat(2, -rollDeg));
}

/** Rotate v by q (w, x, y, z): for tests and probes (where the camera looks). */
export function rotate(q: Quat4, v: readonly [number, number, number]): [number, number, number] {
    const p = qmul(qmul(q, [0, v[0], v[1], v[2]]), [q[0], -q[1], -q[2], -q[3]]);
    return [p[1], p[2], p[3]];
}
