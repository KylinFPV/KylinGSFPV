// Adding a gate by a click on the place (lane editor3, stage E3, docs/wip/editor3.md "The design", Add gate). The owner's
// words of message 51: "changed or added the next and flew again with the controller". A click on the scene puts a gate at
// the wall hit of that ray, pulled back towards the camera, or a few metres ahead when the ray hits nothing; it faces the
// camera (the pilot flies through it the way he looks) and goes after the selected gate in the order. Pure.
//
// The change itself is lane course3's EditAction { kind: 'add', pos, quat } (packages/tracks editor.ts): after the selected
// gate, a copy of its kind and opening, selected afterwards, one undo step, refused on a full course (max-gates).
import { PIECE_BAR_M, PIECE_OPENING_M } from '@gsfpv/tracks';
import type { EditAction, EditorState, PieceKind } from '@gsfpv/tracks';
import { ON_LEG_END_M, ON_LEG_MIN_M, ON_LEG_NEAR_M, ON_LEG_SHARE, courseFacing, legOnRay, placeInCourse, rayToSegment, yawFacing } from './course-line';
import { openingOf, type Flown, type Q4, type V3 } from './drag';

/** the new gate stands this far in front of the wall the click hit, flown m (an estimate: room for the drone before the wall) */
export const ADD_BACK_M = 1.5;
/** a click on open sky puts the gate this far ahead, flown m (an estimate) */
export const ADD_AHEAD_M = 6;
/** never nearer to the camera than this, flown m (an estimate: the gate must be seen whole) */
export const ADD_MIN_M = 1;
/** how far a click looks for a wall, flown m (an estimate) */
export const ADD_RAY_M = 200;
/** int4: a first wall the click's ray meets nearer to the eye than this means the eye stands in the scan, flown m */
export const ADD_EYE_CLEAR_M = ADD_MIN_M;
/** int4: how far past a hit in the scan around the eye the ray starts again, flown m (about two 10 cm wall voxels) */
export const ADD_EYE_STEP_M = 0.25;
/** int4: the free air the ray must cross before a hit counts as the place pointed at, once the eye stood in the scan, flown m */
export const ADD_EYE_FREE_M = 1;

/**
 * int4 (edit-mouse c.add, Wroclaw, three runs of five): the overview's eye has no wall test (frame.ts frameBox), so it can
 * stand in a tree's voxels; every click then hit within 0.11 m of the eye and the new gate stood at the eye, lifted out of
 * the view. Measured on the release's walls along the two failing rays: scan on 5 and 6 of the eye's 6 axes within 0.75 m,
 * the canopy along the ray to 0.4 m and to 1.3 m, then 18.5 m and 3.3 m of free air before the next hit.
 * When the first hit is nearer than ADD_EYE_CLEAR_M the ray goes on through the scan around the eye, in ADD_EYE_STEP_M steps,
 * until it has crossed ADD_EYE_FREE_M of free air: that hit is the place. `cast(from)` is the distance to a wall from `from` m
 * along the ray (null: none). A first hit at ADD_EYE_CLEAR_M or further is returned as it is.
 */
export function hitPastEye(cast: (from: number) => number | null): number | null {
    const first = cast(0);
    if (first === null || first >= ADD_EYE_CLEAR_M) return first;
    let from = first + ADD_EYE_STEP_M;
    for (let n = 0; n < 80; n++) {
        const h = cast(from);
        if (h === null) return null;
        if (h >= ADD_EYE_FREE_M) return from + h;
        from += h + ADD_EYE_STEP_M;
    }
    return null;
}

/**
 * review ED-4, G2: the new gate's frame stands this far above the floor the click hit beyond the walls check's margin, flown m
 * (an estimate: about three 10 cm wall voxels). G2.11 (g2/full3, Wroclaw "gate 1 is in a wall"): the lower edge of the
 * OPENING stood 0.5 m up, so the frame (ring tube, square half bar) came nearer the floor than the check's margin (0.5 m).
 */
export const ADD_FLOOR_M = 0.3;

/**
 * Where a click's ray (eye, unit dir) puts the new gate: `hit` is the distance to the wall along it, null for none. `lift`
 * (flown m, addLift): review ED-4, a click that goes down lands on the floor (the natural click), so the gate stands over that
 * spot with its lower edge above the floor, pulled back along the floor (not along the ray, which only lifted it
 * 1.5 * sin(angle) m and left it in the ground) so it does not stand in a wall either.
 */
