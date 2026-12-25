// Lane n-route (train 4, plan C:/dev/.gsfpv-lanes/designs/t7-plan.md Part C 1 and 7; the owner's wishes 3 and 4 of
// 2026-11-20): the route of a course, the one curve a pilot follows from gate to gate. Pure and deterministic from the
// gates: the stored course format does not change, the generator lays the route first and stands the gates on it, the
// light path draws it, the editor measures its turns. Flown metres, y up. Only + - x / and Math.sqrt (no Math.sin,
// Math.atan2, Math.random, no clock): a generated course is the same in every browser of a race room.
//
// The level rules (LEVEL_TABLE) are the brief's table at the 5 inch scale (craftScale 1); levelLimits scales the lengths
// by the flown craft's size. The measured table lives in docs/course-levels.md.
import { quatRotate } from '@shramko/sonic-fpv';
import type { SceneTransform, TrackFile, Vec3, VoxelCollision } from './types';
import { parseCourseLink } from './request';
import type { CourseLevel } from './request';
import { flownCollision, sweeperOf } from './check';
import { halfOuter } from './elements';

/** A gate as the route sees it: its centre, the direction a pilot crosses it (unit), its opening (flown m); `frameM` the
 *  radius of its frame as the camera sees it (frameRadiusOf, flown m; openingM / 2 when not given). */
export interface RouteGate { readonly pos: Vec3; readonly normal: Vec3; readonly openingM: number; readonly frameM?: number }

/** What a route may do between two gates (flown m, degrees). */
export interface RouteLimits {
    /** the smallest radius of a turn */
    readonly minRadiusM: number;
    /** the straight piece through a gate (before and after its centre) */
    readonly straightM: number;
    /** free air between the route and the scan */
    readonly clearanceM: number;
    /** the largest turn from one leg to the next */
    readonly maxTurnDeg: number;
    /** the largest height change gate to gate */
    readonly maxClimbM: number;
    /** a lap: the last gate leads back to the first */
    readonly closed: boolean;
}

/** One point of the route: `tangent` unit, `curvature` 1/radius (0 on a straight), `s` the length from gate 0, `leg` the index of its leg. */
export interface RoutePoint { readonly pos: Vec3; readonly tangent: Vec3; readonly curvature: number; readonly s: number; readonly leg: number }

/** The route from gate `from` to gate `to`: its tightest radius, its turn, its height change; feasible: inside the limits. */
export interface RouteLeg {
    readonly from: number;
    readonly to: number;
    readonly minRadiusM: number;
    readonly turnDeg: number;
    readonly climbM: number;
    readonly feasible: boolean;
}

export interface Route { readonly points: readonly RoutePoint[]; readonly legs: readonly RouteLeg[]; readonly lengthM: number }

/** Where the craft starts a course: `pos` flown m, `yawDeg` the heading it faces (0 = -z, the scene's convention). */
export interface StartPose { readonly pos: Vec3; readonly yawDeg: number }

/** One level of the brief's table at the 5 inch scale (Decision 3). Every number: source 'estimate' until docs/course-levels.md measures it. */
export interface LevelTarget {
    readonly gatesMin: number;
    readonly gatesMax: number;
    /** the opening against the standard gate of the level ladder */
    readonly openingScale: number;
    /** the largest turn from one leg to the next */
    readonly maxTurnDeg: number;
    /** beginner: at most `softTurnsMax` turns may reach `softTurnDeg` (the brief: "at most two up to 50") */
    readonly softTurnDeg: number;
    readonly softTurnsMax: number;
    /** pro: at least this many turns of `hardTurnDeg` or more (the brief: "at least two hard ones") */
    readonly hardTurnDeg: number;
    readonly hardTurnsMin: number;
    readonly minRadiusM: number;
    /** the straight piece before a gate (0: a gate may sit in the turn) */
    readonly straightM: number;
    readonly maxClimbM: number;
    /** dives allowed (a leg going down more than the climb limit) */
    readonly dives: boolean;
    readonly clearanceM: number;
    readonly lapMinM: number;
    readonly lapMaxM: number;
    /** the elements of the brief's table, by name (docs/course-levels.md) */
    readonly elements: readonly string[];
    /** lane n-route2 S4: the open course of the level (laps 1), laid where no closed lap of the level fits */
    readonly open: OpenTarget;
}

/** The open course of a level (laps 1: from gate 1 to the last gate, no leg back): the level's turns, radius, straight,
 *  climb and air, fewer gates and a shorter length, because it need not turn the 360 deg a lap turns. Laid only where no
 *  closed lap of the level fits (rooms, object scans, small yards), before the walk (docs/course-levels.md). */
export interface OpenTarget {
    readonly gatesMin: number;
    readonly gatesMax: number;
    readonly lengthMinM: number;
    readonly lengthMaxM: number;
}

