// Lane gen4a (train 4, design gen4.md section 3): the course the pilot asked for (request.ts) on the walls of the flight.
//
//   analyse   analyzeScan: the quality map, the scanned territory, ground, roofs, ceilings, the core and the kind (scan.ts).
//   size      D = the flown craft's diameter; the gate's opening is the level's openingD x D (the ladder step k =
//             opening / RING_DIAMETER_M, so the old gate shapes, margins and proofs are reused through scaledParams), and
//             it steps down to RING_MIN_DRONE_DIAMETERS (4 D) when nothing fits (shrunk).
//   zone      a gate's centre stands inside the scanned territory (footprint, over groundTop + the low edge, under
//             roofTop + 2 openings), on a tile of quality >= GOOD_Q (not with anyQuality), and by the scan's kind: a room
//             under its ceiling, a city from above at least CITY_LOW_M x unit over the ground (between and over the roofs),
//             a street at eye level, an object near its core, plants under their leaves' top. Compact keeps within
//             zoneR of the core, wide takes the whole footprint.
//   walk      generateCourse with CourseOptions.place: the plain walk from the zone's cell nearest the core, out within
//             zoneR and home; always closed (generate.ts closeAt).
//   relax     when the zone holds too few candidates, the quality rule and then the kind rule are dropped (never a
//             refusal while a gate fits anywhere in the territory).
import { COURSE_DEFAULTS, EYE_HI_M, EYE_LO_M, GENERATOR_NAME, LOW_EDGE_M, RING_DIAMETER_M, RING_MIN_FREE_M, RING_TUBE_M, SQUARE_BAR_M, SQUARE_MIN_FREE_M, SQUARE_SIDE_M, courseTitle, generateCourse } from './generate';
import type { CourseParams, CoursePlace } from './generate';
import { RING_MIN_DRONE_DIAMETERS, SMALLEST_DRONE_RADIUS_M, freeAtMargin, scaledParams } from './fit';
import { FREE_DEFAULTS, clearanceM, cellCentre, cellOf } from './freespace';
import type { FreeSpace } from './freespace';
import { checkTrack, flownStart, marginOf, sweeperOf } from './check';
import { GENERATOR_VERSION_ROUTE, LEVEL_TABLE, START_MIN_M, courseRouteLimits, courseStartPose, craftScaleOf, gatesInStartCone, levelLimits, route, routeGates, shrunkLimits, startPose, TINY_SCALE } from './route';
import type { Route, RouteGate, RouteLimits } from './route';
import { createRng } from './rng';
import { MAX_LEG_M } from './server';
import { analyzeScan, scanTile } from './scan';
import { massAt } from './splat-density';
import type { SplatDensity } from './splat-density';
import type { ScanAnalysis } from './scan';
import { LEVELS, VOXEL_VIEW_GATES, addedLinkId, courseLinkId, gapsValid } from './request';
import { addRoom, joinCourses, occupiedOf } from './extend';
import type { CourseForbid, CourseGaps, CourseLevel, CourseRequest, LevelRules, PlanAnswer, PlanHooks, PlanInput, PlanStats, ScanKind } from './request';
import type { Quat, SceneTransform, TrackFile, TrackGate, Vec3, VoxelCollision } from './types';

/** a tile is well scanned from this share of the scan's best tenth (ESTIMATE, design section 3). Lane w1-forbid: read only
 *  by an old link's 'rough' path (ZoneFilter) and the stats' goodShare: it is the voxels' roughness, not the capture */
export const GOOD_Q = 0.5;
/**
 * Lane w1-forbid (design w1-diag R3): a tile whose splat mass (splat-density.ts massAt at its centre) is under this share of
 * the scan's median mass takes no gate and is no territory for the compact zone. MEASURED (gen-quality --calibrate on the
 * full set, 2026-11-28, evidence/2026-11-19/w1-forbid/s3-calibrate-map3.json): at 1 no tile the judge calls poor (rank under
 * 0.2) is allowed on any of the six scans, while the judge's good tiles (rank 0.5 and up) forbidden are 0.01 to 0.28
 * (7a475d38 the most); at 0.75 eb5f51dc still allows 0.18 of its poor tiles (its dark field far from the camera).
 */
export const FORBID_SHARE = 1;
/** the shares tried in turn while no course at all is laid (never a refusal): FORBID_SHARE x each; the last, 0, is 'no map' */
export const FORBID_LADDER: readonly number[] = Object.freeze([1, 0.5, 0.25, 0]);
/** the share of a plan's deadline kept for the ladder's last step, 'no map' (never a refusal). MEASURED (gen-quality
 *  --set full, 2026-11-28): a course with no map took at most 17 s on the set but 7a475d38 (60 s); even slices of the
 *  deadline (30 s a step) cut 7a475d38's first share short and laid its good anchor at share 0.25 (a gate at judge rank
 *  0.19); a quarter (30 s of 120) leaves the first share 90 s */
export const FORBID_RESERVE = 0.25;

/** the deadline of step `si` of `n` of the share ladder, for a plan begun at `begun` with deadline `at`: every step but the
 *  last stops FORBID_RESERVE of the plan's time before the deadline; the last step has the deadline itself */
export function shareStepAt(si: number, n: number, begun: number, at: number): number {
    return si < n - 1 ? at - (at - begun) * FORBID_RESERVE : at;
}

/** lane n-route2 S3: the share of a plan's deadline the route block (generation 3) may use before the walk, its fallback,
 *  takes the rest; without it a scan where the route used all the time left the walk none (a refusal). ESTIMATE: half */
export const ROUTE_SHARE = 0.5;

/** the deadline of the route block of a plan begun at `begun` with deadline `at` (Infinity stays Infinity) */
export function routeStepAt(begun: number, at: number, share: number = ROUTE_SHARE): number {
    return at === Infinity ? at : begun + (at - begun) * share;
}

/** lane n-route2 S4: the part of ROUTE_SHARE kept for the level's open course (a room where every closed lap failed used
 *  the whole route slice): the laps stop at ROUTE_SHARE - OPEN_SHARE of the plan's time. ESTIMATE: a tenth */
export const OPEN_SHARE = 0.1;

/** cityAbove: a gate's centre stands at least this many m x unit over the ground (ESTIMATE, design: 4 m) */
export const CITY_LOW_M = 4;
/** candidates per wanted gate below which a zone rule is dropped (ESTIMATE: generate.ts BAND_CANDS_PER_GATE) */
export const ZONE_CANDS_PER_GATE = 8;
/** compact: the zone's radius is at least this many shortest legs (ESTIMATE, design: 3 legs) */
export const COMPACT_LEGS = 3;
/** gen4a A3: walks per zone tier (the asked seed, then seeds derived from it) while the course stays under gatesMin (a
 *  street walk turns corners and no late gate sees the start: Wroclaw beginner seed 1 closed at 1 gate) */
export const WALK_VARIANTS = 3;
/** lane fix-live7: Add here (PlanInput.keep) wants a new gate at most this far from the drone, flat flown m (the dialog's
 *  promise: new gates round the drone, one within 10 m). A walk whose full course has none is followed by the tier's other
 *  walk variants, and a full course with one is kept over it; when no variant has one the far course stays (no refusal).
 *  Eb5f51dc by 14 old gates: 7 of 20 seeds began 11-12 m away */
export const ADD_NEAR_M = 10;
/** the walks per tier on Add here while its full course has no new gate within ADD_NEAR_M (WALK_VARIANTS otherwise) */
export const ADD_WALK_VARIANTS = 6;
/** one walk down planCourse's opening ladder: the zone tiers tried at each opening; `always` false: a pass that drops a
 *  rule (quality, or the kind rule of a room, cityAbove or plants), run only when no pass before laid a course at all */
interface LadderPass {
    readonly tiers: readonly number[];
    readonly always: boolean;
}
/** the walk seed of variant v (0: the asked seed itself); the same link always gives the same variants */
export function walkSeed(seed: number, v: number): number {
    return v === 0 ? seed >>> 0 : (seed ^ Math.imul(0x9e3779b1, v)) >>> 0;
}
/** the version of an asked course: '5.<b|m|p><c|w|v>' (the same letters as the link, request.ts) */
export const GENERATOR_VERSION_PLAN = '5';

/** The rules a course is laid by, all in flown m (derived from the request, the craft and the analysis). */
export interface PlanRules {
    readonly level: LevelRules;
    readonly D: number;
    /** the ladder of openings tried, flown m: the level's, then down to 4 D */
    readonly openings: readonly number[];
    readonly zoneR: number;
    readonly legMinM: number;
    readonly legMaxM: number;
    readonly gates: number;
}

/** the level one step harder (beginner -> medium -> pro; pro stays): its walk turns sharper and its legs are shorter */
export const HARDER: Readonly<Record<CourseLevel, CourseLevel>> = { beginner: 'medium', medium: 'pro', pro: 'pro' };

/**
 * gap-gen S1: the rules of `level` walked by the walk of `walk`: the turn, axis and climb rules and the shortest leg of
 * `walk`; the opening ladder, the gate counts and the elements stay the level's. A street has no room for a beginner's loop
 * of 60 degree turns (Wroclaw 70b50d42 beginner: 2 of 5 gates) and a skull on a table at x1 none for a medium's 105
 * degree turns (no course at all, while pro's 150 degree turns laid 3 gates): the opening is what makes a level easy to
 * fly, so a sharper walk with the level's own gates is kept over a short course or none.
 */
export function walkedBy(level: CourseLevel, walk: CourseLevel): LevelRules {
    const own = LEVELS[level], w = LEVELS[walk];
    return walk === level ? own : { ...own, legMinD: Math.min(own.legMinD, w.legMinD), turnCosMin: w.turnCosMin, axisCosMin: w.axisCosMin, climbMax: w.climbMax };
}

/** one ask of the fallback chain: the request laid (its level's gates) and the level whose walk lays it */
export interface FallbackAsk {
    readonly req: CourseRequest;
    readonly walk: CourseLevel;
}

/**
 * gap-gen S1 (G1: never a refusal at the size he flies): the asks walked in turn while no course at all was laid: the asked
 * one; compact when wide was asked (the walk keeps near the core: a smaller box, a shorter loop); then compact with the walk
 * of each harder level (the design said 'one level easier'; an easier level has a larger gate, longer legs and gentler
 * turns, so it never fits where the asked one did not; the code wins). The course keeps the asked link (the chain is fixed,
 * so the same link lays the same course).
 */
export function fallbackAsks(request: CourseRequest): FallbackAsk[] {
    const out: FallbackAsk[] = [{ req: request, walk: request.level }];
    const compact: CourseRequest = { ...request, spread: 'compact', anyQuality: false };
    if (request.spread === 'wide' || request.anyQuality) out.push({ req: compact, walk: request.level });
    for (let w = request.level; HARDER[w] !== w; ) {
        w = HARDER[w];
        out.push({ req: compact, walk: w });
    }
    return out;
}

export function planRules(request: CourseRequest, craftRadiusM: number, a: ScanAnalysis, walk: CourseLevel = request.level): PlanRules {
    const level = walkedBy(request.level, walk);
    const D = 2 * craftRadiusM;
    const openings: number[] = [];
    for (let d = level.openingD; d > RING_MIN_DRONE_DIAMETERS; d = Math.max(RING_MIN_DRONE_DIAMETERS, d * 0.75)) openings.push(d * D);
    openings.push(RING_MIN_DRONE_DIAMETERS * D);
    const legMinM = level.legMinD * D;
    const wide = request.spread === 'wide' || request.anyQuality;
    const zoneR = wide ? Math.max(a.extentM / 2, a.coreRadiusM) : Math.max(a.coreRadiusM, COMPACT_LEGS * legMinM);
    const legMaxRaw = Math.min(MAX_LEG_M, Math.max(level.legMaxD * D, level.legMaxFloorM * Math.min(1, zoneR / 20)));
    const legMaxM = Math.max(1.5 * legMinM, Math.min(legMaxRaw, 2 * zoneR));
    const gatesMax = request.anyQuality ? VOXEL_VIEW_GATES : level.gatesMax;
    const gates = Math.max(level.gatesMin, Math.min(gatesMax, Math.round((2 * zoneR) / ((legMinM + legMaxM) / 2))));
    return { level, D, openings, zoneR, legMinM, legMaxM, gates };
}

/** the lowest a gate's lower edge may be over the tile's ground, flown m: LOW_EDGE_M x unit, never over one opening (a
 *  table-top scan flown at x1 has no 0.3 m of air over its table for a whoop's gate) */
export function lowEdgeM(a: ScanAnalysis, openingM: number): number {
    return Math.min(LOW_EDGE_M * a.unitM, openingM);
}

const flat2 = (a: Vec3, b: Vec3): number => (a[0] - b[0]) * (a[0] - b[0]) + (a[2] - b[2]) * (a[2] - b[2]);

/** the territory rule: centre p with a gate reaching `half` above and below it: its lower edge over the ground plus the
 *  low edge, its centre at most two openings over the roofs (the walk's free radius of 1.4 rings keeps a gate's top edge
 *  further from a skull than two openings minus its half would allow) */
function insideAt(a: ScanAnalysis, p: Vec3, half: number, openingM: number): boolean {
    const t = scanTile(a, p);
    if (t < 0 || a.footprint[t] !== 1) return false;
    const g = a.groundTop[t]!, r = a.roofTop[t]!;
    if (!Number.isFinite(g) || p[1] - half < g + lowEdgeM(a, openingM)) return false;
    return !Number.isFinite(r) || p[1] <= r + 2 * openingM;
}

/** the loosest zone tier: the territory only (zoneAt) */
export const LOOSEST_TIER = 3;

/**
 * Lane w1-forbid: which tiles a request keeps off (request.ts CourseForbid).
 *   rough  the roughness filter of tiers 0 and 2 (a.quality < GOOD_Q), an old link's own path, unchanged
 *   mass   `allowed[t]` 0: a tile under the share of the median splat mass; it is kept off at every tier; and a point of
 *          an allowed tile whose own mass is under `min` (a tile at the scan's edge is dense at its centre and empty in a
 *          corner: 7a475d38's spawn medium seed 2 laid a gate in such a corner, mass 0, judge rank 0.05)
 *   none   nothing is kept off
 */
export type ZoneFilter =
    | { readonly by: 'rough' }
    | { readonly by: 'mass'; readonly allowed: Uint8Array; readonly share: number; readonly density: SplatDensity; readonly transform: SceneTransform; readonly min: number }
    | { readonly by: 'none' };
export const ROUGH_FILTER: ZoneFilter = Object.freeze({ by: 'rough' });
const NO_FILTER: ZoneFilter = Object.freeze({ by: 'none' });

