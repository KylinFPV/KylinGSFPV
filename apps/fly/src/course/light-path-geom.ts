// Lane n-path (train 4, t7 plan Part A wish 4, Part B item 6; brief Decision 4): the geometry of the light path, pure
// (no PlayCanvas, no DOM). From the route of a course (@gsfpv/tracks route(): points every 0.5 m at most, flown metres, y up)
// to a thin ribbon of light: a flat strip and a thin upright fin (so it reads from above and from the side), lowered under the
// flight line by LOWER_SHARE of the gate opening (just above each gate's lower edge), at least GROUND_GAP_M over the known
// ground. Along it runs the lamp coordinate `u`: one unit is one lamp, LAMP_STEP_M on a calm stretch, LAMP_STEP_WARM_M in the
// metres before a turn sharper than the level's usual, where the colour turns warm too (so it reads without colour). The
// drawing (light-path.ts) maps `u` to an emissive texture of one lamp and its tail and moves the lamps by the texture's offset;
// the brightness of each leg (next two full, farther a third, flown a fifth) is a factor on the vertex colours.
import { LEVEL_TABLE } from '@gsfpv/tracks';
import type { CourseLevel, Route, RouteGate, Vec3 } from '@gsfpv/tracks';

/** the ribbon is lowered by this share of the gate opening (the opening's lower edge is at 0.5) */
export const LOWER_SHARE = 0.45;
/** never closer than this to the ground the walls data knows (m) */
export const GROUND_GAP_M = 0.15;
/** a lamp every this many metres on a calm stretch, and before a sharp turn */
export const LAMP_STEP_M = 1.5;
export const LAMP_STEP_WARM_M = 0.75;
/** the lamps run this fast on a calm stretch (m/s), whatever the craft does; before a turn they bunch at the same lamp rate */
export const LAMP_SPEED_MPS = 8;
/** lamps passing one point a second */
export const LAMP_RATE_HZ = LAMP_SPEED_MPS / LAMP_STEP_M;
/** the warm colour starts this many metres before a sharp turn and blends in over WARM_BLEND_M */
export const WARN_LEAD_M = 8;
export const WARM_BLEND_M = 2;
/** the width of the strip and the height of the fin (m): a thin line */
export const RIBBON_WIDTH_M = 0.08;
/** brightness of a leg: the legs to the next gate and the one after, farther legs, flown legs */
export const LIGHT_FULL = 1;
export const LIGHT_FAR = 1 / 3;
export const LIGHT_FLOWN = 1 / 5;
/** linear colours: calm cyan on straights, warm orange before a sharp turn (design choice) */
export const CALM_RGB: Vec3 = [0.15, 0.8, 1];
export const WARM_RGB: Vec3 = [1, 0.42, 0.06];
/** the lamp texture: the dim thread between lamps, the head's place in one lamp period, the tail behind it (share of a period) */
export const THREAD_LEVEL = 0.22;
export const LAMP_HEAD = 0.8;
export const LAMP_TAIL = 0.35;
const LAMP_FADE = 0.06;
/** a point is in a turn when its radius (over +-TURN_PROBE_M) is under this many times the level's least radius */
const TURNING_RADIUS_TIMES = 4;
const TURN_PROBE_M = 1;

/** the ground's height under (x, y, z), or null where the walls data does not know (course/view.ts GroundAt) */
export type GroundAt = (x: number, y: number, z: number) => number | null;
/** the setting `course.lightPath` */
export type LightPathMode = 'off' | 'next' | 'lap';

/** What counts as a sharp turn for a level: more heading change in one turn than `usualTurnDeg`, or a radius under `minRadiusM`. */
export interface TurnRule { readonly usualTurnDeg: number; readonly minRadiusM: number }