export function addPoint(eye: V3, dir: V3, hit: number | null, lift = 0): V3 {
    const got = hit !== null && Number.isFinite(hit) && hit > 0;
    if (got && dir[1] < 0 && lift > 0) {
        const h = Math.hypot(dir[0], dir[2]);
        const back = h > 1e-6 ? Math.min(ADD_BACK_M, Math.max(0, hit * h - ADD_MIN_M)) / h : 0;
        return [eye[0] + dir[0] * hit - dir[0] * back, eye[1] + dir[1] * hit + lift, eye[2] + dir[2] * hit - dir[2] * back];
    }
    const d = got ? Math.max(ADD_MIN_M, hit - ADD_BACK_M) : ADD_AHEAD_M;
    return [eye[0] + dir[0] * d, eye[1] + dir[1] * d, eye[2] + dir[2] * d];
}

/** G2: how far a gate's frame reaches past its opening's edge, scan m (packages/tracks check.ts outlineOf: ring tube, square half bar) */
export function frameReach(shape: EditorState['course']['gates'][number]['shape']): number {
    if (shape.kind === 'ring') return shape.tube;
    if (shape.kind === 'square' || shape.kind === 'cube-frame') return shape.bar / 2;
    return 0;
}

/**
 * review ED-4, G2: how far above a floor hit the new gate's centre goes: half its flown opening (a copy of the selected
 * gate's), its frame, the walls check's `margin` (flown m) and ADD_FLOOR_M, so the check finds the gate clear of the floor.
 */
export function addLift(state: EditorState, tr: Flown, margin = 0): number {
    const like = state.course.gates[state.selected] ?? state.course.gates[0];
    return like ? (openingOf(like.shape) / 2 + frameReach(like.shape)) * tr[0] + Math.max(0, margin) + ADD_FLOOR_M : 0;
}

/**
 * The turn (w, x, y, z) of an upright gate a pilot coming from `eye` flies through at `at`: the gate's -Z (the way through,
 * as the editor's insert reads it) along the floor direction from the eye to the gate. Straight above or below: unturned.
 */
export function facingFrom(eye: V3, at: V3): Q4 {
    const dx = at[0] - eye[0];
    const dz = at[2] - eye[2];
    if (Math.hypot(dx, dz) < 1e-6) return [1, 0, 0, 0];
    // R_y(a) * (0, 0, -1) = (-sin a, 0, -cos a)
    const a = Math.atan2(-dx, -dz);
    return [Math.cos(a / 2), 0, Math.sin(a / 2), 0];
}

/** G2: a gate further than this along the floor from the selected one faces the way from it, flown m (an estimate) */
export const ADD_COURSE_MIN_M = 1;

/**
 * G2, the owner's path: the added gate goes after the selected one, so it faces along the course, the way from the selected
 * gate `prev` to it (upright, turned about the vertical only); with no selected gate or one right above it, the way from the eye.
 */
export function addFacing(eye: V3, at: V3, prev: V3 | null): Q4 {
    if (prev && Math.hypot(at[0] - prev[0], at[2] - prev[2]) >= ADD_COURSE_MIN_M) return facingFrom(prev, at);
    return facingFrom(eye, at);
}

/** The Add gate change for flown point `at` turned by `quat`: the course frame of TrackGate.pos and .quat (flown = s * scan + offset).
 *  `after` (lane edit4c C1): the index of the gate it follows, -1 first; left out, after the selected gate (editor3). */
export function addAction(at: V3, quat: Q4, tr: Flown, after?: number): Extract<EditAction, { kind: 'add' }> {
    const s = tr[0];
    const a: Extract<EditAction, { kind: 'add' }> = { kind: 'add', pos: [(at[0] - tr[1]) / s, (at[1] - tr[2]) / s, (at[2] - tr[3]) / s], quat: [quat[0], quat[1], quat[2], quat[3]] };
    return after === undefined ? a : { ...a, after };
}

/** Lane edit4c C2: how far above a floor hit a piece's first gate's centre goes (as addLift, with the piece's own square), flown m */
export function pieceLift(margin = 0): number {
    return PIECE_OPENING_M / 2 + PIECE_BAR_M + Math.max(0, margin) + ADD_FLOOR_M;
}