/** a tile is allowed (1) when its centre's splat mass, read in the walls' frame (the flight's transform undone), is at least
 *  `share` x the map's median */
export function allowedTiles(a: ScanAnalysis, d: SplatDensity, transform: SceneTransform, share: number): Uint8Array {
    const out = new Uint8Array(a.nx * a.nz);
    const s = transform[0], min = share * d.median;
    for (let t = 0; t < out.length; t++) {
        const cx = a.x0 + ((t % a.nx) + 0.5) * a.tileM, cz = a.z0 + (Math.floor(t / a.nx) + 0.5) * a.tileM;
        out[t] = massAt(d, (cx - transform[1]) / s, (cz - transform[3]) / s) >= min ? 1 : 0;
    }
    return out;
}

/** the filter's verdict on point p of tile t (t >= 0); `tier` matters only for 'rough' */
function keptOff(f: ZoneFilter, a: ScanAnalysis, t: number, tier: number, request: CourseRequest, p: Vec3): boolean {
    if (f.by === 'mass') {
        const s = f.transform[0];
        return f.allowed[t] !== 1 || massAt(f.density, (p[0] - f.transform[1]) / s, (p[2] - f.transform[3]) / s) < f.min;
    }
    return f.by === 'rough' && (tier === 0 || tier === 2) && !request.anyQuality && a.quality[t]! < GOOD_Q;
}

/** the zone's rules, strictest first; `tier` 0 all, 1 without the quality rule, 2 without the kind rule (the quality rule
 *  kept: Forest Floor at x1 has no whoop gate under its leaves, and its courses then left the good tiles: goodShare
 *  0.4-0.6), 3 (LOOSEST_TIER) without both. Lane w1-forbid: 'the quality rule' is the filter's (ZoneFilter): the roughness
 *  of an old link at tiers 0 and 2, the splat mass map at every tier, none without a map */
export function zoneAt(a: ScanAnalysis, request: CourseRequest, rules: PlanRules, openingM: number, tier: number, anchor: Vec3, filter: ZoneFilter = ROUGH_FILTER): (p: Vec3) => boolean {
    const k = openingM / RING_DIAMETER_M;
    const half = (SQUARE_SIDE_M / 2 + SQUARE_BAR_M) * k;
    const u = a.unitM;
    const compact = request.spread === 'compact' && !request.anyQuality;
    const r2 = rules.zoneR * rules.zoneR;
    // the object's own rule stays round the object (the analysis core): a course round the skull, not round the pilot
    const objR2 = 9 * a.coreRadiusM * a.coreRadiusM;
    return (p) => {
        if (!insideAt(a, p, half, openingM)) return false;
        if (compact && flat2(p, anchor) > r2) return false;
        const t = scanTile(a, p);
        if (keptOff(filter, a, t, tier, request, p)) return false;
        if (tier >= 2) return true;
        const g = a.groundTop[t]!;
        switch (a.kind) {
            case 'room': {
                const c = a.ceiling[t]!;
                return Number.isFinite(c) && p[1] + half <= c;
            }
            case 'cityAbove':
                return p[1] >= g + CITY_LOW_M * u;
            case 'street':
                return p[1] >= g + EYE_LO_M * u && p[1] <= g + EYE_HI_M * u + half;
            case 'object':
                return flat2(p, a.core) <= objR2;
            case 'plants': {
                const r = a.roofTop[t]!;
                return Number.isFinite(r) && p[1] + half <= r;
            }
            default:
                return true;
        }
    };
}

/** the Scene sizes a no-room answer may offer (the same steps as apps/fly course/finish.ts NO_COURSE_SIZES) */
export const FIT_SIZES: readonly number[] = Object.freeze([1, 2, 3, 5, 10, 30]);
/** fitSize asks this much more than the free radius alone: a usable room needs volume past the gate's own radius
 *  (MEASURED, plan.test.ts crowdedPocket: radius 0.55 of the need at x1, the radius alone asks x2 which has no room) */
export const FIT_SLACK = 1.25;

/** the largest free radius of any free cell in a zone (a no-room scan has no usable cell to measure) against the radius
 *  a ring of step k needs (>= 1: a gate fits) */
function roomRatio(free: FreeSpace, k: number, at: (p: Vec3) => boolean): number {
    let best = 0;
    for (let i = 0; i < free.solid.length; i++) {
        if (free.solid[i] !== 0) continue;
        const c = clearanceM(free, i);
        if (c > best && at(cellCentre(free, i))) best = c;
    }
    return best / (RING_MIN_FREE_M * k);
}

/**
 * The Scene size at which a no-room scan gives the smallest gate room: the walls grow with the size and the craft does
 * not, so the free radius grows as size; `ratio` is the largest free radius against the 4 D gate's need at `size`. The
 * first FIT_SIZES step over `size` that reaches FIT_SLACK x size / ratio (a ratio >= 1 that still gave no course asks the next step:
 * more room for the legs); null when no step is large enough or there is no free cell at all.
 */
export function fitSizeFor(size: number, ratio: number): number | null {
    if (!(ratio > 0)) return null;
    const want = (FIT_SLACK * size) / Math.min(1, ratio);
    for (const s of FIT_SIZES) if (s > size + 1e-6 && s >= want - 1e-6) return s;
    return null;
}

/** the walk's candidate cells (generate.ts walkCourse without a quality map: usable, a ring's free radius) in a zone */
function zoneCount(free: FreeSpace, k: number, at: (p: Vec3) => boolean): number {
    let n = 0;
    for (let i = 0; i < free.room.length; i++) if (free.room[i]! >= 0 && clearanceM(free, i) >= RING_MIN_FREE_M * k && at(cellCentre(free, i))) n++;
    return n;
}

/** the free-space box: the zone's tiles, from the lowest ground to the highest roof plus two openings */
function zoneBox(a: ScanAnalysis, request: CourseRequest, rules: PlanRules, openingM: number, anchor: Vec3, allowed: Uint8Array | null): { min: Vec3; max: Vec3 } | null {
    const compact = request.spread === 'compact' && !request.anyQuality;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let tz = 0; tz < a.nz; tz++)
        for (let tx = 0; tx < a.nx; tx++) {
            const t = tz * a.nx + tx;
            if (a.footprint[t] !== 1 || !Number.isFinite(a.groundTop[t]!)) continue;
            // lane w1-forbid: a forbidden tile is no territory of the zone
            if (allowed && allowed[t] !== 1) continue;
            const lx = a.x0 + tx * a.tileM, lz = a.z0 + tz * a.tileM;
            const c: Vec3 = [lx + a.tileM / 2, 0, lz + a.tileM / 2];
            if (compact && Math.sqrt(flat2(c, anchor)) > rules.zoneR + a.tileM) continue;
            x0 = Math.min(x0, lx);
            x1 = Math.max(x1, lx + a.tileM);
            z0 = Math.min(z0, lz);
            z1 = Math.max(z1, lz + a.tileM);
            y0 = Math.min(y0, a.groundTop[t]!);
            const r = a.roofTop[t]!;
            y1 = Math.max(y1, (Number.isFinite(r) ? r : a.groundTop[t]!) + 2 * openingM, a.groundTop[t]! + EYE_HI_M * a.unitM + openingM);
        }
    if (!(x1 > x0)) return null;
    // a tile and an opening more at each side: the walls that close the footprint stand in the box, so the free space's
    // enclosure rays hit them (a box cut at the footprint's edge leaves a closed pocket 'badly scanned' at any size)
    const pad = a.tileM + openingM;
    return { min: [x0 - pad, y0 - openingM, z0 - pad], max: [x1 + pad, y1 + openingM, z1 + pad] };
}

/** the free-space cell a course is laid in at most, in openings (a ring's free radius is measured in cells) */
export const CELL_PER_OPENING = 0.5;

/**
 * The zone box clipped to the course's own reach around the start: a loop of N legs of at most L m spans at most N x L / 2,
 * and the box is shrunk further until maxCells cells of max(blockM, CELL_PER_OPENING x opening) hold it. A 1 km aerial
 * scan flown at x1 by a whoop (Laval eb5f51dc) gave a 3.2 m cell against a 0.85 m gate in the whole-scan box: no cell
 * usable, no course.
 */
export function clipBox(box: { min: Vec3; max: Vec3 }, start: Vec3, reachM: number, openingM: number, voxelM: number): { min: Vec3; max: Vec3 } {
    const cell = Math.max(4 * voxelM, CELL_PER_OPENING * openingM);
    const maxVol = FREE_DEFAULTS.maxCells * cell * cell * cell;
    let h = reachM;
    let out = box;
    for (let i = 0; i < 8; i++) {
        const min = [0, 1, 2].map((ax) => Math.max(box.min[ax]!, Math.min(start[ax]!, box.max[ax]!) - h)) as unknown as Vec3;
        const max = [0, 1, 2].map((ax) => Math.min(box.max[ax]!, Math.max(start[ax]!, box.min[ax]!) + h)) as unknown as Vec3;
        out = { min, max };
        const vol = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
        if (!(vol > maxVol)) break;
        h *= 0.98 * Math.cbrt(maxVol / vol);
    }
    return out;
}

/** How far an asked course reaches from its start, flown m (shrink: the opening against the level's). */
export interface WalkReach {
    /** the out half keeps within it (CoursePlace.reachM): the zone, and the diameter of a circle of the loop's own length
     *  (gates x the mean leg / pi; the start is on the loop, not at its centre), never under half of the server's 60 m leg
     *  (two gates within it of the start are within 60 m of each other). A 127 m zone let a pro course wander out and its
     *  closing leg pass the server's 60 m (1994c65c). */
    readonly walkR: number;
    /** the free-space box's half size around the start (clipBox): the walk's reach and one leg past it (the way home starts
     *  from the out half's last gate), never more than the whole loop laid out straight. That straight loop (24 x 20 m pro
     *  legs: 260 m) over 1994c65c (voxel 0.8 m) gave a box of 3.2 m cells against a 0.43 m gate: pro wide had no course at
     *  all (audit run 4); with this box, 24 gates in 1.8 s. */
    readonly boxR: number;
}

export function walkReach(R: PlanRules, shrink: number): WalkReach {
    const legMax = R.legMaxM * shrink;
    const reach = (R.gates * legMax) / 2 + legMax;
    const loopR = Math.max((R.gates * (R.legMinM * shrink + legMax) * 0.5) / Math.PI, MAX_LEG_M / 2);
    const walkR = Math.min(R.zoneR, loopR);
    return { walkR, boxR: Math.min(reach, walkR + legMax) };
}

/**
 * Every leg of a track within the server's MAX_LEG_M, flown m: validateServerTrack's own leg rule (each gate to the next,
 * and the last to the first when the course has laps). planCourse keeps no course the Save would refuse: Lublin pro wide
 * seed 2 walked a 61 m leg from gate 1 to gate 2 (audit run 5); its other rules (a whoop's gate size in scene units over
 * x5.6) are the format's, not the walk's, and are not asked here.
 */
export function legsWithinServer(track: TrackFile): boolean {
    const s = track.transform[0];
    const g = track.gates;
    const legs: [number, number][] = g.slice(1).map((_, i) => [i, i + 1]);
    if ((track.laps ?? 1) > 1 && g.length > 1) legs.push([g.length - 1, 0]);
    return legs.every(([a, b]) => {
        const p = g[a]!.pos, q = g[b]!.pos;
        const dx = p[0]! - q[0]!, dy = p[1]! - q[1]!, dz = p[2]! - q[2]!;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) * s <= MAX_LEG_M;
    });
}

/**
 * Lane m90-gen (the owner's message 90: "the obstacles are generated very close to each other"): the pilot's distances
 * hold on `track`. Every leg legsWithinServer measures (each gate to the next, the last to the first when the course has
 * laps; gate centres, flown m) lies within [minM, maxM], and every two gates, of one leg or not, stand at least minM apart
 * (gates of different legs that end up side by side are "too close" too). Always true without distances.
 */
export function gapsHold(track: TrackFile, gaps: CourseGaps | undefined): boolean {
    if (!gaps) return true;
    const s = track.transform[0];
    const g = track.gates;
    const d = (a: number, b: number): number => {
        const p = g[a]!.pos, q = g[b]!.pos;
        const dx = p[0]! - q[0]!, dy = p[1]! - q[1]!, dz = p[2]! - q[2]!;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) * s;
    };
    for (let i = 0; i + 1 < g.length; i++) if (d(i, i + 1) > gaps.maxM) return false;
    if ((track.laps ?? 1) > 1 && g.length > 2 && d(g.length - 1, 0) > gaps.maxM) return false;
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (d(i, j) < gaps.minM) return false;
    return true;
}

/** lane m90-gen: what the generator keeps inside the pilot's distances, flown m: a gate's place is written to 1 mm of the
 *  scan's units (placedTrack r3), so a leg laid at exactly the asked distance may read 2 x 0.9 mm x sqrt 3 x scale off */
export function gapSlackM(transform: SceneTransform): number {
    return 0.004 * Math.abs(transform[0]) + 1e-6;
}

/** lane m90-gen: the scales at which layout gates `gates` (scale 1) keep the pilot's distances with `slack`: the least by
 *  the plan distances (a climb only lengthens a leg), the greatest by the 3-D ones (a climb grows at most with the scale);
 *  null when none */