/** The level's usual turn (brief Decision 4): the largest turn its table allows a leg, but at most its "hard" turn; radii by craft size. */
export function turnRule(level: CourseLevel, craftScale = 1): TurnRule {
    const t = LEVEL_TABLE[level];
    const k = craftScale > 0 && Number.isFinite(craftScale) ? craftScale : 1;
    return { usualTurnDeg: Math.min(t.maxTurnDeg, t.hardTurnDeg), minRadiusM: t.minRadiusM * k };
}

/** One turn of the route: from s0 to s1 (m), its heading change and its tightest radius. */
export interface RouteTurn { readonly s0: number; readonly s1: number; readonly deg: number; readonly minRadiusM: number; readonly sharp: boolean }

/** The ribbon's centre line: per route point, lowered and lifted off the ground, with its frame, lamp coordinate, warmth and leg. */
export interface RibbonPath {
    readonly pos: readonly Vec3[];
    /** unit, horizontal where it can be: the strip's width */
    readonly side: readonly Vec3[];
    /** unit, square to the tangent and the side: the fin's height */
    readonly up: readonly Vec3[];
    /** the lamp coordinate: one unit a lamp; a whole number at the end of a closed lap, so the lamps run round without a seam */
    readonly u: readonly number[];
    /** 0 calm .. 1 warm */
    readonly warm: readonly number[];
    readonly leg: readonly number[];
    readonly s: readonly number[];
    readonly turns: readonly RouteTurn[];
    readonly legCount: number;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(a: Vec3): Vec3 | null {
    const l = Math.sqrt(dot(a, a));
    return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null;
}
function angle(a: Vec3, b: Vec3): number {
    return Math.atan2(Math.sqrt(dot(cross(a, b), cross(a, b))), dot(a, b));
}

/** The index of the first point at or after length `s` (points sorted by s). */
function at(sv: readonly number[], s: number): number {
    let lo = 0;
    let hi = sv.length - 1;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (sv[m]! < s) lo = m + 1;
        else hi = m;
    }
    return lo;
}

/**
 * The turns of a route: runs of points whose radius (heading change over +-TURN_PROBE_M) is under TURNING_RADIUS_TIMES the
 * level's least radius, cut where the turn changes side (a soft S is two turns). A corner of straight legs (the stub route)
 * is a turn of radius about zero.
 */
export function routeTurns(route: Route, rule: TurnRule, closed = false): RouteTurn[] {
    const p = route.points;
    const n = p.length;
    if (n < 3) return [];
    const sv = p.map((q) => q.s);
    const limitR = TURNING_RADIUS_TIMES * rule.minRadiusM;
    const turns: RouteTurn[] = [];
    let cur: { s0: number; s1: number; rad: number; minR: number; axis: Vec3 } | null = null;
    const close = (): void => {
        if (!cur) return;
        const deg = (cur.rad * 180) / Math.PI;
        turns.push({ s0: cur.s0, s1: cur.s1, deg, minRadiusM: cur.minR, sharp: deg > rule.usualTurnDeg + 1e-6 || cur.minR < rule.minRadiusM * 0.999 });
        cur = null;
    };
    for (let i = 1; i < n; i++) {
        const a = p[i - 1]!;
        const b = p[i]!;
        const da = angle(a.tangent, b.tangent);
        const ds = b.s - a.s;
        // the radius at this step: from the heading change over a window of +-TURN_PROBE_M (a kink of the stub: ds over its angle)
        const j0 = at(sv, a.s - TURN_PROBE_M);
        const j1 = Math.min(n - 1, at(sv, b.s + TURN_PROBE_M));
        const wa = angle(p[j0]!.tangent, p[j1]!.tangent);
        const ws = p[j1]!.s - p[j0]!.s;
        const r = wa > 1e-6 ? ws / wa : Infinity;
        const curv = b.curvature > 0 ? 1 / b.curvature : Infinity;
        const radius = Math.min(r, curv);
        const turning = da > 1e-6 && radius < limitR;
        if (!turning) {
            // a gap shorter than the probe inside a turn does not end it
            if (cur && b.s - cur.s1 > 2 * TURN_PROBE_M) close();
            continue;
        }
        const axis = unit(cross(a.tangent, b.tangent)) ?? [0, 1, 0];
        if (cur && dot(axis, cur.axis) < 0) close();
        if (!cur) cur = { s0: a.s, s1: b.s, rad: 0, minR: Infinity, axis };
        cur.s1 = b.s;
        cur.rad += da;
        cur.minR = Math.min(cur.minR, ds > 0 && b.curvature <= 0 ? Math.min(radius, ds / da) : radius);
        cur.axis = axis;
    }
    close();
    // a lap: the seam at gate 0 (the last point's heading against the first's) is a turn too, kept at the end of the lap
    const seam = closed ? angle(p[n - 1]!.tangent, p[0]!.tangent) : 0;
    if (seam > 1e-3) {
        const r = (2 * TURN_PROBE_M) / seam;
        const deg = (seam * 180) / Math.PI;
        if (r < limitR) turns.push({ s0: route.lengthM, s1: route.lengthM, deg, minRadiusM: r, sharp: deg > rule.usualTurnDeg + 1e-6 || r < rule.minRadiusM * 0.999 });
    }
    return turns;
}