/** Lane edit4c C2: the change that puts piece `piece` with its first gate at flown `at` turned by `quat`, after gate `after` */
export function pieceAction(piece: PieceKind, at: V3, quat: Q4, tr: Flown, after: number): Extract<EditAction, { kind: 'piece' }> {
    const a = addAction(at, quat, tr, after);
    return { kind: 'piece', piece, pos: a.pos, quat: a.quat, after };
}

/** A click with Add armed: the eye `o`, the unit ray `d` and the wall hit along it (null: none), flown frame. */
export interface AddClick {
    readonly o: V3;
    readonly d: V3;
    readonly hit: number | null;
}

/** Lane n-level2 S4: the start a first gate brings with it (flown; the scene's yaw convention, degrees). */
export interface FirstStart {
    readonly pos: V3;
    readonly yawDeg: number;
}

/** Where the click puts the new gate (flown pose) and the gate it follows in the order (-1: first). `start`: an empty
 *  course's first gate moves the course's start onto the straight before it (n-level2 S4). */
export interface Placement {
    readonly pos: V3;
    readonly quat: Q4;
    readonly after: number;
    readonly start?: FirstStart;
}

/** One point of a route course's route in the flown frame (@gsfpv/tracks route(): RoutePoint; `leg` i flies gate i to i + 1). */
export interface RouteAt {
    readonly pos: V3;
    readonly tangent: V3;
    readonly leg: number;
    readonly s: number;
}

/** Lane n-level2 S4: what placeFor may know besides the click (all optional: without it, the edit4c placement). */
export interface PlaceSight {
    /** the route of a route course (the curve the light path draws and the check accepts it by), flown; null: straight legs */
    readonly route?: readonly RouteAt[] | null;
    /** how far under the route the ribbon is drawn, flown m (light-path-geom.ts lowered: LOWER_SHARE of the opening) */
    readonly lowerM?: number;
    /** a gate so placed stands with no problem of the editor's check and no warning (the page: wallsCheck and placeWarnings) */
    readonly holds?: (p: Placement) => boolean;
}

/** a gate put on a route keeps this far along the route from both gates of the leg, flown m (as ON_LEG_END_M) */
export const ROUTE_END_M = ON_LEG_END_M;
/** the places along the route tried, nearest to the click first, this far apart, flown m (an estimate: four route steps) */
export const ROUTE_TRY_STEP_M = 1;
/** at most this many places are tried on each side of the click (each try is a check of two legs) */
export const ROUTE_TRIES = 12;
/** an empty course's first gate: tried along the click's ray from this far (or the wall hit less ADD_BACK_M) ... */
export const FIRST_FAR_M = 12;
/** ... down to this near to the eye, flown m (estimates: the gate seen whole in front of the eye) */
export const FIRST_NEAR_M = 2;
/** ... in steps of this, flown m */
export const FIRST_STEP_M = 0.5;
/** the start of an empty course's first gate stands this far before it, flown m (check.ts APPROACH_M: the run in is swept) */
export const FIRST_RUN_M = 3;

/** The scene's heading of a floor direction (check.ts / route.ts yawOfDir: atan2(x, -z)), degrees. */
function yawDegOf(dx: number, dz: number): number {
    return (Math.atan2(dx, -dz) * 180) / Math.PI;
}

/** The route's segment a click's ray passes (the route itself or the ribbon drawn `lowerM` under it), as legOnRay judges a leg. */
export function routeOnRay(route: readonly RouteAt[], o: V3, d: V3, maxS: number, lowerM = 0): { k: number; t: number } | null {
    let best: { k: number; s: number; t: number; score: number } | null = null;
    const low = (p: V3): V3 => [p[0], p[1] - lowerM, p[2]];
    for (let k = 0; k + 1 < route.length; k++) {
        const a = route[k]!.pos;
        const b = route[k + 1]!.pos;
        for (const c of lowerM > 0 ? [rayToSegment(o, d, maxS, a, b), rayToSegment(o, d, maxS, low(a), low(b))] : [rayToSegment(o, d, maxS, a, b)]) {
            const allow = Math.max(ON_LEG_MIN_M, c.s * ON_LEG_SHARE);
            if (c.s < ON_LEG_NEAR_M || c.dist > allow) continue;
            const score = c.dist / allow;
            if (!best || score < best.score - 0.1 || (score <= best.score + 0.1 && c.s < best.s)) best = { k, s: c.s, t: c.t, score };
        }
    }
    return best ? { k: best.k, t: best.t } : null;
}