export function gapScales(gates: readonly { readonly pos: readonly number[] }[], open: boolean, gaps: CourseGaps, slack: number): { lo: number; hi: number } | null {
    const n = gates.length;
    if (n < 2) return null;
    let pairMin = Infinity, legMax = 0;
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            const p = gates[i]!.pos, q = gates[j]!.pos;
            const dx = p[0]! - q[0]!, dy = p[1]! - q[1]!, dz = p[2]! - q[2]!;
            pairMin = Math.min(pairMin, Math.sqrt(dx * dx + dz * dz));
            if (j === i + 1 || (!open && i === 0 && j === n - 1)) legMax = Math.max(legMax, Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
    if (!(pairMin > 0 && legMax > 0)) return null;
    const lo = (gaps.minM + slack) / pairMin, hi = (gaps.maxM - slack) / legMax;
    return lo <= hi ? { lo, hi } : null;
}

/** a tile a course can grow from: on the scanned footprint, with ground */
const usableTile = (a: ScanAnalysis, t: number): boolean => t >= 0 && a.footprint[t] === 1 && Number.isFinite(a.groundTop[t]!);

/**
 * Lane w1-anchor (design w1-diag, R1): where a course grows from, flown world. The request's anchor is the pilot's place
 * (the drone in the air or paused in the air; the spawn, the author's camera, when parked or just loaded); when its own tile
 * is not usable, the nearest usable tile's centre (at the anchor's height), never the core. A request with no anchor is an
 * old 'g2.' link: the analysis core, the course that link laid before this lane (a.core = the detail-richest window of the
 * voxels, which on eb5f51dc lies 485 m from the author's camera in a badly captured field: w1-diag Cause).
 */
export function anchorOf(input: PlanInput, a: ScanAnalysis, allowed: Uint8Array | null = null): Vec3 {
    const p = input.request.anchor;
    // lane w1-forbid: with the splat mass map a forbidden tile is no usable tile either (the anchor, or an old core, moves
    // to the nearest allowed one by the same rule)
    const usable = (t: number): boolean => usableTile(a, t) && (!allowed || allowed[t] === 1);
    if (!p && !allowed) return a.core;
    const at: Vec3 = p ? [p[0], p[1], p[2]] : a.core;
    if (usable(scanTile(a, at))) return at;
    // lane w1-forbid: moved by the map, the anchor goes to the nearest allowed tile whose ground is not above it (the pilot's
    // own level) when there is one: 70b50d42's poor anchor (a street at 3 m) moved to the nearest allowed tile at -28.8,
    // -23.2, a building whose 'ground' is its roof at 14 m: 360 walks laid nothing there, with or without the map, in 160 s;
    // from the nearest street tile the first walk laid a course
    const level = (t: number): boolean => usable(t) && !(a.groundTop[t]! > at[1]);
    const nearest = (ok: (t: number) => boolean): Vec3 | null => {
        let best = -1, bestD = Infinity;
        for (let t = 0; t < a.nx * a.nz; t++) {
            if (!ok(t)) continue;
            const cx = a.x0 + ((t % a.nx) + 0.5) * a.tileM, cz = a.z0 + (Math.floor(t / a.nx) + 0.5) * a.tileM;
            const d = (cx - at[0]) * (cx - at[0]) + (cz - at[2]) * (cz - at[2]);
            if (d < bestD) {
                bestD = d;
                best = t;
            }
        }
        return best < 0 ? null : [a.x0 + ((best % a.nx) + 0.5) * a.tileM, at[1], a.z0 + (Math.floor(best / a.nx) + 0.5) * a.tileM];
    };
    return (allowed ? nearest(level) : null) ?? nearest(usable) ?? at;
}

/** where the walk starts: over the anchor (anchorOf), half way between its ground and its roof or ceiling (a street at eye
 *  height; the walk takes the nearest zone cell) */
function startOf(a: ScanAnalysis, openingM: number, anchor: Vec3): Vec3 {
    const t = scanTile(a, anchor);
    const g = t >= 0 ? a.groundTop[t]! : NaN;
    if (!Number.isFinite(g)) return anchor;
    const c = a.ceiling[t]!, r = a.roofTop[t]!;
    const eye = g + EYE_HI_M * a.unitM;
    const top = a.kind === 'street' ? eye : Number.isFinite(c) ? c : Number.isFinite(r) ? Math.max(r, eye) : eye;
    return [anchor[0], Math.max(g + lowEdgeM(a, openingM) + openingM, (g + top) / 2), anchor[2]];
}

/** the starts tried in turn: startOf, then one opening over the anchor's roof when that is higher (inside the territory:
 *  insideAt allows a centre up to two openings over the roofs) */
function startsOf(a: ScanAnalysis, openingM: number, anchor: Vec3): Vec3[] {
    const s = startOf(a, openingM, anchor);
    const t = scanTile(a, anchor);
    const r = t >= 0 ? a.roofTop[t]! : NaN;
    return Number.isFinite(r) && r + openingM > s[1] + openingM ? [s, [anchor[0], r + openingM, anchor[2]]] : [s];
}

/** lane w1-forbid: the filter a plan lays by: the request's (absent: 'rough', an old link); 'mass' without a map is 'none' */
export function forbidOf(input: PlanInput): CourseForbid {
    const f = input.request.forbid ?? 'rough';
    return f === 'mass' && !input.density ? 'none' : f;
}

/** lane w1-forbid: the share ladder of a filter (FORBID_LADDER for the map; one step, 0, for the others) */
function forbidShares(forbid: CourseForbid): readonly number[] {
    return forbid === 'mass' ? FORBID_LADDER.map((f) => f * FORBID_SHARE) : [0];
}

/** lane w1-forbid: the zone filter of one share step (a share of 0 with the map forbids nothing) */
function filterFor(input: PlanInput, a: ScanAnalysis, forbid: CourseForbid, share: number): ZoneFilter {
    const { transform } = input;
    return forbid === 'rough' ? ROUGH_FILTER : forbid === 'mass' && share > 0 ? { by: 'mass', allowed: allowedTiles(a, input.density!, transform, share), share, density: input.density!, transform, min: share * input.density!.median } : NO_FILTER;
}

/** the allowed tiles of a filter (null: every tile, as far as the filter goes) */
function allowedOf(f: ZoneFilter): Uint8Array | null {
    return f.by === 'mass' ? f.allowed : null;
}

/** lane n-route2: where a path-first course grows from (the anchor, anchorOf) and the filter that keeps its gates off the
 *  badly scanned part (ZoneFilter), the same pair the walk lays by at one step of the share ladder */
export interface RouteGround {
    readonly anchor: Vec3;
    readonly filter: ZoneFilter;
    /** lane fix-gen3: a Here ask of generation 4 (absent: no bound, every older link) */
    readonly here?: HereBound;
}

/**
 * Lane fix-gen3: a Here ask of generation 4 is laid by the pilot or not at all (the owner, 2026-11-25: 'generate here' lays
 * the course round the pilot; the quality map only forbids, it never pulls the course away from him). A course counts only
 * when its gate 1 stands within ANCHOR_GATE_M of `at` (the place asked, request.anchor: lane fix-gen4; never the anchor
 * the mass map moved, anchorOf) over the ground; every
 * step of planCourse that lays a Here ask (layByRoute's near and far laps, routeOverScan, the open course, the walk) asks
 * hereHolds. `far` counts the courses refused for that alone: planCourse then answers 'not-here', not 'no-room'. The far
 * course it repairs: 'g3.iviw32.bc.0.2.0.m2' on 887f27aa, gate 1 41.5 m from the pilot (docs/wip/fix-gen3.md S1).
 */
export interface HereBound {
    readonly at: Vec3;
    far: number;
}

/** the bound of a request at `at` (planCourse: the place asked, request.anchor): generation 4, Here (compact, not voxels only), no kept course */
export function hereBoundOf(request: CourseRequest, at: Vec3, keep: boolean): HereBound | undefined {
    return request.generation === 4 && !keep && request.spread === 'compact' && !request.anyQuality ? { at: [at[0], at[1], at[2]], far: 0 } : undefined;
}

/** gate 1 of `track` (the course frame) within ANCHOR_GATE_M of the bound's place over the ground (always, without a bound);
 *  a course refused counts in `here.far` */
export function hereHolds(track: TrackFile, transform: SceneTransform, here: HereBound | undefined): boolean {
    const g = track.gates[0];
    if (!here || !g) return true;
    const dx = transform[0] * g.pos[0] + transform[1] - here.at[0], dz = transform[0] * g.pos[2] + transform[3] - here.at[2];
    if (dx * dx + dz * dz <= ANCHOR_GATE_M * ANCHOR_GATE_M) return true;
    here.far++;
    return false;
}

/** the route's ground at the first step of the request's share ladder (planCourse's own first step) */
export function routeGround(input: PlanInput, a: ScanAnalysis): RouteGround {
    const filter = filterFor(input, a, forbidOf(input), forbidShares(forbidOf(input))[0]!);
    return { anchor: anchorOf(input, a, allowedOf(filter)), filter };
}

/** the version letters of a request (request.ts courseLinkId: 'g2.<seed>.<letters>') */
function letters(r: CourseRequest): string {
    return courseLinkId(r).split('.')[2] ?? '';
}

/** the course of `input.request` on `input.walls`; never throws for a scan without room: answers ok false */
export function planCourse(input: PlanInput, hooks: PlanHooks = {}): PlanAnswer {
    const { walls, transform, request } = input;
    const now = hooks.deadline?.now;
    /** the longest lay so far, ms: a lay that would end past the deadline is not started (fit.ts fitCourse's rule, review
     *  T2-6 / CV-5: the page's watchdog ends a worker that runs on past FIT_BUDGET_MS and the pilot gets only a failure) */
    let longest = 0;
    /** the deadline of the present share step (lane w1-forbid: the steps of the share ladder stop FORBID_RESERVE of the
     *  time before the deadline, so the last step, 'no map', always runs: on 70b50d42's poor anchor the first share walked
     *  the whole opening ladder to the 120 s deadline and the pilot got a refusal); after the ladder, the request's own */
    let stepAt = hooks.deadline?.at ?? Infinity;
    const begun = hooks.deadline ? hooks.deadline.now() : 0;
    const late = (): boolean => !!hooks.deadline && hooks.deadline.now() + longest >= stepAt;
    hooks.onStep?.('analyse', 0);
    const a = analyzeScan(walls, transform);
    // lane w1-forbid: what keeps the gates off the poorly scanned part. An old link keeps the roughness filter; a request with the
    // map forbids by it, its share relaxed step by step (FORBID_LADDER) while no course at all is laid; without the map nothing
    const forbid = forbidOf(input);
    const shares = forbidShares(forbid);
    const filterAt = (share: number): ZoneFilter => filterFor(input, a, forbid, share);
    let filter = filterAt(shares[0]!);
    // lane w1-anchor: every start, the compact zone and its box grow from the pilot's place, never the core (an old link: the core)
    let anchor = anchorOf(input, a, allowedOf(filter));
    // lane fix-gen3: a Here ask of generation 4 keeps gate 1 by the pilot at every step below, or answers 'not-here'.
    // Lane fix-gen4 (the lead, 2026-12-04): the bound is measured from the place ASKED (request.anchor), never from the
    // anchor the mass map moved (the course may still grow from the moved anchor while gate 1 stays within the bound of
    // the pilot): on 2f1ddf5f at [84, 14, -72] the moved anchor laid gate 1 36.6-38.5 m from the pilot, 12 of 12 seeds
    const here = hereBoundOf(request, request.anchor ?? anchor, !!(input.keep && input.keep.gates.length > 0));
    // lane fix-gen3 S3: generation 4 may turn a closed lap whose last gate stands before START (startOnStraight), gate 1
    // still by the pilot (the bound asked without counting a refusal)
    const lapTurn = (request.generation ?? 0) >= 4 ? (t: TrackFile): boolean => hereHolds(t, transform, here ? { at: here.at, far: 0 } : undefined) : undefined;
    const craftR = input.craftRadiusM || SMALLEST_DRONE_RADIUS_M;
    const rules = planRules(request, craftR, a);
    // lane m90-gen: the pilot's distances between gates, if asked: the walk's legs and spacing are his (not shrunk with a
    // smaller opening), every course kept holds them (gapsHold), and none laid answers 'gaps', never a course without them
    const gaps = gapsValid(request.gaps) ? request.gaps : undefined;
    const slack = gapSlackM(transform);
    // lane w1-dialog, Add here: the kept course's places are taken, the walk lays at most the gates the server has room for,
    // and a walked course counts only once it joins the kept ring (extend.ts); `need`: the kept gates and the level's least more
    const keep = input.keep && input.keep.gates.length > 0 ? input.keep : null;
    const occupied = keep ? occupiedOf(keep, transform) : undefined;
    const room = keep ? addRoom(keep) : Infinity;
    if (keep && room <= 0) return { ok: false, reason: 'no-join', kind: a.kind, fitSize: null };
    const need = (keep?.gates.length ?? 0) + rules.level.gatesMin;
    /** the asks of one ladder: `req` itself, and when it is compact the same over the whole scan (a compact course that
     *  keeps under gatesMin in the core's zone is laid over the whole scan too: a bare room's core is a corner) before the
     *  opening steps down; the version letters stay the asked ones */
    type Ask = FallbackAsk & { rules: PlanRules };
    const asksOf = (req: CourseRequest, walk: CourseLevel): Ask[] => {
        const out: Ask[] = [{ req, walk, rules: planRules(req, craftR, a, walk) }];
        if (req.spread === 'compact' && !req.anyQuality) {
            const wide: CourseRequest = { ...req, spread: 'wide' };
            out.push({ req: wide, walk, rules: planRules(wide, craftR, a, walk) });
        }
        return out;
    };
    const version = `${GENERATOR_VERSION_PLAN}.${letters(request)}`;
    // set inside `lay` (a closure): the cast keeps TypeScript from narrowing it to null here
    let best = null as { track: TrackFile; opening: number; ask: FallbackAsk; tier: number; near: boolean } | null;
    const bestGates = (): number => best?.track.gates.length ?? 0;
    // Add here: is a new gate (one not of the kept course) within ADD_NEAR_M of the drone? Always true without a kept course
    const kept = keep ? new Set(keep.gates.map((g) => g.pos.join(','))) : null;
    const [ts, tx, , tz] = transform;
    // Add here walks up to ADD_WALK_VARIANTS per tier while its full course is far (past WALK_VARIANTS only then)
    const variants = keep ? ADD_WALK_VARIANTS : WALK_VARIANTS;
    // squared flat distance: the generator uses only + - * / (the same course on every machine; check-architecture.mjs)
    const nearOf = (track: TrackFile): boolean => !kept || track.gates.some((g) => {
        if (kept.has(g.pos.join(','))) return false;
        const dx = ts * g.pos[0] + tx - anchor[0], dz = ts * g.pos[2] + tz - anchor[2];
        return dx * dx + dz * dz <= ADD_NEAR_M * ADD_NEAR_M;
    });
    /** a full course (`need` gates) beats a short one; among full or among short ones a near one beats a far one, then more
     *  gates win (without a kept course every course is near: the old rule, more gates) */
    const beats = (gates: number, near: boolean): boolean => {
        if (!best) return true;
        const full = gates >= need, bestFull = bestGates() >= need;
        if (full !== bestFull) return full;
        if (near !== best.near) return near;
        return gates > bestGates();
    };
    let lastMs = 0;
    /** the 4 D gate's room at this size (fitSize of a no-room answer) */
    let ratio = 0;
    // the kind rule is the owner's own ask for a room (G5: the course inside), a city from above (G4: over the roofs) and
    // plants (G6: between the leaves): the ladder keeps it there (Winter Garden pro laid gates outside the glass), and only a
    // scan with no course at all under it is laid again without it (never a refusal: a plant tray flown at x1)
    const strictKind = a.kind === 'room' || a.kind === 'cityAbove' || a.kind === 'plants';
    // the quality rule is a zone rule too (G3: the course in the best scanned part): every opening of the ladder is tried
    // with it, and a short course in the good part is kept over a full one beside it (Forest Floor beginner: 5 gates at
    // 10 D with 0.4-0.6 of them on good tiles before; 2 gates on good tiles at the ladder's floor now)
    // A room and an object are the exception: their kind rule (a ceiling over the cell; within 3 core radii of the object)
    // already bounds the scanned part, while a bare room's floor or the table under a skull reads as poor detail, so there
    // the quality rule is dropped at the same opening (the room's beginner course shrank, the skull's pro course kept 1
    // gate over the skull instead of 3 round it)
    // Lane w1-forbid: without the roughness filter tier 1 is tier 0 and tier 3 is tier 2 (the mass map holds at every tier), so
    // those passes are not walked twice (walked, they would lay nothing new: the same walks, the same gates)
    const passes: readonly LadderPass[] = forbid !== 'rough'
        ? a.kind === 'room' || a.kind === 'object' || strictKind
            ? [{ tiers: [0], always: true }, { tiers: [2], always: false }]
            : [{ tiers: [0, 2], always: true }]
        : a.kind === 'room' || a.kind === 'object'
          ? [{ tiers: [0, 1], always: true }, { tiers: [2, LOOSEST_TIER], always: false }]
          : strictKind
            ? [{ tiers: [0], always: true }, { tiers: [1], always: false }, { tiers: [2], always: false }, { tiers: [LOOSEST_TIER], always: false }]
            : [{ tiers: [0, 2], always: true }, { tiers: [1, LOOSEST_TIER], always: false }];
    /** the opening ladder of one level: `asks` at each opening, the passes in turn, until `want` gates */
    const ladder = (asks: Ask[], want: number, tierOk: ((t: number) => boolean) | null = null): void => {
        const enough = (): boolean => bestGates() >= want && !!best?.near;
        const openings = asks[0]!.rules.openings;
        const elements = input.elements && asks[0]!.rules.level.elements.length > 1;
        for (const pass of passes) {
            if (enough() || late()) break;
            if (!pass.always && bestGates() > 0 && !tierOk) continue;
            for (let oi = 0; oi < openings.length && !late(); oi++) {
                const opening = openings[oi]!;
                const k = opening / RING_DIAMETER_M;
                // a shrunk opening shrinks the legs with it (a 1 m plant tray has no 15 D leg for a whoop)
                const shrink = opening / openings[0]!;
                const p = scaledParams(k, COURSE_DEFAULTS);
                const starts = startsOf(a, opening, anchor);
                for (const ask of asks) {
                    if (late() || enough()) break;
                    const R = ask.rules;
                    const box = zoneBox(a, ask.req, R, opening, anchor, allowedOf(filter));
                    if (!box) continue;
                    hooks.onStep?.('free', 0);
                    const zone2 = zoneAt(a, ask.req, R, opening, LOOSEST_TIER, anchor, filter);
                    const { walkR, boxR } = walkReach(gaps ? { ...R, legMinM: gaps.minM / shrink, legMaxM: gaps.maxM / shrink } : R, shrink);
                    const freeFrom = (spawn: Vec3): FreeSpace => freeAtMargin(walls, { spawn, bounds: clipBox(box, spawn, boxR, opening, walls.voxelResolution), unitM: a.unitM, kind: a.kind === 'room' ? 'indoor' : 'auto', goodAt: zone2, enclosureMin: 0 }, p.marginM);
                    let start = starts[0]!;
                    let free = freeFrom(start);
                    // a start in a pocket (under a housefly's body, between its legs) reaches a few cells: the air over the roof
                    // is tried too and the start whose free space holds more zone cells is kept
                    let room = zoneCount(free, k, zone2);
                    for (let si = 1; si < starts.length && room < ZONE_CANDS_PER_GATE * R.gates && !late(); si++) {
                        const f2 = freeFrom(starts[si]!), r2 = zoneCount(f2, k, zone2);
                        if (r2 > room) {
                            free = f2;
                            room = r2;
                            start = starts[si]!;
                        }
                    }
                    if (oi === openings.length - 1) ratio = Math.max(ratio, roomRatio(free, k, zoneAt(a, ask.req, R, opening, LOOSEST_TIER, anchor, filter)));
                    const params: CourseParams = { ...p, legMinM: R.legMinM * shrink, legMaxM: R.legMaxM * shrink, spacingM: R.legMinM * shrink, turnCosMin: R.level.turnCosMin, axisCosMin: R.level.axisCosMin, gatesMin: R.level.gatesMin, gatesMax: Math.max(R.gates, R.level.gatesMax), ...(gaps ? { legMinM: gaps.minM + slack, legMaxM: gaps.maxM - slack, spacingM: gaps.minM + slack, legMaxFixed: true } : {}) };
                    // a zone with enough cells can still be a broken sheet (Wroclaw's eye band over 7.2 m tiles at 0.4 m cells:
                    // every walk stopped at 1-2 gates): the pass's looser tier is walked at the same opening before it shrinks
                    const lay = (t: number, v: number): void => {
                        const place: CoursePlace = { at: zoneAt(a, ask.req, R, opening, t, anchor, filter), start, reachM: walkR, gates: Math.min(R.gates, room), maxGates: Math.min(R.level.gatesMax, room), climbMax: R.level.climbMax, version: v ? `${version}.w${v}` : version, kinds: R.level.elements, occupied };
                        hooks.onStep?.('lay', lastMs);
                        const t0 = now ? now() : 0;
                        const walked = generateCourse(free, walls, { seed: walkSeed(request.seed, v), scene: input.scene, transform, created: input.created, spawn: start, params, place, elements, craftRadiusM: input.craftRadiusM });
                        const track = keep && walked.gates.length > 0 ? joinCourses(keep, walked, walls, transform) : walked;
                        if (now) {
                            lastMs = now() - t0;
                            longest = Math.max(longest, lastMs);
                        }
                        // Add here: the pilot's distances are asked of the part laid now (the kept course is his already)
                        if (track && track.gates.length > 0 && legsWithinServer(track) && gapsHold(keep ? { ...walked, laps: 1 } : track, gaps) && hereHolds(track, transform, here)) {
                            const near = nearOf(track);
                            if (beats(track.gates.length, near)) best = { track, opening, ask, tier: t, near };
                        }
                    };
                    // a tier with too few cells is not walked unless it is the pass's last; each tier's derived seeds are walked
                    // before the tier loosens
                    const last = pass.tiers[pass.tiers.length - 1]!;
                    const sparse = (t: number): boolean => t !== last && zoneCount(free, k, zoneAt(a, ask.req, R, opening, t, anchor, filter)) < ZONE_CANDS_PER_GATE * R.gates;
                    for (const t of pass.tiers) {
                        if (late() || enough()) break;
                        if (sparse(t) || (tierOk && !tierOk(t))) continue;
                        // past WALK_VARIANTS only a full course that is far walks on (Add here)
                        for (let v = 0; v < variants && !late() && !(enough() && best!.near) && (v < WALK_VARIANTS || enough()); v++) lay(t, v);
                    }
                }
                if (enough()) break;
            }
        }
    };
    // lane n-route S4: generation 3 lays the route first (layByRoute); the walk below is its fallback, so a scan where no
    // loop fits still gets a course (never a refusal)
    if ((request.generation === 3 || request.generation === 4) && !keep) {
        // a compact ask with no loop in the anchor's zone is laid over the whole scan before the walk (as the walk's own asks
        // do: 9baef54b beginner walked although the whole scan held a route course); the version letters stay the asked ones
        const overScan = request.spread === 'compact' && !request.anyQuality;
        const ground: RouteGround = here ? { anchor, filter, here } : { anchor, filter };
        // the route's own slice of the deadline (the share ladder below sets stepAt again for the walk)
        stepAt = routeStepAt(begun, hooks.deadline?.at ?? Infinity, ROUTE_SHARE - OPEN_SHARE);
        // lane fix-m90-gen: with the pilot's distances layByRoute lays a compact and a wide ask alike (GAP_SIZES, the box of
        // the wide ask, no compact pre-lay), so the over-scan ask would repeat the same search to the same nothing (2 of
        // the 5 layByRoute runs of a 'gaps' answer on 2f1ddf5f x1, 10-20 m): it is not run then
        let laid = layByRoute(input, a, craftR, late, ground) ?? (overScan && !gaps && !late() ? routeOverScan(input, a, craftR, late, ground) : null);
        // lane n-route2 S4: no closed lap of the level fits (a room, an object, a small yard): the level's open course,
        // grown from the anchor, before the walk (whose turns of 112-157 deg a beginner must never get)
        stepAt = routeStepAt(begun, hooks.deadline?.at ?? Infinity);
        if (!laid && !late()) laid = layByRoute(input, a, craftR, late, ground, undefined, true);
        // lane n-route2 S4 run 2: then the open course at the map's looser steps (never its last, 'no map'), each with its
        // own anchor, as the walk steps down the shares: on the plant tray ab5efa0e the map's first step left the open
        // course no room by the good and poor anchors and the walk laid 157 deg turns there, while share 0.5 held 7 gates
        for (let si = 1; si < shares.length - 1 && !laid && !late(); si++) {
            const f = filterAt(shares[si]!);
            const g: RouteGround = { anchor: anchorOf(input, a, allowedOf(f)), filter: f };
            laid = layByRoute(input, a, craftR, late, here ? { ...g, here } : g, undefined, true);
        }
        if (laid) {
            const named: CourseRequest = forbid === 'rough' ? request : { ...request, forbid };
            const track = startOnStraight({ ...laid.track, id: courseLinkId(named), title: courseTitle(request.seed) }, walls, transform, request.level, craftR, lapTurn);
            const start = flownStart(track, transform) ?? { pos: anchor, yawDeg: 0 };
            if (!gapsHold(track, gaps)) return { ok: false, reason: 'gaps', kind: a.kind, fitSize: null, gaps: gaps! };
            return { ok: true, track, stats: placementStats(track, a, transform), start, shrunk: laid.opening < rules.openings[0]! - 1e-9, eased: false };
        }
        // lane m90-gen: with the pilot's distances no loop fits: said so now, never walked (the walk laid 1 gate in the page's
        // whole 120 s at d752c7bd x1, 10-20 m); the box offers the level's own distances
        if (gaps) return here && here.far > 0 ? { ok: false, reason: 'not-here', kind: a.kind, fitSize: null } : { ok: false, reason: 'gaps', kind: a.kind, fitSize: null, gaps };
    }
    const chain = fallbackAsks(request);
    // an ask already walked (a compact fallback's own whole-scan ask is the asked wide one) is not walked again
    const walked = new Set<string>();
    const keyOf = (x: FallbackAsk): string => `${x.req.spread}.${x.req.anyQuality}.${x.walk}`;
    const deadlineAt = hooks.deadline?.at ?? Infinity;
    for (let si = 0; si < shares.length && !best; si++) {
        // lane w1-forbid: the next share of the ladder; the anchor moves with it (a tile allowed now may be nearer)
        if (si > 0) {
            filter = filterAt(shares[si]!);
            anchor = anchorOf(input, a, allowedOf(filter));
            walked.clear();
        }
        // this step's slice: what is left but the reserve of the last step ('no map' alone may use it)
        stepAt = shareStepAt(si, shares.length, begun, deadlineAt);
        if (late()) {
            if (hooks.deadline!.now() >= deadlineAt) break;
            continue;
        }
        for (let i = 0; i < chain.length && !best && !late(); i++) {
            const asks = asksOf(chain[i]!.req, chain[i]!.walk).filter((x) => !walked.has(keyOf(x)));
            for (const x of asks) walked.add(keyOf(x));
            if (asks.length) ladder(asks, need);
        }
    }
    stepAt = deadlineAt;
    // a course under gatesMin is walked once more by the next harder walk (walkedBy) down the asked level's openings, in the
    // passes a course already laid skips too, but in no tier looser than the short course's own (G3: a short course in the
    // good part is kept over a full one beside it); it is kept only with more gates
    if (best && bestGates() < need && HARDER[best.ask.walk] !== best.ask.walk && !late()) {
        const own = best.tier;
        ladder(asksOf(best.ask.req, HARDER[best.ask.walk]), need, (t) => t === own || t === 0 || own === LOOSEST_TIER);
    }
    // lane fix-gen3: courses of the level fit, but none by the pilot: said so, never laid elsewhere (lane m90-gen: `far`
    // counts only courses that kept the pilot's distances, gapsHold is asked first, so the box keeps them over the scan)
    if (!best && here && here.far > 0) return { ok: false, reason: 'not-here', kind: a.kind, fitSize: null };
    // lane m90-gen: no course with the pilot's distances: said so with them (the page offers the level's own)
    if (!best && gaps) return { ok: false, reason: 'gaps', kind: a.kind, fitSize: null, gaps };
    if (!best && keep) return { ok: false, reason: 'no-join', kind: a.kind, fitSize: null };
    if (!best) return { ok: false, reason: 'no-room', kind: a.kind, fitSize: fitSizeFor(transform[0], ratio) };
    // Add here: the kept course's link with this part (the kept id when it is no 'g2.' link: such a course has no link)
    // lane w1-forbid: the link names the filter the course was laid by (a map asked for but not given: 'none')
    const laid: CourseRequest = forbid === 'rough' ? request : { ...request, forbid };
    // lane n-route: a new course starts on the level's straight before gate 1; a joined one keeps the kept course's start
    const track: TrackFile = keep
        ? { ...best.track, id: addedLinkId(keep.id, laid) ?? keep.id, title: keep.title }
        : startOnStraight({ ...best.track, id: courseLinkId(laid), title: courseTitle(request.seed) }, walls, transform, request.level, craftR, lapTurn);
    const start = flownStart(track, transform) ?? { pos: anchor, yawDeg: 0 };
    if (!keep && !gapsHold(track, gaps)) return { ok: false, reason: 'gaps', kind: a.kind, fitSize: null, gaps: gaps! };
    // eased: laid nearer the core than asked or by a sharper walk than the level's (fallbackAsks, the short course's walk)
    const b = best.ask;
    const eased = b.walk !== request.level || b.req.anyQuality !== request.anyQuality || (request.spread === 'wide' && b.req.spread === 'compact');
    return { ok: true, track, stats: placementStats(track, a, transform), start, shrunk: best.opening < rules.openings[0]! - 1e-9, eased };
}

/** a gate's opening and its reach above and below its centre, flown m */
function gateSize(g: TrackGate, s: number): { opening: number; half: number } {
    const sh = g.shape as { kind: string; diameter?: number; tube?: number; side?: number; bar?: number };
    if (sh.kind === 'ring') return { opening: (sh.diameter ?? 0) * s, half: ((sh.diameter ?? 0) / 2 + (sh.tube ?? 0) / 2) * s };
    if (sh.side !== undefined) return { opening: sh.side * s, half: (sh.side / 2 + (sh.bar ?? 0)) * s };
    return { opening: 0, half: 0 };
}

/** A gate outside the scanned territory: off the footprint, or higher over the roofs than two openings. placementStats
 *  counts these and layByRoute never places one (Winter Garden beginner at x0.142 stood gates over the roof: audit `inside`). */
export function offScan(scan: ScanAnalysis, pos: Vec3, openingM: number): boolean {
    const t = scanTile(scan, pos);
    return t < 0 || scan.footprint[t] !== 1 || (Number.isFinite(scan.roofTop[t]!) && pos[1] > scan.roofTop[t]! + 2 * openingM + 1e-6);
}

/** the measured placement of `track` against the analysis of its scan */
export function placementStats(track: TrackFile, scan: ScanAnalysis, transform: SceneTransform): PlanStats {
    const s = transform[0];
    const toFlown = (q: readonly number[]): Vec3 => [s * q[0]! + transform[1], s * q[1]! + transform[2], s * q[2]! + transform[3]];
    const gs = track.gates.map((g) => ({ pos: toFlown(g.pos), ...gateSize(g, s) }));
    const closed = track.laps > 1;
    let good = 0, outside = 0, under = 0, near = 0, underTop = 0;
    for (const g of gs) {
        const t = scanTile(scan, g.pos);
        if (t >= 0 && scan.quality[t]! >= GOOD_Q) good++;
        if (offScan(scan, g.pos, g.opening)) outside++;
        const gt = t >= 0 ? scan.groundTop[t]! : NaN;
        if (Number.isFinite(gt) && g.pos[1] - g.half < gt + lowEdgeM(scan, g.opening) - 1e-6) under++;
        if (Number.isFinite(gt) && g.pos[1] < gt + CITY_LOW_M * scan.unitM) near++;
        // under the leaves' top: the gate's top edge under the tile's highest roofs (the plants rule of zoneRule)
        if (t >= 0 && Number.isFinite(scan.roofTop[t]!) && g.pos[1] + g.half <= scan.roofTop[t]! + 1e-6) underTop++;
    }
    const n = gs.length;
    const first = gs[0], last = gs[n - 1];
    const d3 = (a: Vec3, b: Vec3): number => Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]));
    return {
        kind: scan.kind,
        gates: n,
        closed,
        startFinishM: closed || !first || !last ? 0 : d3(last.pos, first.pos),
        startToCoreM: first ? Math.sqrt(flat2(first.pos, scan.core)) : 0,
        finishToCoreM: closed ? (first ? Math.sqrt(flat2(first.pos, scan.core)) : 0) : last ? Math.sqrt(flat2(last.pos, scan.core)) : 0,
        underTopShare: n ? underTop / n : 0,
        goodShare: n ? good / n : 0,
        outside,
        underGround: under,
        nearGroundShare: n ? near / n : 0,
        // the smallest opening of the course (a square's side is 1.25 x the ring's diameter of its step)
        openingM: n ? Math.min(...gs.map((g) => g.opening)) : 0
    };
}