/** Warmth at length `s`: 1 from WARN_LEAD_M before a sharp turn to its end, blending in over WARM_BLEND_M before that. */
export function warmthAt(s: number, turns: readonly RouteTurn[], lengthM: number, closed: boolean): number {
    let w = 0;
    for (const t of turns) {
        if (!t.sharp) continue;
        for (const shift of closed ? [0, lengthM] : [0]) {
            // on a lap a turn near gate 0 warms the end of the lap too
            const s0 = t.s0 + shift - WARN_LEAD_M;
            const s1 = t.s1 + shift;
            if (s >= s0 && s <= s1) return 1;
            if (s < s0 && s > s0 - WARM_BLEND_M) w = Math.max(w, 1 - (s0 - s) / WARM_BLEND_M);
        }
    }
    return w;
}

/** Options of ribbonPath: the level's turn rule, the ground under a point, a lap or not. */
export interface RibbonOptions { readonly rule: TurnRule; readonly closed: boolean; readonly ground?: GroundAt | null }

/** The ribbon's centre line from a route and the gates it was made from (their openings set how far it is lowered). */
export function ribbonPath(route: Route, gates: readonly RouteGate[], opt: RibbonOptions): RibbonPath {
    const p = route.points;
    const n = p.length;
    const turns = routeTurns(route, opt.rule, opt.closed);
    // where each leg starts and ends along the route
    const legS0: number[] = [];
    const legS1: number[] = [];
    for (const q of p) {
        if (legS0[q.leg] === undefined) legS0[q.leg] = q.s;
        legS1[q.leg] = q.s;
    }
    for (let i = 0; i < route.legs.length - 1; i++) if (legS0[i + 1] !== undefined) legS1[i] = legS0[i + 1]!;
    const pos: Vec3[] = [];
    const side: Vec3[] = [];
    const up: Vec3[] = [];
    const warm: number[] = [];
    const du: number[] = [];
    let lastSide: Vec3 = [1, 0, 0];
    for (let i = 0; i < n; i++) {
        const q = p[i]!;
        const leg = route.legs[q.leg];
        const ga = leg ? gates[leg.from] : gates[0];
        const gb = leg ? gates[leg.to] : gates[0];
        const s0 = legS0[q.leg] ?? 0;
        const s1 = legS1[q.leg] ?? s0;
        const f = s1 > s0 ? Math.min(1, Math.max(0, (q.s - s0) / (s1 - s0))) : 0;
        const opening = (ga?.openingM ?? 0) * (1 - f) + (gb?.openingM ?? ga?.openingM ?? 0) * f;
        const g = opt.ground ? opt.ground(q.pos[0], q.pos[1], q.pos[2]) : null;
        pos.push([q.pos[0], lowered(q.pos[1], opening, g !== null && Number.isFinite(g) ? g : null), q.pos[2]]);
        const sd = unit(cross(q.tangent, [0, 1, 0]));
        const sideV = sd && Math.abs(q.tangent[1]) < 0.95 ? sd : lastSide;
        lastSide = sideV;
        side.push(sideV);
        up.push(unit(cross(sideV, q.tangent)) ?? [0, 1, 0]);
        const w = warmthAt(q.s, turns, route.lengthM, opt.closed);
        warm.push(w);
        du.push(1 / (LAMP_STEP_M + (LAMP_STEP_WARM_M - LAMP_STEP_M) * w));
    }
    // the lamp coordinate: the integral of 1 / step, scaled on a lap to a whole number of lamps
    const raw: number[] = [0];
    for (let i = 1; i < n; i++) raw.push(raw[i - 1]! + ((p[i]!.s - p[i - 1]!.s) * (du[i]! + du[i - 1]!)) / 2);
    const total = raw[n - 1] ?? 0;
    const k = opt.closed && total > 0 ? Math.max(1, Math.round(total)) / total : 1;
    return { pos, side, up, u: raw.map((v) => v * k), warm, leg: p.map((q) => q.leg), s: p.map((q) => q.s), turns, legCount: route.legs.length };
}