/** The point of the route at length `s` (clamped to the route): place and tangent, linear between two route points. */
export function routePointAt(route: readonly RouteAt[], s: number): { pos: V3; tangent: V3 } {
    let k = 0;
    while (k + 2 < route.length && route[k + 1]!.s < s) k++;
    const a = route[k]!;
    const b = route[Math.min(k + 1, route.length - 1)]!;
    const span = b.s - a.s;
    const f = span > 1e-9 ? Math.max(0, Math.min(1, (s - a.s) / span)) : 0;
    const mix = (u: V3, v: V3): V3 => [u[0] + (v[0] - u[0]) * f, u[1] + (v[1] - u[1]) * f, u[2] + (v[2] - u[2]) * f];
    return { pos: mix(a.pos, b.pos), tangent: mix(a.tangent, b.tangent) };
}

/**
 * Lane n-level2 S4 (the owner's defect b of 2026-11-20: a gate added on a leg was red): a click on a route course's leg puts
 * the gate ON the route between its two gates (not on the straight chord, which cuts the corners the route flies round),
 * upright and turned along the route's tangent there, after the leg's first gate. Of the places along the leg (ROUTE_END_M
 * from its gates), the one nearest to the click that `holds` accepts; none accepted (or no `holds`): the clicked one.
 */
export function placeOnRoute(route: readonly RouteAt[], hitK: { k: number; t: number }, holds?: (p: Placement) => boolean): Placement {
    return pickPlacement(routeCandidates(route, hitK), holds);
}

/** S5: placeOnRoute's places in the order they are tried (the clicked one first); the page tests them off its thread. */
export function routeCandidates(route: readonly RouteAt[], hitK: { k: number; t: number }): Placement[] {
    const a = route[hitK.k]!;
    const b = route[hitK.k + 1] ?? a;
    const leg = a.leg;
    const sClick = a.s + (b.s - a.s) * hitK.t;
    let s0 = Infinity;
    let s1 = -Infinity;
    for (let i = 0; i < route.length; i++) {
        if (route[i]!.leg !== leg) continue;
        s0 = Math.min(s0, route[i]!.s);
        // the leg ends where the next one starts (the last point of the route closes it)
        s1 = Math.max(s1, (route[i + 1] ?? route[i]!).s);
    }
    const lo = s1 - s0 > 2 * ROUTE_END_M ? s0 + ROUTE_END_M : (s0 + s1) / 2;
    const hi = s1 - s0 > 2 * ROUTE_END_M ? s1 - ROUTE_END_M : (s0 + s1) / 2;
    const at = (s: number): Placement => {
        const p = routePointAt(route, s);
        return { pos: p.pos, quat: yawFacing(p.tangent[0], p.tangent[2]), after: leg };
    };
    const out: Placement[] = [];
    const tried = new Set<number>();
    for (let n = 0; n <= ROUTE_TRIES; n++) {
        for (const sign of n === 0 ? [0] : [-1, 1]) {
            const s = Math.max(lo, Math.min(hi, sClick + sign * n * ROUTE_TRY_STEP_M));
            const key = Math.round(s * 1000);
            if (tried.has(key)) continue;
            tried.add(key);
            out.push(at(s));
        }
    }
    return out;
}

/** S5: the first of `cands` that `holds` accepts; none (or no `holds`): the first, the clicked place. */
export function pickPlacement(cands: readonly Placement[], holds?: (p: Placement) => boolean): Placement {
    if (holds) for (const p of cands) if (holds(p)) return p;
    return cands[0]!;
}

/**
 * Lane n-level2 S4 (the owner's defect c of 2026-11-20: the first click in an empty course gave nothing or a red gate): gate 1
 * stands in free air in front of the eye on the click's ray, upright, facing away from the eye (along the ray's floor
 * direction), and the course's start moves FIRST_RUN_M before it on that line. Tried from the wall hit (less ADD_BACK_M, at
 * most FIRST_FAR_M) toward the eye down to FIRST_NEAR_M; the first place `holds` accepts. None (or no `holds`): addPoint's.
 */