export const LEVEL_TABLE: Readonly<Record<CourseLevel, LevelTarget>> = {
    // calibrated (n-route S4, docs/course-levels.md): a closed lap turns 360 deg, so at 35 deg a leg it needs at least 11
    // legs (the brief said 5-7 gates), and each leg is a 6 m straight out, an arc of 8 m radius, a 6 m straight in: the lap
    // is 200-320 m (the brief said 60-120 m)
    beginner: {
        gatesMin: 11, gatesMax: 13, openingScale: 1.5, maxTurnDeg: 35, softTurnDeg: 50, softTurnsMax: 2, hardTurnDeg: 180, hardTurnsMin: 0,
        minRadiusM: 8, straightM: 6, maxClimbM: 0.5, dives: false, clearanceM: 2.0, lapMinM: 200, lapMaxM: 320,
        elements: ['straight', 'wide arc', 'soft S'],
        // the brief's own beginner row (5-7 gates, 60-120 m): an open soft S turns no full circle, so it fits them
        open: { gatesMin: 5, gatesMax: 7, lengthMinM: 60, lengthMaxM: 120 }
    },
    medium: {
        gatesMin: 8, gatesMax: 12, openingScale: 1, maxTurnDeg: 90, softTurnDeg: 90, softTurnsMax: 0, hardTurnDeg: 180, hardTurnsMin: 0,
        minRadiusM: 4, straightM: 3, maxClimbM: 2, dives: false, clearanceM: 1.2, lapMinM: 120, lapMaxM: 250,
        elements: ['slalom', 'corner', 'chicane', 'climb'],
        // ESTIMATE: the closed row's least gates less two (no closing corners), the brief's beginner length up to medium's
        open: { gatesMin: 6, gatesMax: 8, lengthMinM: 60, lengthMaxM: 160 }
    },
    pro: {
        gatesMin: 12, gatesMax: 20, openingScale: 0.8, maxTurnDeg: 180, softTurnDeg: 180, softTurnsMax: 0, hardTurnDeg: 120, hardTurnsMin: 2,
        minRadiusM: 2, straightM: 0, maxClimbM: 6, dives: true, clearanceM: 0.6, lapMinM: 200, lapMaxM: 500,
        elements: ['hairpin', 'dive gate', 'split-S', 'tight slalom', 'pole and flag'],
        // ESTIMATE: two hairpins (a Z) with a slalom on each straight need at least 8 gates
        open: { gatesMin: 8, gatesMax: 12, lengthMinM: 80, lengthMaxM: 250 }
    }
};

/** The least run before the start gate when a level asks for no straight (pro): the craft never starts inside the gate. */
export const START_MIN_M = 1.5;
/** The largest distance of two route points (Part C 1). */
export const ROUTE_STEP_M = 0.5;
/** a leg turns within the level up to this much over its largest turn, degrees: a stored gate's quaternion is rounded to 1e-6,
 *  so an exact 90 degree corner reads 90.00005 */
export const TURN_TOL_DEG = 0.01;

/** The route limits of a level for a craft `craftScale` times the 5 inch craft's size; turns are not scaled. */
export function levelLimits(level: CourseLevel, craftScale: number, closed: boolean): RouteLimits {
    const t = LEVEL_TABLE[level];
    const k = craftScale > 0 && Number.isFinite(craftScale) ? craftScale : 1;
    return { minRadiusM: t.minRadiusM * k, straightM: t.straightM * k, clearanceM: t.clearanceM * k, maxTurnDeg: t.maxTurnDeg, maxClimbM: t.maxClimbM * k, closed };
}

/** generator.version of a path-first course: '6.<b|m|p><c|w|v>.v<variant>'; generator.params { marginM, scale: the loop's
 *  size against the level's own (under 1: a scan too small) }, the server's known keys only */
export const GENERATOR_VERSION_ROUTE = '6';

/** Under this lap scale (0.85^10) a lap is laid in a scan too small for the level (a 21 m room for a 116 m beginner lap):
 *  the clearance shrinks too, by scale / TINY_SCALE (continuous at it), and such laps are tried last (plan.ts layByRoute). */
export const TINY_SCALE = 0.85 ** 10;

/** The level's limits for a lap shrunk to `scale` (under 1: a scan too small): the smallest radius and the straight shrink
 *  with the lap; turns and climb stay; the clearance stays down to TINY_SCALE and shrinks under it. */
export function shrunkLimits(limits: RouteLimits, scale: number): RouteLimits {
    if (!(scale > 0 && scale < 1)) return limits;
    const air = scale < TINY_SCALE ? limits.clearanceM * (scale / TINY_SCALE) : limits.clearanceM;
    return { ...limits, minRadiusM: limits.minRadiusM * scale, straightM: limits.straightM * scale, clearanceM: air };
}