/**
 * Lane n-route S2 (t7 Decision 6): a generated course's start is the level's straight before gate 1, facing it (route.ts
 * startPose, the straight swept on the flown `walls` at the course's margin), written in the course frame. It is kept only
 * when the proof's own checks hold for it (inside the walls' grid, the start sphere free, the leg to gate 1 clear); else the
 * walk's start stays.
 *
 * Lane fix-gen3 S3, `turn` (generation 4 only): on a closed lap where another gate still stands before START in the camera's
 * cone at the start the page flies from (courseStartPose; most often the lap's last gate 0.2-0.4 m before gate 1 on its
 * own approach, or a shrunk lap curling round gate 1), the lap is turned: the gate before gate 1 becomes gate 1, then the
 * one before it, and so on round the lap (the cyclic order kept, the ids g1.. renumbered). The first turned lap whose
 * start is clean, passes the same checks and for which `turn` holds (the Here bound) is kept; else the lap as laid.
 */
export function startOnStraight(track: TrackFile, walls: VoxelCollision, transform: SceneTransform, level: CourseLevel, craftRadiusM: number, turn?: (t: TrackFile) => boolean): TrackFile {
    const marginM = marginOf(track);
    const sw = sweeperOf(walls);
    const limits = levelLimits(level, craftScaleOf(craftRadiusM), track.laps > 1);
    const startOf = (t: TrackFile): { track: TrackFile; clean: boolean } | null => {
        const gs = routeGates(t, transform);
        const pose = startPose(gs, limits, (p, q) => sw.free(p, q, marginM));
        if (!pose) return null;
        const [s, tx, ty, tz] = transform;
        const r3 = (x: number): number => Math.round(x * 1000) / 1000;
        const pos: Vec3 = [r3((pose.pos[0] - tx) / s), r3((pose.pos[1] - ty) / s), r3((pose.pos[2] - tz) / s)];
        const cand: TrackFile = { ...t, start: { pos, yawDeg: Math.round(pose.yawDeg * 10) / 10 } };
        const rep = checkTrack(cand, walls, transform, marginM, false);
        const leg = rep.legs.find((l) => l.from === 'start');
        if (!(rep.outside.length === 0 && rep.startClear && !!leg && leg.clear)) return null;
        const page = courseStartPose(cand, transform, level, craftRadiusM, walls);
        const frames = gs.map((x) => ({ pos: x.pos, radiusM: x.frameM ?? x.openingM / 2 }));
        return { track: cand, clean: !page || gatesInStartCone(frames, page, true).length === 0 };
    };
    const own = startOf(track);
    if (!own) return track;
    if (!turn || track.laps <= 1 || track.gates.length < 3 || own.clean) return own.track;
    const n = track.gates.length;
    for (let k = 1; k < n; k++) {
        const gates = [...track.gates.slice(n - k), ...track.gates.slice(0, n - k)].map((g, i) => ({ ...g, id: `g${i + 1}` }));
        const got = startOf({ ...track, gates });
        if (got && got.clean && turn(got.track)) return got.track;
    }
    return own.track;
}