export function placeFirst(click: AddClick, lift: number, holds?: (p: Placement) => boolean): Placement {
    return pickPlacement(firstCandidates(click, lift), holds);
}

/** S5: placeFirst's places in the order they are tried (addPoint's first, then along the ray toward the eye). */
export function firstCandidates(click: AddClick, lift: number): Placement[] {
    const { o, d, hit } = click;
    let hx = d[0];
    let hz = d[2];
    const hl = Math.hypot(hx, hz);
    if (hl < 1e-6) {
        hx = 0;
        hz = -1;
    } else {
        hx /= hl;
        hz /= hl;
    }
    const quat = yawFacing(hx, hz);
    const yawDeg = yawDegOf(hx, hz);
    const with_ = (pos: V3): Placement => ({ pos, quat, after: -1, start: { pos: [pos[0] - hx * FIRST_RUN_M, pos[1], pos[2] - hz * FIRST_RUN_M], yawDeg } });
    const out: Placement[] = [with_(addPoint(o, d, hit, lift))];
    const got = hit !== null && Number.isFinite(hit) && hit > 0;
    const far = Math.min(FIRST_FAR_M, got ? hit - ADD_BACK_M : ADD_AHEAD_M);
    for (let m = far; m >= FIRST_NEAR_M - 1e-9; m -= FIRST_STEP_M) out.push(with_([o[0] + d[0] * m, o[1] + d[1] * m, o[2] + d[2] * m]));
    return out;
}

/**
 * Lane edit4c C1 (E11, brief 545-546): the gate a click adds takes the place and the angle of the course's line. The point
 * is addPoint's (the wall hit, lifted over a floor); it goes after the gate whose leg passes nearest to it (course-line.ts
 * placeInCourse) and faces the bisector of its two legs there (courseFacing); with no leg at all, the way from the eye.
 * Lane n-level2 S4 (`sight`): an empty course's first gate by placeFirst; a click on a route course's route by placeOnRoute.
 */
export function placeFor(state: EditorState, tr: Flown, click: AddClick, lift: number, sight: PlaceSight = {}): Placement {
    return pickPlacement(placeCandidates(state, tr, click, lift, sight), sight.holds);
}

/**
 * S5 (the editor's walls check stays off the page thread, editor3 E2.1): placeFor's places in the order they are tried; the
 * first is the one taken when none holds. The page tests them in its check worker and takes the index the worker answers.
 */
export function placeCandidates(state: EditorState, tr: Flown, click: AddClick, lift: number, sight: Omit<PlaceSight, 'holds'> = {}): Placement[] {
    const s = tr[0];
    if (state.course.gates.length === 0) return firstCandidates(click, lift);
    const seenR = click.hit !== null && Number.isFinite(click.hit) && click.hit > 0 ? click.hit : ADD_RAY_M;
    if (sight.route && sight.route.length > 1) {
        const k = routeOnRay(sight.route, click.o, click.d, seenR, sight.lowerM ?? 0);
        if (k) return routeCandidates(sight.route, k);
    }
    const points: V3[] = state.course.gates.map((g) => [s * g.pos[0] + tr[1], s * g.pos[1] + tr[2], s * g.pos[2] + tr[3]]);
    // C3: a click on a leg seen in front of the scan puts the gate on that leg (course-line.ts legOnRay)
    const seen = click.hit !== null && Number.isFinite(click.hit) && click.hit > 0 ? click.hit : ADD_RAY_M;
    const leg = legOnRay(points, click.o, click.d, seen);
    const pos = leg ? leg.at : addPoint(click.o, click.d, click.hit, lift);
    const after = leg ? leg.after : placeInCourse(points, state.selected, pos);
    const prev = points[after] ?? null;
    const next = points[after + 1] ?? null;
    const far = (p: V3 | null): boolean => !!p && Math.hypot(pos[0] - p[0], pos[2] - p[2]) >= ADD_COURSE_MIN_M;
    const quat = far(prev) || far(next) ? courseFacing(far(prev) ? prev : null, pos, far(next) ? next : null) : facingFrom(click.o, pos);
    return [{ pos, quat, after }];
}