/** The limits a course's route is laid by: the level's for the craft, shrunk by a path-first course's
 *  generator.params.scale when it is under 1 (any other course: the level's own). Draw and judge a course's route by these. */
export function courseRouteLimits(track: TrackFile, level: CourseLevel, craftScale: number, closed: boolean): RouteLimits {
    const limits = levelLimits(level, craftScale, closed);
    const g = track.generator;
    if (!g || !isRouteCourse(track)) return limits;
    const s = (g.params as { scale?: unknown } | undefined)?.scale;
    return typeof s === 'number' ? shrunkLimits(limits, s) : limits;
}

// ------------------------------------------------------------------ vectors (local: tracks has no vector module)

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.sqrt(dot(a, a));
function unit(a: Vec3): Vec3 | null {
    const l = len(a);
    return l > 1e-9 ? mul(a, 1 / l) : null;
}

/** atan for x >= 0 with + - x / and sqrt only: three half-angle steps, then the series (error under 1e-12). */
function atanPos(x: number): number {
    let y = x;
    for (let i = 0; i < 3; i++) y = y / (1 + Math.sqrt(1 + y * y));
    const y2 = y * y;
    let term = y;
    let sum = y;
    for (let n = 1; n < 12; n++) {
        term = -term * y2;
        sum += term / (2 * n + 1);
    }
    return sum * 8;
}
const PI = 3.141592653589793;
const DEG = 180 / PI;

/** The angle of y over x in radians (-pi, pi], deterministic (no Math.atan2). */
export function routeAtan2(y: number, x: number): number {
    if (x === 0 && y === 0) return 0;
    const ax = x < 0 ? -x : x;
    const ay = y < 0 ? -y : y;
    const a = ay <= ax ? atanPos(ay / ax) : PI / 2 - atanPos(ax / ay);
    const q = x >= 0 ? a : PI - a;
    return y < 0 ? -q : q;
}

/** The angle between two directions in degrees, deterministic. */
export function angleDeg(a: Vec3, b: Vec3): number {
    const c: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return routeAtan2(len(c), dot(a, b)) * DEG;
}

/** The heading of a direction in the scene's convention (check.ts: atan2(x, -z)), degrees. */
export function yawOfDir(d: Vec3): number {
    return routeAtan2(d[0], -d[2]) * DEG;
}

// ------------------------------------------------------------------ the gates of a track

/** The opening of a gate's shape (scan m); 0 for shapes a pilot does not fly through. */
function openingOf(shape: TrackFile['gates'][number]['shape']): number {
    switch (shape.kind) {
        case 'ring': return shape.diameter;
        case 'square': return shape.side;
        case 'cube-frame': return shape.side;
        default: return 0;
    }
}

/** The gates of a track in the flown world (`transform`, default the track's own), in course order; obstacles without an opening are left out. */
export function routeGates(track: TrackFile, transform: SceneTransform = track.transform): RouteGate[] {
    const [s, tx, ty, tz] = transform;
    const out: RouteGate[] = [];
    for (const g of track.gates) {
        const opening = openingOf(g.shape);
        if (opening <= 0) continue;
        // the craft crosses a gate toward its local -z (check.ts frame)
        const n = unit(mul(quatRotate(g.quat, [0, 0, 1]), -1)) ?? [0, 0, -1];
        out.push({ pos: [s * g.pos[0] + tx, s * g.pos[1] + ty, s * g.pos[2] + tz], normal: n, openingM: s * opening, frameM: s * frameRadiusOf(g.shape) });
    }
    return out;
}

/** Lane fix-gen3 S3: the radius of a gate's frame as the camera sees it (course m): the outer edge of a ring (elements.ts
 *  halfOuter), the outer corner of a square or cube frame (its outer half side times sqrt 2); 0 for a shape without an
 *  opening. One measure for the start's cone (startPose) and gen-quality's Here sweep. */
export function frameRadiusOf(shape: TrackFile['gates'][number]['shape']): number {
    if (openingOf(shape) <= 0) return 0;
    return shape.kind === 'ring' ? halfOuter(shape) : halfOuter(shape) * Math.SQRT2;
}

// ------------------------------------------------------------------ the route (S3)
//
// A leg from gate A to gate B: a straight piece out of A along its normal, a cubic join, a straight piece into B along its
// normal. Each straight is limits.straightM, shortened to a third of the gates' distance when they stand closer. The
// join's two handle lengths are searched on a fixed grid for the widest smallest radius (capped at twice the limit, then
// the shortest join wins): the route never turns tighter than the gates force. A leg whose tightest radius is still under
// minRadiusM (a hairpin of gates too close), whose turn or climb is over the limits, or that stays inside the scan's
// clearance after the push, is marked feasible: false; the route is drawn all the same.