// ------------------------------------------------------------------------------------------------------------------------
// Lane n-route S4 (t7 Decisions 3 and 4): path first. The level's lap is laid as a closed loop of legs (a straight out of
// a gate, an arc of the level's radius, a straight into the next gate), its turns whole steps of HEADING_STEP_DEG chosen by
// the level (loopTurns), the straights solved so the loop closes (loopLayout). route() of those gates is the route the
// pilot flies: a layout is used only when every leg of it is feasible (or, shrunk below the level's size, keeps the
// level's turns and climbs). The loop is then placed in the free space (a centre and one of 16 yaws) where the route has
// the level's free air, every gate stands in the zone, and most gates have the scan's structure within reach; gate 1 is
// the gate on good scan with the longest straight before it. Only + - x / sqrt and literal cosines: the same link lays
// the same course in every browser.
// ------------------------------------------------------------------------------------------------------------------------

/** cos of m x 11.25 degrees, m = 0..8 (literals: no trigonometry in the generator) */
const COS_STEP: readonly number[] = [1, 0.9807852804032304, 0.9238795325112867, 0.8314696123025452, 0.7071067811865476, 0.5555702330196022, 0.3826834323650898, 0.19509032201612825, 0];
/** a heading of a path-first loop is a whole number of these (32 to a full turn) */
export const HEADING_STEP_DEG = 11.25;
const FULL_TURN = 32;
const STEP_RAD = 0.19634954084936207;
const wrapH = (h: number): number => ((h % FULL_TURN) + FULL_TURN) % FULL_TURN;
function cosH(h: number): number {
    const m = wrapH(h);
    const q = m <= 16 ? m : FULL_TURN - m;
    return q <= 8 ? COS_STEP[q]! : -COS_STEP[16 - q]!;
}
const sinH = (h: number): number => cosH(h - 8);
/** the flight direction of heading h (heading 0 flies to -z, generate.ts yawForward) */
export function headingDir(h: number): Vec3 {
    return [sinH(h), 0, -cosH(h)];
}
/** a gate's quaternion for heading h: yaw h x 11.25 deg, the half angle by sqrt (generate.ts yawQuatStep's form) */
export function headingQuat(h: number): Quat {
    const m = wrapH(h);
    const c = cosH(m);
    const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
    const ch = Math.sqrt(Math.max(0, (1 + c) / 2)), sh = Math.sqrt(Math.max(0, (1 - c) / 2));
    return [r6(m <= 16 ? ch : -ch), 0, r6(-sh), 0];
}

/** a leg's arc is laid this much wider than the level's smallest radius: route()'s cubic join is a little tighter than
 *  the arc (MEASURED, route-plan.test.ts: every leg of every level feasible at full size) */
export const RADIUS_SLACK = 1.3;
/** loop shapes tried at each size (turns, gate count, stretch and climbs differ) */
export const ROUTE_VARIANTS = 4;
/** the lap shrinks by this at each step when the scan has no room for it (the level's turns and climbs stay) */
export const SCALE_STEP = 0.85;
/** compact scales tried: 1 down to 0.85^17 = 0.063 (a 5 inch beginner lap spans about 116 m: a 21 m room scan, 39e63ce9,
 *  holds it near 0.1; 0.85^10 = 0.197 left such scans to the old walk) */
export const SCALE_STEPS = 17;
/** 'whole scene' spans tried at most (0.85 steps: 0.8 x an 820 m scan down to a 20 m floor is 28) */
export const WIDE_STEPS_MAX = 32;
/** 'whole scene': the loop is at least this many times the compact one's size where the scan allows */
export const WIDE_SPAN = 1.6;
/** 'whole scene': the widest gate span tried is this share of the scan's extent */
export const WIDE_EXTENT_SHARE = 0.8;
/** lane gen-plants: the share of a plant tray's gates under the leaves' top at the owner's size (gen4-place-audit PLANTS_UNDER_TOP) */
export const PLANTS_UNDER_TOP = 0.8;
/** centres tried for a loop, nearest the core first */
export const PLACE_CENTRES = 48;
/** the free space of the first start is kept when it holds this many gate cells a centre; else the other starts are tried */
const ROOM_CELLS_PER_CENTRE = 20;
/** a gate has the scan's structure within reach when its free radius is under its need plus this many openings */
export const WALL_REACH_OPENINGS = 4;
/** level rays (evenly round) a gate looks for a wall within reach with */
export const WALL_RAYS = 16;

/**
 * The turns of a lap, in heading steps (left positive), summing to one full turn: beginner every turn within 35 deg (so a
 * closed lap needs at least 11 gates), medium corners up to 90 deg and a chicane, pro two hairpins with a slalom between.
 */
export function loopTurns(level: CourseLevel, seed: number, variant: number): number[] {
    const rng = createRng(walkSeed(seed ^ 0x5a17c3e1, variant + 1));
    const T = LEVEL_TABLE[level];
    const maxStep = Math.floor(T.maxTurnDeg / HEADING_STEP_DEG + 1e-9);
    const least = Math.ceil(FULL_TURN / maxStep);
    if (level === 'pro') {
        const n = Math.max(least, T.gatesMin + rng.int(0, Math.min(4, T.gatesMax - T.gatesMin)));
        const t = new Array<number>(n).fill(0);
        const h2 = n >> 1;
        t[0] = t[h2] = FULL_TURN / 2;
        // each straight between the hairpins is a slalom about its own line: +s, -2s, +2s, ..., +-s (the headings swing
        // s either side and the line keeps its direction, so the two lines stay apart)
        for (const [from, to] of [[1, h2], [h2 + 1, n]] as const) {
            const m = to - from;
            if (m < 2) continue;
            const s = rng.int(1, 3);
            let sum = 0;
            for (let j = 0; j < m; j++) {
                const v = j === 0 ? s : j === m - 1 ? -sum : j % 2 === 1 ? -2 * s : 2 * s;
                t[from + j] = v;
                sum += v;
            }
        }
        return t;
    }
    const n = Math.max(least, T.gatesMin + rng.int(0, T.gatesMax - T.gatesMin));
    const t = new Array<number>(n).fill(0);
    let left = FULL_TURN;
    for (let guard = 0; left > 0 && guard < 10000; guard++) {
        const i = rng.int(0, n - 1);
        const add = Math.min(left, maxStep - t[i]!, level === 'beginner' ? 1 : rng.int(2, 4));
        if (add <= 0) continue;
        t[i]! += add;
        left -= add;
    }
    // a chicane (medium) or a soft S (beginner, when a turn has room): one turn sharper, the next as much the other way
    const c = level === 'beginner' ? 1 : rng.int(2, 3);
    const i = rng.int(0, n - 1), j = (i + 1) % n;
    if (t[i]! + c <= maxStep && t[j]! - c >= -maxStep) {
        t[i]! += c;
        t[j]! -= c;
    }
    return t;
}

/**
 * Lane n-route2 S4: the turns of the level's OPEN course (LEVEL_TABLE[level].open; laps 1), in heading steps, turns[i] the
 * turn of leg i (gate i to gate i + 1; the last entry 0): beginner a soft S (each turn within 35 deg, the first half one
 * way, the rest the other), medium a slalom of corners and chicanes (22.5-90 deg, the side changing every leg), pro a Z
 * (a hairpin one way at leg 1, the other way at the last leg but one, a slalom between). Laid only where no closed lap of
 * the level fits (planCourse), so a beginner in a room never gets the walk's 112-157 deg turns.
 */
export function openTurns(level: CourseLevel, seed: number, variant: number): number[] {
    const rng = createRng(walkSeed(seed ^ 0x0be71c55, variant + 1));
    const T = LEVEL_TABLE[level];
    const maxStep = Math.floor(T.maxTurnDeg / HEADING_STEP_DEG + 1e-9);
    const n = T.open.gatesMin + rng.int(0, T.open.gatesMax - T.open.gatesMin);
    const legs = n - 1;
    const t = new Array<number>(n).fill(0);
    if (level === 'pro') {
        t[1] = FULL_TURN / 2;
        t[legs - 2] = -FULL_TURN / 2;
        const s = rng.int(1, 3);
        let sum = 0;
        for (let j = 2; j < legs - 2; j++) {
            const v = j === legs - 3 ? -sum : (j - 2) % 2 === 0 ? (j === 2 ? s : 2 * s) : -2 * s;
            t[j] = v;
            sum += v;
        }
        return t;
    }
    const side = rng.int(0, 1) === 0 ? 1 : -1;
    for (let i = 0; i < legs; i++) {
        const mag = level === 'beginner' ? rng.int(1, maxStep) : rng.int(2, maxStep);
        t[i] = level === 'beginner' ? (i < legs >> 1 ? side * mag : -side * mag) : (i % 2 === 0 ? side * mag : -side * mag);
    }
    return t;
}