/**
 * The brightness of each leg (leg i flies from gate i to gate i + 1) for the gate to fly `next` (-1: none, the editor: all at
 * full). 'lap': the legs to `next` and to the gate after full, farther legs a third, flown legs a fifth; 'next': only the full
 * legs; 'off': none. After the last gate of an open course (next >= gate count) every leg is flown.
 */
export function legLights(legCount: number, gateCount: number, next: number, closed: boolean, mode: LightPathMode): number[] {
    const out: number[] = [];
    for (let i = 0; i < legCount; i++) {
        if (mode === 'off') { out.push(0); continue; }
        if (next < 0) { out.push(LIGHT_FULL); continue; }
        if (next >= gateCount) { out.push(mode === 'lap' ? LIGHT_FLOWN : 0); continue; }
        const to = closed ? (i + 1) % gateCount : i + 1;
        const after = closed ? (next + 1) % gateCount : next + 1;
        let v: number;
        if (to === next || to === after) v = LIGHT_FULL;
        // flown: the legs ending at a gate behind `next` in this lap (on a lap the leg back to gate 0 is the finish, ahead)
        else if (to !== 0 && to < next) v = LIGHT_FLOWN;
        else v = LIGHT_FAR;
        out.push(mode === 'next' && v !== LIGHT_FULL ? 0 : v);
    }
    return out;
}

/** The ribbon's mesh: four vertices a point (strip left, right; fin bottom, top), uv (u, 0.5), two triangles a strip a step. */
export interface RibbonMesh { readonly positions: Float32Array; readonly uvs: Float32Array; readonly indices: Uint32Array; readonly vertexCount: number }

export function ribbonMesh(path: RibbonPath, widthM = RIBBON_WIDTH_M): RibbonMesh {
    const n = path.pos.length;
    const h = widthM / 2;
    const positions = new Float32Array(n * 12);
    const uvs = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) {
        const c = path.pos[i]!;
        const sd = path.side[i]!;
        const up = path.up[i]!;
        const v = [
            [c[0] - sd[0] * h, c[1] - sd[1] * h, c[2] - sd[2] * h],
            [c[0] + sd[0] * h, c[1] + sd[1] * h, c[2] + sd[2] * h],
            [c[0] - up[0] * h, c[1] - up[1] * h, c[2] - up[2] * h],
            [c[0] + up[0] * h, c[1] + up[1] * h, c[2] + up[2] * h]
        ];
        for (let k = 0; k < 4; k++) {
            positions.set(v[k]!, (i * 4 + k) * 3);
            uvs[(i * 4 + k) * 2] = path.u[i]!;
            uvs[(i * 4 + k) * 2 + 1] = 0.5;
        }
    }
    const idx: number[] = [];
    for (let i = 0; i + 1 < n; i++) {
        const a = i * 4;
        const b = a + 4;
        // the strip (0, 1) and the fin (2, 3); both faces drawn by the material (cull none)
        idx.push(a, b, a + 1, a + 1, b, b + 1);
        idx.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3);
    }
    return { positions, uvs, indices: new Uint32Array(idx), vertexCount: n * 4 };
}