/** One sample of the route before its length is known. */
interface Pt { readonly pos: Vec3; readonly tangent: Vec3; readonly curvature: number }

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The handle lengths tried, as parts of the join's chord (both ends, every pair). */
const HANDLE_K = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.75, 0.9, 1.1, 1.3, 1.6, 2] as const;
/** Samples of a join while its handles are searched. */
const SEARCH_N = 24;
/** The dense step a join is sampled at before the route's points are picked from it (m). */
const DENSE_M = 0.02;
/** A straight piece is at most this part of its gates' distance. */
const STRAIGHT_SHARE = 1 / 3;
/** Rounds of the push off the scan. */
const PUSH_ROUNDS = 6;
/** The push overshoots a little so the next round finds the point free. */
const PUSH_OVER = 1.1;
/** The step of the polyline a join is pushed on (m): its curvature is read on these vertices. */
const PUSH_STEP_M = 0.25;

function bez(p: readonly [Vec3, Vec3, Vec3, Vec3], t: number): { pos: Vec3; d1: Vec3; d2: Vec3 } {
    const u = 1 - t;
    const pos = add(add(mul(p[0], u * u * u), mul(p[1], 3 * u * u * t)), add(mul(p[2], 3 * u * t * t), mul(p[3], t * t * t)));
    const d1 = mul(add(add(mul(sub(p[1], p[0]), u * u), mul(sub(p[2], p[1]), 2 * u * t)), mul(sub(p[3], p[2]), t * t)), 3);
    const d2 = mul(add(mul(add(sub(p[2], mul(p[1], 2)), p[0]), u), mul(add(sub(p[3], mul(p[2], 2)), p[1]), t)), 6);
    return { pos, d1, d2 };
}

/** Curvature 1/m of a curve with first and second derivative d1, d2 (Infinity at a cusp). */
function curvatureOf(d1: Vec3, d2: Vec3): number {
    const sp = len(d1);
    return sp < 1e-9 ? Infinity : len(cross(d1, d2)) / (sp * sp * sp);
}

/** The cubic join from p0 (leaving along ta) to p3 (arriving along tb) with the widest smallest radius, capped at `cap`. */
function bestJoin(p0: Vec3, ta: Vec3, p3: Vec3, tb: Vec3, cap: number): [Vec3, Vec3, Vec3, Vec3] {
    const c = len(sub(p3, p0));
    let best: [Vec3, Vec3, Vec3, Vec3] = [p0, p0, p3, p3];
    let bestR = -1;
    let bestL = Infinity;
    for (const ka of HANDLE_K) {
        for (const kb of HANDLE_K) {
            const p: [Vec3, Vec3, Vec3, Vec3] = [p0, add(p0, mul(ta, ka * c)), sub(p3, mul(tb, kb * c)), p3];
            let maxK = 0;
            let l = 0;
            let prev = p0;
            for (let i = 0; i <= SEARCH_N; i++) {
                const b = bez(p, i / SEARCH_N);
                const k = curvatureOf(b.d1, b.d2);
                if (k > maxK) maxK = k;
                l += len(sub(b.pos, prev));
                prev = b.pos;
            }
            const r = Math.min(maxK > 0 ? 1 / maxK : Infinity, cap);
            if (r > bestR + 1e-9 || (r > bestR - 1e-9 && l < bestL - 1e-9)) {
                best = p;
                bestR = r;
                bestL = l;
            }
        }
    }
    return best;
}

/** Points from `a` along `t` for `l` metres, the far end left out (it starts the next piece). */
function straightPts(a: Vec3, t: Vec3, l: number): Pt[] {
    const steps = Math.ceil(l / ROUTE_STEP_M - 1e-9);
    const out: Pt[] = [];
    for (let k = 0; k < steps; k++) out.push({ pos: add(a, mul(t, (l * k) / steps)), tangent: t, curvature: 0 });
    return out;
}

/** The join's points every `step` m at most, its end left out; and its largest curvature on the dense samples. */
function joinPts(p: [Vec3, Vec3, Vec3, Vec3], step = ROUTE_STEP_M): { pts: Pt[]; maxK: number } {
    let est = 0;
    for (let i = 1; i < 4; i++) est += len(sub(p[i]!, p[i - 1]!));
    const m = Math.max(16, Math.ceil(est / DENSE_M));
    const dense: Pt[] = [];
    let maxK = 0;
    for (let i = 0; i <= m; i++) {
        const b = bez(p, i / m);
        const k = curvatureOf(b.d1, b.d2);
        if (k > maxK) maxK = k;
        dense.push({ pos: b.pos, tangent: unit(b.d1) ?? unit(sub(p[3], p[0])) ?? [0, 0, -1], curvature: k });
    }
    if (len(sub(p[3], p[0])) < 1e-9) return { pts: [], maxK: 0 };
    const pts: Pt[] = [dense[0]!];
    let last = dense[0]!.pos;
    for (let j = 1; j < m; j++) {
        if (len(sub(dense[j + 1]!.pos, last)) > step) {
            pts.push(dense[j]!);
            last = dense[j]!.pos;
        }
    }
    return { pts, maxK };
}