/** Lane n-route2 S4: an open course at full size (scale 1), flown m, as loopLayout lays a lap but with no leg back: each leg
 *  a straight, the arc of its turn at RADIUS_SLACK x the level's radius, the same straight into the next gate; the straights
 *  share out `lengthM` (never under 1.15 x the level's straight; a hairpin's are that least one). Centred on its box. */
export function openLayout(turns: readonly number[], limits: RouteLimits, lengthM: number): LoopLayout | null {
    const n = turns.length;
    if (n < 2) return null;
    const R0 = limits.minRadiusM * RADIUS_SLACK;
    const heads: number[] = [0];
    for (let i = 0; i + 1 < n; i++) heads.push(heads[i]! + turns[i]!);
    const arcs: [number, number][] = [];
    let arcLen = 0;
    for (let i = 0; i + 1 < n; i++) {
        const th = turns[i]!;
        if (th === 0) {
            arcs.push([0, 0]);
            continue;
        }
        const sg = th > 0 ? 1 : -1, h0 = heads[i]!, h1 = h0 + th;
        const R = Math.abs(th) >= HAIRPIN_STEPS ? R0 * HAIRPIN_WIDE : R0;
        arcs.push([R * sg * (cosH(h0) - cosH(h1)), R * sg * (sinH(h0) - sinH(h1))]);
        arcLen += R * Math.abs(th) * STEP_RAD;
    }
    const amin = A0_TRIES[0] * Math.max(limits.straightM, 0.25 * R0);
    const a0 = Math.max(amin, (lengthM - arcLen) / (2 * (n - 1)));
    const a = turns.map((th) => (Math.abs(th) >= HAIRPIN_STEPS ? amin : a0));
    const pts: [number, number][] = [[0, 0]];
    for (let i = 0; i + 1 < n; i++) {
        const d0 = headingDir(heads[i]!), d1 = headingDir(heads[i + 1]!), p = pts[i]!;
        pts.push([p[0] + a[i]! * (d0[0] + d1[0]) + arcs[i]![0], p[1] + a[i]! * (d0[2] + d1[2]) + arcs[i]![1]]);
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of pts) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
    }
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    return { heads, xz: pts.map(([x, z]) => [x - mx, z - mz] as const), before: a.map((_, i) => a[Math.max(0, i - 1)]!) };
}

/** the gate-to-gate height changes of a lap, flown m: within 0.45 x the level's climb each, summing to nothing */
export function loopClimbs(n: number, limits: RouteLimits, seed: number, variant: number): number[] {
    const rng = createRng(walkSeed(seed ^ 0x2c1b3c6d, variant + 1));
    const c = 0.45 * limits.maxClimbM;
    const d = Array.from({ length: n }, () => (2 * rng.next() - 1) * c);
    const mean = d.reduce((x, y) => x + y, 0) / n;
    const y: number[] = [];
    let at = 0;
    for (let i = 0; i < n; i++) {
        y.push(at);
        at += d[i]! - mean;
    }
    return y;
}

/** A closed loop at full size (scale 1), flown m: gate i at xz[i] (centred on the loop's box) flying heading heads[i]; the
 *  straight into gate i is before[i] long. */
export interface LoopLayout {
    readonly heads: readonly number[];
    readonly xz: readonly (readonly [number, number])[];
    readonly before: readonly number[];
}

/**
 * Solve the straights of a lap whose turns and arcs are given so that it closes: each leg is a straight a_i, the arc of
 * its turn at RADIUS_SLACK x the level's radius, the same straight a_i into the next gate; the a_i nearest to the asked
 * straight (the lap's length shared out, never under the level's straight; `stretch` lengthens legs along x) that close
 * the loop (two linear conditions: a 2 x 2 system). Null when that needs a straight under the level's or over 6 times
 * the asked one.
 */
export function loopLayout(turns: readonly number[], limits: RouteLimits, lapM: number, stretch: number): LoopLayout | null {
    for (const more of A0_TRIES) {
        const out = loopLayoutAt(turns, limits, lapM, stretch, more);
        if (out) return out;
    }
    return null;
}
/** the asked straight is tried this many times the least one (a loop's closure moves each straight a little either way) */
const A0_TRIES = [1.15, 1.4, 1.8] as const;
/** a hairpin (a turn of at least HAIRPIN_STEPS) is laid this many times wider than the other arcs: the two straights it
 *  joins stay apart (MEASURED, route-plan.test.ts: pro layouts without crossings) */
export const HAIRPIN_WIDE = 2.5;
const HAIRPIN_STEPS = 12;
/** the odd variants lengthen the legs along x by up to this share (a long loop fits a street) */
export const LOOP_STRETCH = 0.75;
/** the climbs of a shape: as drawn, halved, none */
const CLIMB_TRIES = [1, 0.5, 0] as const;

function loopLayoutAt(turns: readonly number[], limits: RouteLimits, lapM: number, stretch: number, more: number): LoopLayout | null {
    const n = turns.length;
    if (n < 3) return null;
    const R0 = limits.minRadiusM * RADIUS_SLACK;
    const heads: number[] = [0];
    for (let i = 0; i + 1 < n; i++) heads.push(heads[i]! + turns[i]!);
    const arcs: [number, number][] = [];
    let arcLen = 0;
    for (let i = 0; i < n; i++) {
        const th = turns[i]!;
        if (th === 0) {
            arcs.push([0, 0]);
            continue;
        }
        const sg = th > 0 ? 1 : -1, h0 = heads[i]!, h1 = h0 + th;
        const R = Math.abs(th) >= HAIRPIN_STEPS ? R0 * HAIRPIN_WIDE : R0;
        arcs.push([R * sg * (cosH(h0) - cosH(h1)), R * sg * (sinH(h0) - sinH(h1))]);
        arcLen += R * Math.abs(th) * STEP_RAD;
    }
    const amin = Math.max(limits.straightM, 0.25 * R0);
    const a0 = Math.max(more * amin, (lapM - arcLen) / (2 * n));
    const u: [number, number][] = [], want: number[] = [];
    let m00 = 0, m01 = 0, m11 = 0, cx = 0, cz = 0;
    for (let i = 0; i < n; i++) {
        const d0 = headingDir(heads[i]!), d1 = headingDir(heads[(i + 1) % n]! + (i + 1 === n ? FULL_TURN : 0));
        const ux = d0[0] + d1[0], uz = d0[2] + d1[2];
        u.push([ux, uz]);
        // a hairpin's two straights are short (its arc does the turning); stretch lengthens legs along x
        const w = Math.abs(turns[i]!) >= HAIRPIN_STEPS ? more * amin : a0 * (1 + stretch * Math.abs(ux) * 0.5);
        want.push(w);
        m00 += ux * ux;
        m01 += ux * uz;
        m11 += uz * uz;
        cx += arcs[i]![0] + w * ux;
        cz += arcs[i]![1] + w * uz;
    }
    const det = m00 * m11 - m01 * m01;
    if (!(Math.abs(det) > 1e-9)) return null;
    const lx = -(m11 * cx - m01 * cz) / det, lz = -(m00 * cz - m01 * cx) / det;
    const a = want.map((w, i) => w + u[i]![0] * lx + u[i]![1] * lz);
    if (a.some((x) => x < amin - 1e-9 || x > 6 * a0)) return null;
    const pts: [number, number][] = [[0, 0]];
    for (let i = 0; i + 1 < n; i++) {
        const d0 = headingDir(heads[i]!), d1 = headingDir(heads[i + 1]!), p = pts[i]!;
        pts.push([p[0] + a[i]! * (d0[0] + d1[0]) + arcs[i]![0], p[1] + a[i]! * (d0[2] + d1[2]) + arcs[i]![1]]);
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of pts) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
    }
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    return { heads, xz: pts.map(([x, z]) => [x - mx, z - mz] as const), before: a.map((_, i) => a[(i + n - 1) % n]!) };
}