/** The vertex colours (RGBA, linear 0..1): calm to warm by the point's warmth, times its leg's light; alpha 1 on a lit leg, 0
 *  on an unlit one (the material's alpha test drops it: mode 'next' draws only its two legs, in the same one draw call). */
export function ribbonColours(path: RibbonPath, lights: readonly number[], out?: Float32Array): Float32Array {
    const n = path.pos.length;
    const c = out && out.length === n * 16 ? out : new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
        const w = path.warm[i]!;
        const l = lights[path.leg[i]!] ?? 0;
        const r = (CALM_RGB[0] + (WARM_RGB[0] - CALM_RGB[0]) * w) * l;
        const g = (CALM_RGB[1] + (WARM_RGB[1] - CALM_RGB[1]) * w) * l;
        const b = (CALM_RGB[2] + (WARM_RGB[2] - CALM_RGB[2]) * w) * l;
        const a = l > 0 ? 1 : 0;
        for (let k = 0; k < 4; k++) c.set([r, g, b, a], (i * 4 + k) * 4);
    }
    return c;
}

/** The lamp texture's brightness at x in [0, 1) of one lamp period: the thread, a tail rising to the head, a short fade after it. */
export function lampProfile(x: number): number {
    const f = x - Math.floor(x);
    if (f <= LAMP_HEAD && f >= LAMP_HEAD - LAMP_TAIL) {
        const t = 1 - (LAMP_HEAD - f) / LAMP_TAIL;
        return THREAD_LEVEL + (1 - THREAD_LEVEL) * t * t;
    }
    if (f > LAMP_HEAD && f < LAMP_HEAD + LAMP_FADE) return THREAD_LEVEL + (1 - THREAD_LEVEL) * (1 - (f - LAMP_HEAD) / LAMP_FADE);
    return THREAD_LEVEL;
}

/** The texture offset (u) at time `tSec`: lamps move toward growing u (the direction of flight) at LAMP_RATE_HZ, whatever the craft does. */
export function lampOffset(tSec: number): number {
    const v = -tSec * LAMP_RATE_HZ;
    return v - Math.floor(v);
}

/** Where a lamp head is at time `tSec` in lamp coordinates (the head sits where frac(u + offset) = LAMP_HEAD). */
export function lampHeadU(tSec: number, k: number): number {
    return k + LAMP_HEAD - lampOffset(tSec);
}

/** The point of the ribbon `beforeM` metres before the length `s` (clamped to the route), for a label riding the path. */
export function pointBefore(path: RibbonPath, s: number, beforeM: number): Vec3 | null {
    if (path.pos.length === 0) return null;
    const i = at(path.s, s - beforeM);
    return path.pos[i]!;
}

/**
 * Lane n-path S3: the light path's point `beforeM` metres before a gate (a gate's small number rides there). The route enters
 * every gate along its normal (its lead-in, the level's straightM), so the point is on that line, lowered as the ribbon is;
 * `ground` the ground's height under it or null.
 */
export function approachPoint(gate: RouteGate, beforeM: number, ground: number | null): Vec3 {
    const n = gate.normal;
    return [gate.pos[0] - n[0] * beforeM, lowered(gate.pos[1] - n[1] * beforeM, gate.openingM, ground), gate.pos[2] - n[2] * beforeM];
}

/** The lowered height of a point (for tests and the editor): the centre's y minus LOWER_SHARE of the opening, at least the gap over the ground. */
export function lowered(y: number, openingM: number, ground: number | null): number {
    const v = y - LOWER_SHARE * openingM;
    return ground === null ? v : Math.max(v, ground + GROUND_GAP_M);
}