/** The scan's free-air test of a point at a radius, with the way out when it is not free (flown m). */
interface AirTest { (p: Vec3, r: number): Vec3 | null }

function airTestOf(walls: { col: VoxelCollision; transform: SceneTransform }): AirTest {
    const col = flownCollision(walls.col, walls.transform);
    const o = { x: 0, y: 0, z: 0 };
    return (p, r) => (col.querySphere(p[0], p[1], p[2], r, o) ? [o.x, o.y, o.z] : null);
}

/**
 * Moves the join's points (all but its first, `pts[0]`, which is fixed, and the fixed `end`) off the scan to `clearance`,
 * across the route only, with a smooth bump `width` m wide that fades to nothing at both ends of the join. Returns the
 * new positions (the same count) and whether every point is free at the end.
 */
function pushOff(pts: readonly Pt[], end: Vec3, air: AirTest, clearance: number, width: number): { pos: Vec3[]; clear: boolean } {
    const pos = pts.map((p) => p.pos);
    const tan = pts.map((p) => p.tangent);
    const n = pos.length;
    const along = (): { u: number[]; total: number } => {
        const u = [0];
        for (let i = 1; i < n; i++) u.push(u[i - 1]! + len(sub(pos[i]!, pos[i - 1]!)));
        return { u, total: u[n - 1]! + len(sub(end, pos[n - 1]!)) };
    };
    for (let round = 0; round < PUSH_ROUNDS; round++) {
        const raw: (Vec3 | null)[] = pos.map((p, i) => {
            if (i === 0) return null;
            const o = air(p, clearance);
            if (!o) return null;
            const t = tan[i]!;
            return mul(sub(o, mul(t, dot(o, t))), PUSH_OVER);
        });
        if (raw.every((d) => d === null)) return { pos, clear: true };
        // a smooth field: the raw pushes convolved with a biweight bump and faded to nothing at both ends, then one gain
        // so that the least covered pushed point moves its whole push (a scalar times a smooth field stays smooth)
        const { u, total } = along();
        const field: Vec3[] = pos.map(() => [0, 0, 0]);
        for (let i = 1; i < n; i++) {
            let sum: Vec3 = [0, 0, 0];
            for (let j = 1; j < n; j++) {
                const d = raw[j];
                if (!d) continue;
                const x = (u[i]! - u[j]!) / width;
                if (x <= -1 || x >= 1) continue;
                sum = add(sum, mul(d, (1 - x * x) * (1 - x * x)));
            }
            const f = u[i]! / total;
            const g = 4 * f * (1 - f);
            field[i] = mul(sum, g * g);
        }
        let gain = 0;
        for (let j = 1; j < n; j++) {
            const d = raw[j];
            if (!d) continue;
            const along_ = dot(field[j]!, d);
            if (along_ > 1e-12) gain = Math.max(gain, dot(d, d) / along_);
        }
        if (gain === 0) break;
        for (let i = 1; i < n; i++) pos[i] = add(pos[i]!, mul(field[i]!, gain));
        for (let i = 1; i < n; i++) tan[i] = unit(sub(i + 1 < n ? pos[i + 1]! : end, pos[i - 1]!)) ?? tan[i]!;
    }
    return { pos, clear: pos.every((p, i) => i === 0 || air(p, clearance) === null) };
}

/**
 * The route's points of a pushed polyline (its end left out): tangent and curvature read on its own vertices (the circle
 * through each vertex and its neighbours; `ta`, `tb` the ends' directions), then picked every ROUTE_STEP_M at most (a
 * longer gap is cut in even pieces that keep the vertex's curvature).
 */