/** does the polyline cross itself in plan (segments further apart than two)? */
function crossesItself(pts: readonly Vec3[]): boolean {
    const n = pts.length;
    const side = (a: Vec3, b: Vec3, c: Vec3): number => (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
    for (let i = 0; i + 1 < n; i++)
        for (let j = i + 3; j + 1 < n; j++) {
            if (i === 0 && j + 2 >= n) continue;
            const a = pts[i]!, b = pts[i + 1]!, c = pts[j]!, d = pts[j + 1]!;
            if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
        }
    return false;
}

/** One size of one loop shape: its gates and its route at scale `scale`, centred on the origin, flown m. */
export interface RouteLayout {
    readonly scale: number;
    readonly variant: number;
    readonly heads: readonly number[];
    readonly gates: readonly RouteGate[];
    /** the route's points */
    readonly pts: readonly Vec3[];
    readonly before: readonly number[];
    /** the largest distance of a route point from the origin in plan */
    readonly reachM: number;
    readonly lapM: number;
    /** lane n-route2 S4: the level's open course (openTurns; laps 1), not a lap */
    readonly open: boolean;
}

/** the layout of `variant` at `scale`, or null when its route breaks the level's limits at that scale (shrunkLimits: every
 *  leg feasible) or crosses itself; `open`: the level's open course (openTurns, openLayout), its route not closed */
export function routeLayout(level: CourseLevel, seed: number, variant: number, limits0: RouteLimits, craftScale: number, scale: number, open = false): RouteLayout | null {
    const T = LEVEL_TABLE[level];
    const limits: RouteLimits = limits0.closed === !open ? limits0 : { ...limits0, closed: !open };
    const turns = open ? openTurns(level, seed, variant) : loopTurns(level, seed, variant);
    const loop = open
        ? openLayout(turns, limits, ((T.open.lengthMinM + T.open.lengthMaxM) / 2) * craftScale)
        : loopLayout(turns, limits, ((T.lapMinM + T.lapMaxM) / 2) * craftScale, variant % 2 === 1 ? LOOP_STRETCH : 0);
    if (!loop) return null;
    const y = loopClimbs(turns.length, limits, seed, variant);
    // a climb on a short leg bends the route up and down tighter than the level's radius: the climbs are halved, then
    // dropped, before the shape is given up
    // a lap shrunk for a small scan is the same lap smaller: its straights, arcs and climbs shrink with it, its turns stay
    // (with the level's full straights a shrunk lap's joins got tight: Lublin medium x0.377 turned at 0.37 m)
    const lim = shrunkLimits(limits, scale);
    const h = Math.min(1, scale);
    let gates: RouteGate[] = [];
    let r: Route | null = null;
    for (const lift of CLIMB_TRIES) {
        gates = loop.xz.map(([x, z], i) => ({ pos: [x * scale, y[i]! * lift * h, z * scale], normal: headingDir(loop.heads[i]!), openingM: 0 }));
        const rr = route(gates, lim);
        if (rr.legs.every((l) => l.feasible)) {
            r = rr;
            break;
        }
    }
    if (!r) return null;
    const pts = r.points.map((p) => p.pos);
    const coarse = pts.filter((_, i) => i % 4 === 0);
    if (crossesItself(open ? [...coarse, pts[pts.length - 1]!] : [...coarse, pts[0]!])) return null;
    let reach = 0;
    for (const p of pts) reach = Math.max(reach, Math.sqrt(p[0] * p[0] + p[2] * p[2]));
    return { scale, variant, heads: loop.heads, gates, pts, before: loop.before.map((b) => b * scale), reachM: reach, lapM: r.lengthM, open };
}

/** a size tried by layByRoute: a scale of every unit loop (compact, 1 and down), or a gate span every loop is stretched
 *  to ('whole scene', flown m) */
export type RouteSize = { readonly kind: 'scale'; readonly s: number } | { readonly kind: 'span'; readonly m: number } | { readonly kind: 'gap'; readonly t: number };

/** lane m90-gen: the sizes of a request with the pilot's distances: each loop's scale range that keeps them (gapScales),
 *  from its greatest scale (t 0) to its least (t 1) */
export const GAP_SIZES: readonly RouteSize[] = [0, 0.25, 0.5, 0.75, 1].map((t): RouteSize => ({ kind: 'gap', t }));

/** the sizes tried, largest first: 'whole scene' first spans from WIDE_EXTENT_SHARE x the scan's extent down to `floorM`
 *  (WIDE_SPAN x the span of the compact course of the same link), then the compact scales from the level's lap down (the
 *  scan has no room for a wider one: never a refusal) */
export function routeSizes(wide: boolean, extentM: number, floorM: number): RouteSize[] {
    const out: RouteSize[] = [];
    if (wide && floorM > 0) {
        const top = Math.max(floorM, WIDE_EXTENT_SHARE * extentM);
        // every step down to the floor (a cap of 10 jumped from 152 m straight to the 33 m floor on Lublin)
        for (let m = top; m > floorM + 1e-9 && out.length < WIDE_STEPS_MAX; m *= SCALE_STEP) out.push({ kind: 'span', m });
        out.push({ kind: 'span', m: floorM });
    }
    for (let j = 0, s = 1; j <= SCALE_STEPS; j++, s *= SCALE_STEP) out.push({ kind: 'scale', s });
    return out;
}

/** The order layByRoute tries openings and sizes in: every opening (largest first) with the sizes down to TINY_SCALE (the
 *  courses every larger scan gets), then the laps under TINY_SCALE (a scan too small: the level's turns and climbs kept,
 *  never a refusal) with the smallest opening first, so a 6 m lap does not carry 3.6 m gates (Winter Garden beginner). */
export function routePasses(openings: readonly number[], sizes: readonly RouteSize[]): { opening: number; ladder: RouteSize[] }[] {
    const tiny = (z: RouteSize): boolean => z.kind === 'scale' && z.s < TINY_SCALE - 1e-9;
    const firstSizes = sizes.filter((z) => !tiny(z)), tinySizes = sizes.filter(tiny);
    return [
        ...openings.map((opening) => ({ opening, ladder: firstSizes })),
        ...(tinySizes.length ? [...openings].reverse().map((opening) => ({ opening, ladder: tinySizes })) : []),
    ];
}

/** The zone tiers layByRoute tries, strictest first. `anchored` (the mass map or no filter): tier 1 is tier 0 and tier 3
 *  is tier 2 there (zoneAt), so only [0, 2]. Lane gen5-lublin: a cityAbove scan never drops its kind rule in the route
 *  (tier >= 2 lays the lap on the street by the pilot: Lublin, nearGroundShare 1 since 97133eac); with no route lap over
 *  the roofs the open course and the walk run, and the walk's strict-kind fallback stays the one place the rule drops. */
export function routeTiers(kind: ScanKind, anchored: boolean): number[] {
    if (kind === 'cityAbove') return anchored ? [0] : [0, 1];
    if (anchored) return [0, 2];
    return kind === 'room' || kind === 'object' || kind === 'plants' ? [0, 1, 2, LOOSEST_TIER] : [0, 2, 1, LOOSEST_TIER];
}

/** Lane gen5-lublin: the laps under TINY_SCALE are for a scan too small for the level's lap (route-tiny.test.ts, Winter
 *  Garden); a city scan flown above the roofs is never one. On Lublin the anchored near pass took a tier-0 tiny lap (scale
 *  0.063, legs 0.35-0.7 m under 0.77 m gates, gate 1 0.3 m from the pilot) before any far lap: with none the walk lays
 *  the course it laid on ship-car7 (legs 2.4-10 m, gates over the roofs). */
export function routeTakesTiny(kind: ScanKind): boolean {
    return kind !== 'cityAbove';
}

/** the largest plan distance of two gates, flown m (the extent 'compact' and 'whole scene' are compared by) */
export function gateSpanM(gates: readonly { readonly pos: readonly number[] }[]): number {
    let best = 0;
    for (const a of gates)
        for (const b of gates) {
            const dx = a.pos[0]! - b.pos[0]!, dz = a.pos[2]! - b.pos[2]!;
            best = Math.max(best, Math.sqrt(dx * dx + dz * dz));
        }
    return best;
}

/** a placed loop: layout, centre, yaw (in 22.5 deg steps), its score (good scan share + structure share) */
interface Placed {
    readonly L: RouteLayout;
    readonly c: Vec3;
    readonly r: number;
    readonly score: number;
    /** a gate of it can start on good scan (START_READY_SCORE) */
    readonly ready: boolean;
    /** its share of gates with a wall within reach at their height */
    readonly nearShare: number;
}

/**
 * The path-first course of `input.request` (generation 3) on the walls, or null when no loop fits anywhere at any opening
 * (planCourse then walks the old way). Per opening of the level's ladder and per zone tier (strictest first), the sizes
 * largest first: the first size with a placement wins, the placement with the best score; checkTrack proves its gates.
 * 'Whole scene' lays the compact course of the same link first: its gate span x WIDE_SPAN is the smallest wide span.
 */
/** Structure within reach: one of WALL_RAYS level rays from `q` (the walls' own frame) meets the scan within `reachM`.
 *  Level rays only: the ground under a gate in an open field is no structure. The audit judges courses by the same test. */
export function wallWithinReach(walls: VoxelCollision, q: Vec3, reachM: number): boolean {
    for (let h = 0; h < FULL_TURN; h += FULL_TURN / WALL_RAYS) {
        const d = headingDir(h);
        if (walls.queryRay(q[0], q[1], q[2], d[0], 0, d[2], reachM) !== null) return true;
    }
    return false;
}

/** `known`: the compact course of the same link when the caller has laid it already (null: none placed); a 'whole scene'
 *  ask then does not lay it again (routeOverScan after a failed compact ask spent the page's time twice on 7a475d38) */
export function layByRoute(input: PlanInput, a: ScanAnalysis, craftR: number, late: () => boolean, ground: RouteGround = routeGround(input, a), known?: { track: TrackFile; opening: number; spanM: number } | null, open = false): { track: TrackFile; opening: number; spanM: number } | null {
    const { walls, transform, request } = input;
    const { anchor, filter } = ground;
    const level = request.level;
    const craftScale = craftScaleOf(craftR);
    // lane n-route2 S4: `open` lays the level's open course (openTurns; laps 1) by the compact sizes, grown from gate 1 only
    const limits = levelLimits(level, craftScale, !open);
    const wide = !open && (request.spread === 'wide' || request.anyQuality);
    const wideReq: CourseRequest = { ...request, spread: 'wide' };
    const R = planRules(wideReq, craftR, a);
    const units = Array.from({ length: ROUTE_VARIANTS }, (_, v) => routeLayout(level, request.seed, v, limits, craftScale, 1, open));
    const spans = units.map((u) => (u ? gateSpanM(u.gates) : 0));
    const unitLegs = units.map((u) => {
        let m = 0;
        for (let i = 0; u && i < u.gates.length - (open ? 1 : 0); i++) {
            const p = u.gates[i]!.pos, q = u.gates[(i + 1) % u.gates.length]!.pos;
            m = Math.max(m, Math.sqrt((p[0] - q[0]) * (p[0] - q[0]) + (p[2] - q[2]) * (p[2] - q[2])));
        }
        return m;
    });
    // lane m90-gen: with the pilot's distances every loop is laid only at the scales that keep them (GAP_SIZES), and a
    // 'whole scene' ask lays no compact course first (its span floor is a size of the level's own distances)
    const gaps = gapsValid(request.gaps) ? request.gaps : undefined;
    const gapRange = units.map((u) => (u && gaps ? gapScales(u.gates, open, gaps, gapSlackM(transform)) : null));
    let floorM = 0;
    let compact: { track: TrackFile; opening: number; spanM: number } | null = null;
    if (wide && !gaps) {
        compact = known !== undefined ? known : layByRoute({ ...input, request: { ...request, spread: 'compact', anyQuality: false } }, a, craftR, late, ground);
        const least = Math.min(...spans.filter((x) => x > 0));
        floorM = WIDE_SPAN * (compact ? compact.spanM : Number.isFinite(least) ? least : 0);
    }
    const notSmaller = (x: { track: TrackFile; opening: number; spanM: number } | null): { track: TrackFile; opening: number; spanM: number } | null => notSmallerThan(compact, x);
    const sizes = gaps ? GAP_SIZES : routeSizes(wide, a.extentM, floorM).filter((z) => routeTakesTiny(a.kind) || !(z.kind === 'scale' && z.s < TINY_SCALE - 1e-9));
    /** the scale of variant v at a size, or null when it would stretch a leg over the server's MAX_LEG_M; a span under the
     *  unit loop's shrinks it (shrunkLimits: a small scan's wide course is still WIDE_SPAN x its compact one) */
    const scaleOf = (v: number, z: RouteSize): number | null => {
        if (z.kind === 'scale') return z.s;
        if (z.kind === 'gap') {
            const g = gapRange[v];
            const s = g ? g.hi + (g.lo - g.hi) * z.t : 0;
            return s > 0 && s * unitLegs[v]! <= 0.95 * MAX_LEG_M ? s : null;
        }
        if (!(spans[v]! > 0)) return null;
        const s = z.m / spans[v]!;
        return s * unitLegs[v]! > 0.95 * MAX_LEG_M ? null : s;
    };
    const cache = new Map<string, RouteLayout | null>();
    const layoutAt = (v: number, z: RouteSize): RouteLayout | null => {
        const s = scaleOf(v, z);
        if (s === null) return null;
        if (s === 1) return units[v]!;
        const key = `${v}:${s}`;
        if (!cache.has(key)) cache.set(key, routeLayout(level, request.seed, v, limits, craftScale, s, open));
        return cache.get(key)!;
    };
    let unitReach = 0;
    // the free space must hold the largest size any variant is laid at (the first size may stretch a leg over the server's)
    for (let v = 0; v < ROUTE_VARIANTS; v++) {
        if (!units[v]) continue;
        let s = 1;
        for (const z of sizes) s = Math.max(s, scaleOf(v, z) ?? 0);
        unitReach = Math.max(unitReach, units[v]!.reachM * s);
    }
    // lane n-route2: a request laid by the splat mass map or by none grows from its anchor and is scored by its distance
    // to it alone (anchoredScore); only an old link (the roughness filter) keeps the old score. Without the roughness
    // filter tier 1 is tier 0 and tier 3 is tier 2 (zoneAt), so those are not tried twice
    const anchored = filter.by !== 'rough';
    const tiers = routeTiers(a.kind, anchored);
    // lane gen-plants: at the owner's size (Scene size != 1) a plant tray's lap keeps PLANTS_UNDER_TOP of its gates under
    // the leaves' top. Tier 2 drops the kind rule, so on about 1 seed in 8 of ab5efa0e x15 (the page's coarse mass map) the
    // largest size laid its first gates flat over the leaves (0.727, live after car 13). Such a lap is kept as the spare:
    // the next candidate, size, opening and the far laps are tried, and the spare is the answer only where none holds (so
    // never a refusal where a course came). At x1 the leaves stand lower than the smallest gate: no rule there (the audit's).
    const plantsAbove = a.kind === 'plants' && Math.abs(transform[0] - 1) > 1e-6;
    let spare: SizedCourse | null = null;
    /** the clearance a size is laid with (shrunkLimits: it shrinks only under TINY_SCALE) */
    const needAt = (z: RouteSize): number => Math.max(z.kind === 'scale' ? shrunkLimits(limits, z.s).clearanceM : limits.clearanceM, 0);
    /** an anchored ask's far laps, one entry an opening (each keeps its opening's free space), tried after every near pass */
    const farther: (() => SizedCourse | null)[] = [];
    for (const { opening, ladder } of routePasses(R.openings, sizes)) {
        if (late()) return notSmaller(spare);
        const k = opening / RING_DIAMETER_M;
        const p = scaledParams(k, COURSE_DEFAULTS);
        // the free space and the centres are found with the pass's least clearance; each size places with its own
        const need = needAt(ladder[ladder.length - 1]!);
        const gateNeed = Math.max(RING_MIN_FREE_M * k, need);
        const box = zoneBox(a, wideReq, R, opening, anchor, allowedOf(filter));
        if (!box) continue;
        // no gate stands outside the box: a loop spanning more than its plan diagonal is not tried (saves the tries of
        // every size too large for a small scan)
        const boxSpan = Math.sqrt((box.max[0] - box.min[0]) * (box.max[0] - box.min[0]) + (box.max[2] - box.min[2]) * (box.max[2] - box.min[2]));
        // the box stands round the start and a loop's centre may be one loop reach from it
        const reach = 2 * unitReach + need + 2 * opening;
        const zone2 = zoneAt(a, wideReq, R, opening, LOOSEST_TIER, anchor, filter);
        const freeFrom = (start: Vec3): FreeSpace => freeAtMargin(walls, { spawn: start, bounds: clipBox(box, start, reach, opening, walls.voxelResolution), unitM: a.unitM, kind: a.kind === 'room' ? 'indoor' : 'auto', goodAt: zone2, enclosureMin: 0 }, p.marginM);
        // a start in a pocket (a street scan's first start reached no cell with a gate's room on 1994c65c) floods little:
        // the other starts are tried as the walk does, and the free space with the most gate cells in the zone is kept
        const gateCells = (f: FreeSpace): number => {
            let n = 0;
            for (let i = 0; i < f.room.length; i++) if (f.room[i]! >= 0 && clearanceM(f, i) >= gateNeed && zone2(cellCentre(f, i))) n++;
            return n;
        };
        const starts = startsOf(a, opening, anchor);
        let free = freeFrom(starts[0]!);
        let cellsN = gateCells(free);
        for (let si = 1; si < starts.length && cellsN < PLACE_CENTRES * ROOM_CELLS_PER_CENTRE && !late(); si++) {
            const f2 = freeFrom(starts[si]!), n2 = gateCells(f2);
            if (n2 > cellsN) {
                free = f2;
                cellsN = n2;
            }
        }
        const clearAt = (q: Vec3, min: number): number => {
            const i = cellOf(free, q);
            return i < 0 || free.solid[i] !== 0 ? -1 : clearanceM(free, i) >= min ? i : -1;
        };
        // structure within reach is a wall at the gate's own height (WALL_RAYS level rays): the ground under a gate in
        // an open field is no structure (the free radius counts the ground, so it cannot tell); one answer per cell
        const reachM = gateNeed + WALL_REACH_OPENINGS * opening;
        const nearCells = new Map<number, boolean>();
        const wallNear = (i: number): boolean => {
            let hit = nearCells.get(i);
            if (hit === undefined) {
                hit = wallWithinReach(walls, cellCentre(free, i), reachM);
                nearCells.set(i, hit);
            }
            return hit;
        };
        // the zone of each tier and its centres, nearest the anchor first (computed once per opening)
        const zones = tiers.map((tier) => {
            const zone = zoneAt(a, wideReq, R, opening, tier, anchor, filter);
            const cells: { c: Vec3; d: number }[] = [];
            for (let i = 0; i < free.room.length; i++) {
                if (free.room[i]! < 0 || clearanceM(free, i) < gateNeed) continue;
                const c = cellCentre(free, i);
                if (zone(c)) cells.push({ c, d: flat2(c, anchor) });
            }
            cells.sort((x, y) => x.d - y.d);
            const stride = Math.max(1, Math.ceil(cells.length / PLACE_CENTRES));
            // lane n-route2: the gate cells a lap is grown from (one of its gates stands on one), the nearest the anchor in
            // space, within ANCHOR_GATE_M of it over the ground
            const near = anchored ? nearestCells(cells.filter((x) => x.d <= ANCHOR_GATE_M * ANCHOR_GATE_M).map((x) => x.c), anchor) : [];
            return { zone, centres: cells.filter((_, i) => i % stride === 0).map((x) => x.c), near };
        });
        /** the placements of layout L whose gate j stands on cell q, at every yaw */
        const grownFrom = (L: RouteLayout, q: Vec3): { c: Vec3; r: number }[] => {
            const out: { c: Vec3; r: number }[] = [];
            // an open course's gate 1 is its first gate: only that one stands on the cell by the anchor
            for (const g of L.open ? L.gates.slice(0, 1) : L.gates)
                for (let r = 0; r < 16; r++) {
                    const o = placeAt(g.pos, [0, 0, 0], r);
                    out.push({ c: [q[0] - o[0], q[1] - o[1], q[2] - o[2]], r });
                }
            return out;
        };
        // the size is the level (a lap shrunk to a fifth is no longer the course he asked for): every tier at one size is
        // tried before the lap shrinks; at one size the strictest tier that holds the loop wins. `from` (lane n-route2):
        // 'near' places only laps grown from the cells by the anchor, 'all' the centres over the whole zone
        const atSize = (s: RouteSize, from: 'near' | 'all' = 'all'): SizedCourse | null => {
            const needS = needAt(s), gateNeedS = Math.max(RING_MIN_FREE_M * k, needS);
            for (const { zone, centres, near } of zones) {
                if (late()) return null;
                if (!(from === 'near' ? near : centres).length) continue;
                const found: Placed[] = [];
                for (let v = 0; v < ROUTE_VARIANTS; v++) {
                    const L = layoutAt(v, s);
                    if (!L || gateSpanM(L.gates) > boxSpan) continue;
                    const tries = from === 'near' ? near.flatMap((q) => grownFrom(L, q)) : centres.flatMap((c) => Array.from({ length: 16 }, (_, r) => ({ c, r })));
                    for (const { c, r } of tries) {
                        const sc = placeScore(L, c, r, zone, clearAt, needS, gateNeedS, wallNear, startBackM(limits), a, free, opening, anchored ? anchor : null);
                        if (sc !== null) found.push({ L, c, r, ...sc });
                    }
                }
                found.sort((x, y) => y.score - x.score);
                for (const f of found.slice(0, anchored ? ANCHORED_TRIES : 3)) {
                    const track = placedTrack(f, input, a, p, k, free, limits, gateNeedS, anchored ? anchor : null);
                    // lane fix-gen3: a Here ask's lap with gate 1 away from the pilot is no answer (the far step laid one 41.5 m off)
                    if (!legsWithinServer(track) || !gapsHold(track, gaps) || !hereHolds(track, transform, ground.here)) continue;
                    const st = placementStats(track, a, transform);
                    // lane gen-plants: a plants lap over the leaves is only the spare (checked once, the first that holds)
                    const leafy = !plantsAbove || st.underTopShare >= PLANTS_UNDER_TOP;
                    // integration car 17 (gen-plants x m90-gen): with the pilot's distances no spare is kept: a lap over
                    // the leaves is no answer, so the course keeps his distances and the leaves together, or the not-fit
                    // box names his distances (seeds 1-12 of ab5efa0e x15 beginner 3-8 m: 9 laps at 0.42-0.73 before)
                    if (!leafy && (spare || gaps)) continue;
                    const rep = checkTrack(track, walls, transform, p.marginM, false);
                    if (rep.outside.length === 0 && rep.gates.every((g) => g.clear) && st.outside === 0 && routeHolds(track, walls, transform, level, craftScale)) {
                        const c = { track, opening, spanM: gateSpanM(f.L.gates), ready: f.ready, nearShare: f.nearShare };
                        if (leafy) return c;
                        spare = c;
                    }
                }
            }
            return null;
        };
        // courses stand where the scan has structure: the largest size that fits wins only when most of its gates have a
        // wall within reach; else the next STRUCTURE_SIZE_STEPS smaller sizes of the same kind are tried (a lap 0.85 x the
        // level's among the houses beats the full lap beside them in the open) and the first with that share wins, or the
        // best share (a start on good scan first, the larger size on a tie)
        // lane n-route2: a course grown from the anchor takes the largest size that holds a lap with a gate by the anchor;
        // only when no size does, the largest that places anywhere in the zone (its gate nearest the anchor is gate 1).
        // No structure and no roughness pull: the voxels' roughness ranked the worst part of eb5f51dc best (w1-diag)
        if (anchored) {
            for (const z of ladder) {
                if (late()) return notSmaller(spare);
                const c = atSize(z, 'near');
                if (c) return notSmaller(c);
            }
            // lane n-route2 S3: a lap by the anchor at a smaller opening beats a far lap at this one (gen-quality --set quick
            // at S3: Tunis medium and pro laid gate 1 20-36 m from the pilot, eb5f51dc beginner wide 66 m); the far laps of
            // every opening are tried, largest opening first, only when no opening holds a lap by the anchor
            farther.push(() => {
                for (const z of ladder) {
                    if (late()) return null;
                    const c = atSize(z, 'all');
                    if (c) return c;
                }
                return null;
            });
            continue;
        }
        for (let i = 0; i < ladder.length; i++) {
            const first = atSize(ladder[i]!);
            if (!first) continue;
            if (first.nearShare >= NEAR_SHARE) return notSmaller(first);
            let best = first;
            for (let j = i + 1; j < ladder.length && j <= i + STRUCTURE_SIZE_STEPS && ladder[j]!.kind === ladder[i]!.kind; j++) {
                const c = atSize(ladder[j]!);
                if (!c || (best.ready && !c.ready)) continue;
                if (c.nearShare >= NEAR_SHARE && (c.ready || !best.ready)) return notSmaller(c);
                if ((c.ready && !best.ready) || c.nearShare > best.nearShare) best = c;
            }
            return notSmaller(best);
        }
    }
    for (const far of farther) {
        if (late()) break;
        const c = far();
        if (c) return notSmaller(c);
    }
    return notSmaller(spare);
}

/** A placed path-first course holds its level when its route, pushed off the scan to the clearance (route() with the
 *  walls, as the page and the audit draw it), keeps every leg feasible by the limits it was laid by (courseRouteLimits).
 *  The free-space test of placement is per cell; a wall beside a join bent one leg of ba7aa29d beginner to R0.3 m. */
export function routeHolds(track: TrackFile, walls: VoxelCollision, transform: SceneTransform, level: CourseLevel, craftScale: number): boolean {
    const limits = courseRouteLimits(track, level, craftScale, track.laps > 1);
    return route(routeGates(track, transform), limits, { col: walls, transform }).legs.every((l) => l.feasible);
}

/** 'Whole scene' is never smaller than compact: when no wider loop places (the compact scales in the wide box laid a smaller
 *  one: 1994c65c pro 0.65, 9baef54b beginner 0.58 of the compact span), the compact course of the same link is the answer.
 *  `compact` is null for a compact ask (then `wide` is returned as it is). */
export function notSmallerThan<C extends { spanM: number }, W extends { spanM: number }>(compact: C | null, wide: W | null): C | W | null {
    return compact && (!wide || wide.spanM < compact.spanM) ? compact : wide;
}

/** The compact ask of `input` laid over the whole scan (layByRoute of the same link as 'whole scene'), its version letters
 *  the asked ones; null when no loop fits there either. */
export function routeOverScan(input: PlanInput, a: ScanAnalysis, craftR: number, late: () => boolean, ground: RouteGround = routeGround(input, a)): { track: TrackFile; opening: number; spanM: number } | null {
    const asked = input.request;
    const wide: CourseRequest = { ...asked, spread: 'wide' };
    // called after the compact ask placed nothing: that compact course is not laid again inside the wide ask
    const laid = layByRoute({ ...input, request: wide }, a, craftR, late, ground, null);
    if (!laid || !laid.track.generator) return laid;
    const version = laid.track.generator.version.replace(`.${letters(wide)}.`, `.${letters(asked)}.`);
    return { ...laid, track: { ...laid.track, generator: { ...laid.track.generator, version } } };
}

/** a course of one size of layByRoute: whether its gate 1 starts on good scan, its share of gates with a wall in reach */
interface SizedCourse {
    readonly track: TrackFile;
    readonly opening: number;
    readonly spanM: number;
    readonly ready: boolean;
    readonly nearShare: number;
}

/** the share of gates with a wall within reach at their own height a course should have ('most gates') */
export const NEAR_SHARE = 0.5;
/** how many sizes smaller than the largest that fits layByRoute tries for more structure (0.85 and 0.72 x the lap) */
export const STRUCTURE_SIZE_STEPS = 2;

/** a point of a layout placed at centre c, yaw r x 22.5 deg */
function placeAt(q: Vec3, c: Vec3, r: number): Vec3 {
    const ca = cosH(2 * r), sa = sinH(2 * r);
    return [c[0] + q[0] * ca - q[2] * sa, c[1] + q[1], c[2] + q[2] * ca + q[0] * sa];
}

/** the start gate never in haze: a placement with a gate whose centre and start (backM before it) stand on good scan
 *  outranks every placement without one */
const START_READY_SCORE = 10;

/** the start of a course: the level's straight (at least START_MIN_M) before gate 1 */
const startBackM = (limits: RouteLimits): number => Math.max(limits.straightM, START_MIN_M);

/** a point on a tile of good scan */
function goodScanAt(a: ScanAnalysis, q: Vec3): boolean {
    const t = scanTile(a, q);
    return t >= 0 && a.quality[t]! >= GOOD_Q;
}

/** a gate of placement (c, r) whose centre and the start backM before it stand on good scan */
function startReady(L: RouteLayout, i: number, c: Vec3, r: number, backM: number, a: ScanAnalysis): boolean {
    const q = placeAt(L.gates[i]!.pos, c, r);
    const d = headingDir(L.heads[i]! + 2 * r);
    return goodScanAt(a, q) && goodScanAt(a, [q[0] - d[0] * backM, q[1], q[2] - d[2] * backM]);
}

/** the score of a placement (START_READY_SCORE when a gate can start on good scan, + share of gates on good scan + share
 *  with a wall within reach at their height), or null when a gate leaves the zone or lacks its free radius or a route
 *  point lacks the level's free air */
function placeScore(L: RouteLayout, c: Vec3, r: number, zone: (p: Vec3) => boolean, clearAt: (q: Vec3, min: number) => number, need: number, gateNeed: number, wallNear: (i: number) => boolean, backM: number, a: ScanAnalysis, free: FreeSpace, openingM: number, anchor: Vec3 | null = null): { score: number; ready: boolean; nearShare: number } | null {
    let good = 0, near = 0, ready = 0, nearest = Infinity;
    for (let k = 0; k < L.gates.length; k++) {
        const q = placeAt(L.gates[k]!.pos, c, r);
        const i = clearAt(q, gateNeed);
        if (i < 0 || free.room[i]! < 0 || !zone(q) || offScan(a, q, openingM)) return null;
        // lane n-route2: grown from the anchor, the only score is how near it its nearest gate stands
        if (anchor) {
            nearest = Math.min(nearest, flat2(q, anchor));
            continue;
        }
        if (goodScanAt(a, q)) {
            good++;
            if (!ready && startReady(L, k, c, r, backM, a)) ready = START_READY_SCORE;
        }
        if (wallNear(i)) near++;
    }
    for (const pt of L.pts) if (clearAt(placeAt(pt, c, r), need) < 0) return null;
    if (anchor) return { score: -Math.sqrt(nearest), ready: true, nearShare: 1 };
    return { score: ready + (good + near) / L.gates.length, ready: ready > 0, nearShare: near / L.gates.length };
}

/** lane n-route2: a lap grown from the anchor has one gate within this many flown m of it over the ground (the owner: a course
 *  where I am; the measure of gen-quality and of w1-anchor: gate 1 within 10 m of the anchor) */
export const ANCHOR_GATE_M = 10;
/** the gate cells by the anchor a lap is grown from (ESTIMATE: each tries every gate of every variant at 16 yaws) */
export const ANCHOR_CELLS = 4;
/** the best placements grown from the anchor checkTrack proves at one size (they tie often: one gate on the same cell) */
const ANCHORED_TRIES = 6;

/** the ANCHOR_CELLS of `cells` nearest `anchor` in space (over the ground and in height) */
function nearestCells(cells: readonly Vec3[], anchor: Vec3): Vec3[] {
    const d3 = (q: Vec3): number => flat2(q, anchor) + (q[1] - anchor[1]) * (q[1] - anchor[1]);
    return [...cells].sort((x, y) => d3(x) - d3(y)).slice(0, ANCHOR_CELLS);
}

/** the course of a placement, gate 1 the gate on good scan (its straight's start too) with the longest straight before it;
 *  lane n-route2: grown from `anchor` (not null), gate 1 the gate nearest it, the longer straight before it on a tie */
function placedTrack(f: Placed, input: PlanInput, a: ScanAnalysis, p: CourseParams, k: number, free: FreeSpace, limits: RouteLimits, gateNeed: number, anchor: Vec3 | null = null): TrackFile {
    const { transform, request } = input;
    const L = f.L, n = L.gates.length;
    const world = L.gates.map((g) => placeAt(g.pos, f.c, f.r));
    const heads = L.heads.map((h) => h + 2 * f.r);
    let first = 0, bestKey = -Infinity;
    // an open course is flown from its first gate (lane n-route2 S4)
    for (let i = 0; i < (L.open ? 0 : n); i++) {
        const key = anchor ? -Math.round(Math.sqrt(flat2(world[i]!, anchor)) * 1000) + L.before[i]! / 1e6 : (startReady(L, i, f.c, f.r, startBackM(limits), a) ? 1e6 : 0) + L.before[i]!;
        if (key > bestKey + 1e-9) {
            bestKey = key;
            first = i;
        }
    }
    const [s, tx, ty, tz] = transform;
    const r3 = (x: number): number => Math.round(x * 1000) / 1000;
    const toScan = (q: Vec3): Vec3 => [r3((q[0] - tx) / s), r3((q[1] - ty) / s), r3((q[2] - tz) / s)];
    const gates: TrackGate[] = [];
    for (let j = 0; j < n; j++) {
        const i = (first + j) % n, q = world[i]!;
        const ci = cellOf(free, q);
        const freeM = ci >= 0 ? clearanceM(free, ci) : gateNeed;
        const shape: TrackGate['shape'] = freeM >= SQUARE_MIN_FREE_M * k ? { kind: 'square', side: r3((SQUARE_SIDE_M * k) / s), bar: r3((SQUARE_BAR_M * k) / s) } : { kind: 'ring', diameter: r3((RING_DIAMETER_M * k) / s), tube: r3((RING_TUBE_M * k) / s) };
        gates.push({ id: `g${j + 1}`, shape, pos: toScan(q), quat: headingQuat(heads[i]!), direction: 'forward' });
    }
    const d0 = headingDir(heads[first]!), back = startBackM(limits);
    const g0 = world[first]!;
    return {
        format: 'shramko-sonic-track/1',
        id: courseLinkId(request),
        version: 1,
        parent: null,
        title: courseTitle(request.seed),
        scene: { kind: 'scan', id: input.scene.id, version: input.scene.version },
        transform: [transform[0], transform[1], transform[2], transform[3]],
        gates,
        laps: L.open ? 1 : COURSE_DEFAULTS.laps,
        start: { pos: toScan([g0[0] - d0[0] * back, g0[1], g0[2] - d0[2] * back]), yawDeg: wrapH(heads[first]!) * HEADING_STEP_DEG },
        author: { kind: 'generator', name: GENERATOR_NAME },
        // '.o<variant>': the level's open course (a lap: '.v<variant>')
        generator: { name: GENERATOR_NAME, version: `${GENERATOR_VERSION_ROUTE}.${letters(request)}.${L.open ? 'o' : 'v'}${L.variant}`, seed: request.seed, params: { marginM: p.marginM, scale: r3(L.scale) } },
        created: input.created
    };
}