function polyPts(pos: readonly Vec3[], end: Vec3, ta: Vec3, tb: Vec3): { pts: Pt[]; maxK: number } {
    const h = PUSH_STEP_M;
    const ext = [sub(pos[0]!, mul(ta, h)), ...pos, end, add(end, mul(tb, h))];
    const verts: Pt[] = [];
    let maxK = 0;
    for (let i = 1; i <= pos.length; i++) {
        const a = ext[i - 1]!;
        const b = ext[i]!;
        const c = ext[i + 1]!;
        const ab = len(sub(b, a));
        const bc = len(sub(c, b));
        const ac = len(sub(c, a));
        const k = ab * bc * ac > 1e-12 ? (2 * len(cross(sub(b, a), sub(c, b)))) / (ab * bc * ac) : 0;
        if (k > maxK) maxK = k;
        verts.push({ pos: b, tangent: i === 1 ? ta : (unit(sub(c, a)) ?? ta), curvature: k });
    }
    const all = [...verts, { pos: end, tangent: tb, curvature: 0 }];
    const pts: Pt[] = [verts[0]!];
    let last = verts[0]!;
    for (let j = 1; j < all.length; j++) {
        const next = all[j]!;
        if (j < all.length - 1 && len(sub(all[j + 1]!.pos, last.pos)) <= ROUTE_STEP_M) continue;
        const d = sub(next.pos, last.pos);
        const pieces = Math.ceil(len(d) / ROUTE_STEP_M - 1e-9);
        for (let q = 1; q < pieces; q++) pts.push({ pos: add(last.pos, mul(d, q / pieces)), tangent: last.tangent, curvature: last.curvature });
        if (j === all.length - 1) break;
        pts.push(next);
        last = next;
    }
    return { pts, maxK };
}

/**
 * The route through `gates` by `limits`: from gate 0 through every gate in order (back to gate 0 when `limits.closed`),
 * every gate crossed at its centre along its normal; points every ROUTE_STEP_M at most, `s` the length from gate 0. With
 * `walls` (the scan, flown through `transform`) the joins are pushed `limits.clearanceM` off it. Pure and deterministic.
 */
export function route(gates: readonly RouteGate[], limits: RouteLimits, walls?: { col: VoxelCollision; transform: SceneTransform } | null): Route {
    const n = gates.length;
    if (n === 0) return { points: [], legs: [], lengthM: 0 };
    const legCount = n < 2 ? 0 : limits.closed ? n : n - 1;
    const air = walls ? airTestOf(walls) : null;
    const cap = Math.max(2 * limits.minRadiusM, 1);
    const width = Math.max(2, 2 * limits.minRadiusM);
    const points: RoutePoint[] = [];
    const legs: RouteLeg[] = [];
    let s = 0;
    let prev: Vec3 | null = null;
    for (let i = 0; i < legCount; i++) {
        const a = gates[i]!;
        const b = gates[(i + 1) % n]!;
        const ta = unit(a.normal) ?? [0, 0, -1];
        const tb = unit(b.normal) ?? [0, 0, -1];
        const straight = Math.max(0, Math.min(limits.straightM, len(sub(b.pos, a.pos)) * STRAIGHT_SHARE));
        const p0 = add(a.pos, mul(ta, straight));
        const p3 = sub(b.pos, mul(tb, straight));
        const curve = bestJoin(p0, ta, p3, tb, cap);
        let join = joinPts(curve);
        let clear = true;
        if (air && join.pts.length > 1) {
            const work = joinPts(curve, PUSH_STEP_M).pts;
            const pushed = pushOff(work, p3, air, limits.clearanceM, width);
            clear = pushed.clear;
            if (pushed.pos.some((p, k) => p !== work[k]!.pos)) join = polyPts(pushed.pos, p3, ta, tb);
        }
        const leg = [...straightPts(a.pos, ta, straight), ...join.pts, ...straightPts(p3, tb, straight)];
        for (const p of leg) {
            if (prev) s += len(sub(p.pos, prev));
            points.push({ ...p, s, leg: i });
            prev = p.pos;
        }
        const turnDeg = angleDeg(ta, tb);
        const climbM = b.pos[1] - a.pos[1];
        const minRadiusM = join.maxK > 0 ? 1 / join.maxK : Infinity;
        const feasible = clear && minRadiusM >= limits.minRadiusM * (1 - 1e-6) && turnDeg <= limits.maxTurnDeg + TURN_TOL_DEG && Math.abs(climbM) <= limits.maxClimbM + 1e-3;
        legs.push({ from: i, to: (i + 1) % n, minRadiusM, turnDeg, climbM, feasible });
    }
    const last = limits.closed || n < 2 ? gates[0]! : gates[n - 1]!;
    if (prev) s += len(sub(last.pos, prev));
    points.push({ pos: last.pos, tangent: unit(last.normal) ?? [0, 0, -1], curvature: 0, s, leg: Math.max(0, legCount - 1) });
    return { points, legs, lengthM: s };
}

/** Is the straight from `a` to `b` free for the craft (flown m)? The start's sweep toward gate 0 (courseStartPose: the scan's sweeper). */
export type SegmentClear = (a: Vec3, b: Vec3) => boolean;

/** The parts of the wanted straight tried in turn when the scan blocks it (then START_MIN_M). */
const START_TRIES = [1, 0.75, 0.5, 0.25] as const;

/**
 * The craft's start: max(limits.straightM, START_MIN_M) before gate 0 against its normal, facing it; null without gates.
 * With `clear` the straight is shortened (START_TRIES, then START_MIN_M) until the way to the gate's centre is free; when
 * none is, the shortest pose is returned. The caller pushes it off the walls (Session.placeAtStart).
 */
export function startPose(gates: readonly RouteGate[], limits: RouteLimits, clear?: SegmentClear | null): StartPose | null {
    const g = gates[0];
    if (!g) return null;
    const want = Math.max(limits.straightM, START_MIN_M);
    const n = unit(g.normal) ?? [0, 0, -1];
    const yawDeg = yawOfDir(n);
    const at = (back: number): StartPose => ({ pos: sub(g.pos, mul(n, back)), yawDeg });
    let back = START_MIN_M;
    if (!clear) back = want;
    else
        for (const f of START_TRIES) {
            const b = Math.max(START_MIN_M, want * f);
            if (clear(at(b).pos, g.pos)) { back = b; break; }
            if (b <= START_MIN_M) break;
        }
    // lane fix-gen3 S3: on a closed lap the last gates stand on gate 1's own approach; when one of them (or any other gate)
    // stands in the camera's cone nearer than gate 1, the start moves nearer gate 1 on the same line (the ladder's shorter
    // parts, then START_STEP_M steps down to START_FLOOR_M) to the first place with no such gate and a clear way to gate 1
    const frames = gates.map((x) => ({ pos: x.pos, radiusM: x.frameM ?? x.openingM / 2 }));
    const blocked = (p: StartPose): boolean => gatesInStartCone(frames, p, true).length > 0;
    const first = at(back);
    if (!blocked(first)) return first;
    const shorter = [...START_TRIES.map((f) => want * f), ...Array.from({ length: Math.floor((Math.min(back, START_MIN_M) - START_FLOOR_M) / START_STEP_M + 1e-9) + 1 }, (_, k) => Math.min(back, START_MIN_M) - k * START_STEP_M)];
    for (const b of shorter) {
        if (b >= back - 1e-9 || b < START_FLOOR_M - 1e-9) continue;
        const p = at(b);
        if (!blocked(p) && (!clear || clear(p.pos, g.pos))) return p;
    }
    return first;
}

/** Lane fix-gen3 S3 (lane n-route2's review DOUBT: 'another gate's frame right before the camera'): the camera's cone at the
 *  start. A gate counts when its centre is within START_CONE_NEAR_M of the start and the angle from the start's heading
 *  to its centre is at most START_CONE_HALF_DEG plus its frame's angular half size atan(radius / distance). */
export const START_CONE_NEAR_M = 6;
export const START_CONE_HALF_DEG = 45;
/** the least run before gate 1 the start shortens to when another gate stands before it in the cone (a shrunk lap's legs
 *  are 0.5 m), and the step down from START_MIN_M */
export const START_FLOOR_M = 0.25;
export const START_STEP_M = 0.25;

/** The indices (1 and up) of the gates other than gate 1 (`frames[0]`) in the start's cone (see START_CONE_NEAR_M);
 *  `before`: only those nearer the start than gate 1 (between the camera and the START gate). The camera faces gate 1 over
 *  the ground (startPose's heading; the start's yaw only when it stands right over or under gate 1). Only + - x / sqrt
 *  (this file's rule): angle <= 45 deg + atan(r / L) is cos(angle) >= cos(45 deg + atan(r / L)) = (L - r) / (sqrt 2 *
 *  sqrt(L^2 + r^2)). */
export function gatesInStartCone(frames: readonly { readonly pos: Vec3; readonly radiusM: number }[], start: StartPose, before = false): number[] {
    const out: number[] = [];
    const g1 = frames[0];
    const L1 = g1 ? len(sub(g1.pos, start.pos)) : Infinity;
    const toG1: Vec3 = g1 ? [g1.pos[0] - start.pos[0], 0, g1.pos[2] - start.pos[2]] : [0, 0, 0];
    const f: Vec3 = unit(toG1) ?? headingOfYaw(start.yawDeg);
    for (let i = 1; i < frames.length; i++) {
        const d = sub(frames[i]!.pos, start.pos);
        const L = len(d);
        if (L > START_CONE_NEAR_M || (before && L >= L1)) continue;
        if (L < 1e-6) { out.push(i); continue; }
        const cos = (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]) / L;
        const r = frames[i]!.radiusM;
        if (cos >= (L - r) / (Math.SQRT2 * Math.sqrt(L * L + r * r))) out.push(i);
    }
    return out;
}

/** the flight direction of a yaw on the quarter turns (the cone's fallback only; the generator's starts face gate 1) */
function headingOfYaw(yawDeg: number): Vec3 {
    const q = ((Math.round(yawDeg / 90) % 4) + 4) % 4;
    return q === 0 ? [0, 0, -1] : q === 1 ? [1, 0, 0] : q === 2 ? [0, 0, 1] : [-1, 0, 0];
}

/** The bound radius of the 5 inch craft the level table is written for (machr5sport 0.165 m, nazgulf5v3 0.186 m; estimate). */
export const FIVE_INCH_RADIUS_M = 0.18;

/** levelLimits' craftScale of a craft of bound radius `craftRadiusM` (1 when unknown). */
export function craftScaleOf(craftRadiusM: number | null | undefined): number {
    return craftRadiusM && craftRadiusM > 0 && Number.isFinite(craftRadiusM) ? craftRadiusM / FIVE_INCH_RADIUS_M : 1;
}

const LEVELS_KNOWN: readonly CourseLevel[] = ['beginner', 'medium', 'pro'];

/** The level a course is flown at: a generated course's own (the level its link id names), else `fallback` (the pilot's course.level). */
export function courseLevelOf(track: Pick<TrackFile, 'id'> & Partial<Pick<TrackFile, 'generator'>>, fallback: unknown): CourseLevel {
    const link = parseCourseLink(track.id);
    if (link && link.kind === 'request') return link.request.level;
    // a route course saved under its own id still names its level: the first version letter (plan.ts '6.<letters>.v<n>')
    if (isRouteCourse(track)) {
        const code = String(track.generator!.version).split('.')[1]?.[0];
        const known = LEVELS_KNOWN.find((l) => l[0] === code);
        if (known) return known;
    }
    return LEVELS_KNOWN.includes(fallback as CourseLevel) ? (fallback as CourseLevel) : 'beginner';
}

/** Lane n-route2 S3: a path-first course (generation 3, plan.ts layByRoute): flown along its route, accepted by it. */
export function isRouteCourse(track: Partial<Pick<TrackFile, 'generator'>>): boolean {
    const g = track.generator;
    return !!g && String(g.version).startsWith(`${GENERATOR_VERSION_ROUTE}.`);
}

/** What the route of a course flies: the track indices of the gates whose route leg in is feasible, and of the gates whose
 *  route leg out is feasible (the leg to the next gate; the last gate's is the leg back to gate 1 of a closed course). */
export interface RouteFlyable {
    readonly gatesIn: ReadonlySet<number>;
    readonly legsFrom: ReadonlySet<number>;
}

/**
 * The route of `track` on the flown walls `col` (route() pushed off the scan, as plan.ts routeHolds accepts a placed course),
 * judged by the limits it was laid by (courseRouteLimits at the course's level, courseLevelOf; the craft of bound radius
 * `craftRadiusM`, as the generator's craftScaleOf).
 */
export function routeFlyable(track: TrackFile, col: VoxelCollision, transform: SceneTransform, craftRadiusM: number | null | undefined): RouteFlyable {
    const limits = courseRouteLimits(track, courseLevelOf(track, null), craftScaleOf(craftRadiusM), track.laps > 1);
    // routeGates leaves out obstacles without an opening: route index k is track gate at[k]
    const at: number[] = [];
    track.gates.forEach((g, i) => {
        if (openingOf(g.shape) > 0) at.push(i);
    });
    const r = route(routeGates(track, transform), limits, { col, transform });
    const gatesIn = new Set<number>(), legsFrom = new Set<number>();
    for (const l of r.legs) {
        if (!l.feasible) continue;
        gatesIn.add(at[l.to]!);
        legsFrom.add(at[l.from]!);
    }
    return { gatesIn, legsFrom };
}

/** The clearance the start's straight is swept with: the craft and a hand's breadth (flown m). */
export const START_SWEEP_EXTRA_M = 0.1;

/**
 * Where the craft starts `track` in the flight (t7 plan Decision 6): the level's straight before gate 0, facing it, the
 * straight swept free on `col` (the flown walls) at the craft's radius. One call for generated and hand-built courses.
 */
export function courseStartPose(track: TrackFile, transform: SceneTransform, fallbackLevel: unknown, craftRadiusM: number | null | undefined, col?: VoxelCollision | null): StartPose | null {
    const limits = levelLimits(courseLevelOf(track, fallbackLevel), craftScaleOf(craftRadiusM), track.laps > 1);
    const r = (craftRadiusM && craftRadiusM > 0 ? craftRadiusM : FIVE_INCH_RADIUS_M) + START_SWEEP_EXTRA_M;
    const sw = col ? sweeperOf(col) : null;
    return startPose(routeGates(track, transform), limits, sw ? (a, b) => sw.free(a, b, r) : null);
}
