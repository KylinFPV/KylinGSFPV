// View-dependent level of detail for a streamed scan (lane lod-view, docs/wip/lod-view.md; the owner's stress test on the
// Lublin scan, 259 M splats, flown above the roofs on a small splat budget).
//
// The engine (2.23.2, and 2.24.2 the same) picks each octree node's level of detail from ONE number, a "distance": the real distance to the node,
// made longer only for nodes BEHIND the camera (lodBehindPenalty). A node in front of the camera but outside the picture
// counts like one in its centre, so part of the budget is drawn where nobody looks; and after a turn the picture shows what
// was chosen for the old view until the engine looks again (every 10th frame, and then only after lodUpdateAngle degrees).
// Neither the engine (up to 2.25 beta) nor the SuperSplat viewer has a rule for the frame; a hook for one was declined
// upstream (engine PR 8700). Other open viewers have one (Spark: a cone around the view axis; Babylon.js, Aholo: the
// frustum); none predicts from the turn rate.
//
// What this file adds, in that same one number (so the engine's own budget balancer moves the freed splats into the
// frame, and the download order follows, since both read it):
//   - nodes that touch the FRAME keep their distance;
//   - around the frame a ring where the detail falls a little (ringLevels levels at ringDeg beyond the frame's edge): a turn
//     finds something there, half a level coarser;
//   - beyond the ring the detail falls smoothly to farLevels levels coarser (at farDeg beyond the edge, and behind): coarse,
//     never nothing, so a fast turn shows a coarse city and not a hole;
//   - while the view turns, the frame is widened toward where it is turning (the frame as it will be predictS seconds on at
//     the present turn rate, at most MAX_LEAD_DEG ahead): detail and downloads start before the picture gets there. The
//     full-detail zone is only ever widened, never moved away from what is on screen;
//   - a new choice is asked for as soon as the view has turned refreshDeg since the last one, or rolled twice that (tick(),
//     every frame, at most every MIN_ASK_MS), and once more when a turn ends.
// The params are in LEVELS of detail, and the factor on the distance is made from them with the scan's own lodMultiplier
// (a factor F makes a node log(F) / log(lodMultiplier) levels coarser), so the effect is the same whatever multiplier the
// renderer sets.
//
// This reaches engine internals, as the accumulating renderer does (accum.ts). Since engine 2.24 (lane view-lod7,
// docs/wip/view-lod7.md) the octree instance no longer measures every node in one pass (2.23's evaluateNodeDistances):
// prepareDistances(cameraNode, params) takes the camera once per choice, and the budget balancer then calls
// measureTreeNode(n) for each node its cut reaches, uses the squared distance it RETURNS and keeps it in
// nodeInfos[n].worldDistanceSq (the download order's rank); a child is never nearer than its parent. So the frame is taken
// once in the wrapper on prepareDistances, and the wrapper on measureTreeNode lets the engine measure the node's own
// distance (the parent's stored value hidden for that call, since it is already scaled and the engine would clamp to it),
// then returns max(own * factor^2, parent's stored value), written back: the factor is applied once per node and a child is
// still never finer than its parent. So ringLevels / farLevels mean what they say for each node, unless its parent is
// coarser still (then the parent's level holds, as the engine's own clamp does without this file). The
// world's _lodUpdateRequested and markInstancesNeedLodUpdate ask for a choice, as before. viewLodMissing names what is not
// there, and then nothing is installed and the engine works as before. The wrappers call the engine's own method first
// and only multiply its result, never throw into the engine's update (a failure switches it off for good and is reported),
// and count the choices in which a node was measured through them, so a silent no-op after an engine bump shows in stats().

import { Mat4, Vec3 } from 'playcanvas';
import type { AppBase, Entity } from 'playcanvas';

export interface ViewLodParams {
    /** degrees beyond the frame's edge at which the detail has fallen by ringLevels levels */
    ringDeg: number;
    ringLevels: number;
    /** degrees beyond the frame's edge at which the detail is farLevels levels coarser (and stays: behind is the same) */
    farDeg: number;
    farLevels: number;
    /** the frame is widened toward where the view will be after this many seconds of the present turn rate; 0: no look-ahead */
    predictS: number;
    /** degrees the view may turn before a new choice of detail is asked for */
    refreshDeg: number;
    /** files are fetched nearest first (by the frame's distance) instead of the engine's coarser-level-of-the-whole-scan first */
    nearFirst: boolean;
    /** the scan's lodMultiplier while this is at work (lodRule): one level coarser per this many times the distance */
    lodMultiplier: number;
    /**
     * the far rim INSIDE the frame: a node in the frame further than RIM_FROM times the nearest one in the frame is up to
     * this many levels coarser (all of them at RIM_FROM * RIM_SPAN times), so the budget goes to the near field; 0: off
     */
    rimLevels: number;
}

/** The far rim starts at this many times the distance of the nearest node in the frame (an estimate, lane laptop4 Q2). */
export const RIM_FROM = 2;
/** ...and reaches its full rimLevels this many times further on (an estimate, lane laptop4 Q2). */
export const RIM_SPAN = 4;

/** The factor on the distance of a node in the frame at distance d when the nearest node in the frame is at dNear. */
export function rimFactor(d: number, dNear: number, rimLevels: number, multiplier: number): number {
    if (!(rimLevels > 0) || !(dNear > 0) || !(d > dNear * RIM_FROM)) return 1;
    const t = Math.min(1, Math.log(d / (dNear * RIM_FROM)) / Math.log(RIM_SPAN));
    return Math.max(1, multiplier) ** (rimLevels * t * t * (3 - 2 * t));
}

/**
 * The values the Lublin stress test settled on (docs/wip/lod-view.md): between the two that were scored against a 16 M
 * reference, 0.43 and 2.5 levels (best right after a snap turn) and 0.68 and 4 levels (best once the view has settled).
 */
export const VIEW_LOD_DEFAULTS: ViewLodParams = { ringDeg: 25, ringLevels: 0.5, farDeg: 80, farLevels: 3, predictS: 0.25, refreshDeg: 6, nearFirst: true, lodMultiplier: 2, rimLevels: 0 };

/**
 * The params of three test switches over the defaults (?lodmul= the multiplier, ?viewlodfar= the far field's levels, 0 to
 * 12, ?viewlodrim= the far rim's levels inside the frame, 0 to 6); a value that is absent or out of range leaves the default.
 */
export function viewLodParamsOf(multiplier?: unknown, farLevels?: unknown, rimLevels?: unknown): Partial<ViewLodParams> {
    const out: Partial<ViewLodParams> = {};
    if (multiplier !== undefined && multiplier !== null && multiplier !== '') out.lodMultiplier = lodMultiplierOf(multiplier);
    const num = (v: unknown): number | null => {
        const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
        return typeof n === 'number' && Number.isFinite(n) ? n : null;
    };
    const f = num(farLevels);
    if (f !== null && f >= 0 && f <= 12) out.farLevels = f;
    const rim = num(rimLevels);
    if (rim !== null && rim >= 0 && rim <= 6) out.rimLevels = rim;
    return out;
}

/** The engine's lodMultiplier where a scan does not say its own. */
export const ENGINE_LOD_MULTIPLIER = 3;

/** The engine's parameters for the choice of detail that the renderer sets (scene.gsplat and the scan's component). */
export interface LodRule {
    /** lodBehindPenalty: how much further a node behind the camera counts */
    behindPenalty: number;
    /** lodUpdateAngle: the turn (degrees) after which the engine chooses again by itself */
    updateAngle: number;
    /** the scan's lodMultiplier: one level coarser per this many times the distance */
    lodMultiplier: number;
}

/** The engine's own rule, as the renderer set it before lane lod-view: penalty 5 behind, a new choice after 90 degrees, multiplier 3. */
export const ENGINE_RULE: Readonly<LodRule> = { behindPenalty: 5, updateAngle: 90, lodMultiplier: ENGINE_LOD_MULTIPLIER };

/**
 * The rule while the frame's priority is AT WORK, else the engine's own: a load with it switched off, failed, or on an
 * engine without the members it needs is drawn as before the lane. At work: the penalty steps aside (the frame's factor
 * covers "behind"; just over 1, since at 1 the engine stops looking at turns), the engine itself looks again after
 * refreshDeg, and the multiplier is 2 (with 3 the far part of a city scan is drawn several times denser per pixel than the
 * near part). Scored on Lublin against a 16 M reference at 1 M and 4 M, the two together came up to 3 dB nearer to it than
 * the engine's rule, and 0.1 dB further at the highest place (docs/wip/lod-view.md).
 */
export function lodRule(active: boolean, refreshDeg: number = VIEW_LOD_DEFAULTS.refreshDeg, multiplier: number = VIEW_LOD_MULTIPLIER): LodRule {
    return active ? { behindPenalty: 1.001, updateAngle: refreshDeg, lodMultiplier: lodMultiplierOf(multiplier) } : { ...ENGINE_RULE };
}

/** The scan's lodMultiplier while the frame's priority is at work (lodRule). */
export const VIEW_LOD_MULTIPLIER = 2;
/** The multipliers a test switch may set (?lodmul=): below 1.2 the balancer's levels crowd into a few bins, above 4 the far field is drawn at its coarsest. */
export const LOD_MULTIPLIER_MIN = 1.2;
export const LOD_MULTIPLIER_MAX = 4;

/** A multiplier asked for (a URL switch, a test): kept when finite and within LOD_MULTIPLIER_MIN..MAX, else VIEW_LOD_MULTIPLIER. */
export function lodMultiplierOf(v: unknown): number {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= LOD_MULTIPLIER_MIN && n <= LOD_MULTIPLIER_MAX ? n : VIEW_LOD_MULTIPLIER;
}

/** The ramp of the distance factor: 1 in the frame, ringFactor at ringDeg beyond its edge, farFactor from farDeg on. */
export interface ViewRamp {
    ringDeg: number;
    ringFactor: number;
    farDeg: number;
    farFactor: number;
}

/** The ramp these params make with a scan's lodMultiplier: so many levels coarser is the multiplier to that power. */
export function rampFor(p: Pick<ViewLodParams, 'ringDeg' | 'ringLevels' | 'farDeg' | 'farLevels'>, multiplier: number): ViewRamp {
    const m = multiplier > 1 && Number.isFinite(multiplier) ? multiplier : ENGINE_LOD_MULTIPLIER;
    return { ringDeg: p.ringDeg, ringFactor: m ** p.ringLevels, farDeg: p.farDeg, farFactor: m ** p.farLevels };
}

/** The look-ahead never widens the frame by more than this (two frames this far apart still overlap at a 115 degree lens). */
export const MAX_LEAD_DEG = 90;
/** A turn slower than this (degrees per second) is not a turn: no look-ahead, and its end is not an event. */
export const TURN_MIN_DEG_S = 20;
/**
 * New choices of detail are asked for at most this often (ms apart): a choice walks every node of the scan (about 2 ms on a
 * laptop for the 9534 nodes of the Lublin scan, more on a phone), and at 20 a second a fast turn is still followed: the
 * ring and the look-ahead cover what the view passes in between.
 */
export const MIN_ASK_MS = 50;

const D2R = Math.PI / 180;

/** The frame's half angles in radians (horizontal, vertical) from the camera's field of view in degrees and its aspect ratio. */
export function frameHalfAngles(fovDeg: number, horizontalFov: boolean, aspect: number): { h: number; v: number } {
    const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
    let tanV = Math.tan(fovDeg * 0.5 * D2R);
    if (horizontalFov) tanV /= a;
    return { h: Math.atan(tanV * a), v: Math.atan(tanV) };
}

/**
 * How far, in radians, a sphere lies outside the frame: 0 when it is inside or touches it. (x, y, z) is the sphere's centre
 * in the camera's own axes (right, up, forward; x and y may be given with either sign), `d` its distance (the length of
 * that vector), `r` its radius. The horizontal and the vertical excess are measured each in its own plane and joined as the
 * two sides of a right angle, so a node beside the frame AND above it is further out than one that is only beside it; a
 * node straight behind is 180 degrees less the half angle out.
 */
export function outsideFrame(x: number, y: number, z: number, d: number, r: number, halfH: number, halfV: number): number {
    if (d <= r) return 0;
    const ar = Math.asin(r / d);
    const eh = Math.atan2(Math.abs(x), z) - halfH - ar;
    const ev = Math.atan2(Math.abs(y), z) - halfV - ar;
    if (eh <= 0) return ev <= 0 ? 0 : ev;
    return ev <= 0 ? eh : Math.hypot(eh, ev);
}

/** The factor on a node's distance for an angle outside the frame (radians): 1 inside, ringFactor at the ring's edge, farFactor from farDeg on. */
export function viewFactor(outside: number, p: ViewRamp): number {
    if (!(outside > 0)) return 1;
    const ring = p.ringDeg * D2R;
    if (outside < ring) return 1 + (p.ringFactor - 1) * (outside / ring);
    const span = Math.max(1e-3, p.farDeg * D2R - ring);
    const t = Math.min(1, (outside - ring) / span);
    return p.ringFactor + (p.farFactor - p.ringFactor) * (t * t * (3 - 2 * t));
}

/** Three numbers. */
export interface V3 {
    x: number;
    y: number;
    z: number;
}

/**
 * The turn between two view axes `dtS` seconds apart: the axis it turns about (unit; any when the turn is nil) and its rate
 * in degrees per second. Roll about the view axis is not seen (it does not move the frame's centre).
 */
export function turnOf(prev: V3, now: V3, dtS: number): { axis: V3; degPerS: number } {
    const cx = prev.y * now.z - prev.z * now.y;
    const cy = prev.z * now.x - prev.x * now.z;
    const cz = prev.x * now.y - prev.y * now.x;
    const s = Math.hypot(cx, cy, cz);
    const c = prev.x * now.x + prev.y * now.y + prev.z * now.z;
    const angle = Math.atan2(s, c);
    if (!(dtS > 0) || s < 1e-9) return { axis: { x: 0, y: 1, z: 0 }, degPerS: 0 };
    return { axis: { x: cx / s, y: cy / s, z: cz / s }, degPerS: angle / D2R / dtS };
}

/** `v` turned by `deg` degrees about the unit `axis` (Rodrigues). */
export function turned(v: V3, axis: V3, deg: number): V3 {
    const a = deg * D2R;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dot = axis.x * v.x + axis.y * v.y + axis.z * v.z;
    return {
        x: v.x * c + (axis.y * v.z - axis.z * v.y) * s + axis.x * dot * (1 - c),
        y: v.y * c + (axis.z * v.x - axis.x * v.z) * s + axis.y * dot * (1 - c),
        z: v.z * c + (axis.x * v.y - axis.y * v.x) * s + axis.z * dot * (1 - c)
    };
}

/** How far ahead (degrees) the frame is widened for a turn rate: rate times predictS, nothing below TURN_MIN_DEG_S, at most MAX_LEAD_DEG. */
export function leadDeg(degPerS: number, predictS: number): number {
    if (!(predictS > 0) || !(degPerS >= TURN_MIN_DEG_S)) return 0;
    return Math.min(MAX_LEAD_DEG, degPerS * predictS);
}

// ---- the engine's side ----

interface NodeLike {
    boundingSphere: { x: number; y: number; z: number; w: number };
}
interface InstanceLike {
    /** parentIndex (2.24): each node's parent, -1 at the root; the engine's measureTreeNode clamps a child to its parent */
    octree: { nodes: NodeLike[]; lodLevels?: number; files?: { lodLevel?: number }[]; parentIndex?: ArrayLike<number> };
    nodeInfos: { worldDistanceSq: number }[];
    placement: { node: { getWorldTransform(): Mat4 }; lodMultiplier?: number };
    /** the engine (2.24): takes the camera once per choice of detail */
    prepareDistances(cameraNode: Entity, params: unknown): void;
    /** the engine (2.24): a node the cut reaches, its squared distance written to nodeInfos[n] and returned */
    measureTreeNode(n: number): number;
    requestFile?(fileIndex: number, tier: number, distanceRank: number): boolean;
}

/** The engine's tiers of a file request (gsplat-octree-instance.js): a node's next finer level, a node's wanted level, a node that shows nothing. */
const TIER_PREFETCH = 0;
const TIER_SWITCH = 1;
const TIER_VISIBLE = 2;

/**
 * The rank to hand the engine's requestFile so that a file is fetched NEAREST FIRST. The engine's priority is
 * tier + (the file's level + rank) / levels: within a tier the coarser level of the WHOLE scan comes before any finer one,
 * and a node's next finer level (tier 0) waits behind every other node's wanted level (tier 1). So after the reveal the
 * far parts of a scan are at their final detail seconds before what is near (measured, docs/wip/gpu-select.md). Asked with
 * the rank this returns, the same formula gives 1 + rank for both of those tiers: nearest first by the distance the frame's
 * priority has already weighted (in the frame before the ring before the rest), whatever the level; a node still goes
 * coarse to fine by itself (lodUnderfillLimit). A node that shows NOTHING (the engine's top tier) keeps the engine's
 * order, coarse first: that is what fills holes.
 */
export function nearFirstRank(tier: number, rank: number, fileLevel: number, levels: number): number {
    if (tier !== TIER_PREFETCH && tier !== TIER_SWITCH) return rank;
    if (!(levels > 0) || !Number.isFinite(fileLevel)) return rank;
    const near = !(rank > 0) ? 0 : rank > 0.999999 ? 0.999999 : rank;
    return (TIER_SWITCH - tier + near) * levels - fileLevel;
}
export { TIER_PREFETCH, TIER_SWITCH, TIER_VISIBLE };
interface WorldLike {
    _octreeInstances: Map<unknown, InstanceLike>;
    _lodUpdateRequested: boolean;
    markInstancesNeedLodUpdate(): void;
}
type Anything = Record<string, unknown>;

/** The gsplat worlds of the app (one per camera and layer that draws splats). */
function worlds(app: AppBase): WorldLike[] {
    const out: WorldLike[] = [];
    const director = (app.renderer as unknown as { gsplatDirector?: { camerasMap?: Map<unknown, { layersMap?: Map<unknown, { gsplatManager?: { world?: WorldLike } }> }> } | null }).gsplatDirector;
    director?.camerasMap?.forEach((cd) => cd.layersMap?.forEach((ld) => {
        const w = ld.gsplatManager?.world;
        if (w && !out.includes(w)) out.push(w);
    }));
    return out;
}

/** The first octree instance there is (a streamed scan), or null. */
function firstInstance(app: AppBase): InstanceLike | null {
    for (const w of worlds(app)) {
        if (!(w._octreeInstances instanceof Map)) continue;
        for (const inst of w._octreeInstances.values()) return inst;
    }
    return null;
}

/**
 * The engine members this needs that are missing (empty: it can run). Before a streamed scan is in there is no octree
 * instance to look at: that is 'no streamed scan yet', not a fault, and install() is simply tried again.
 */
export function viewLodMissing(app: AppBase): string[] {
    const miss: string[] = [];
    const renderer = app.renderer as unknown as Anything;
    if (!renderer.gsplatDirector) return ['gsplatDirector'];
    const ws = worlds(app);
    const inst = firstInstance(app);
    if (!inst) return ['no streamed scan yet'];
    const proto = Object.getPrototypeOf(inst) as Anything | null;
    if (!proto || typeof proto.prepareDistances !== 'function') miss.push('prepareDistances');
    if (!proto || typeof proto.measureTreeNode !== 'function') miss.push('measureTreeNode');
    if (!Array.isArray(inst.nodeInfos) || (inst.nodeInfos.length > 0 && typeof inst.nodeInfos[0]?.worldDistanceSq !== 'number')) miss.push('nodeInfos.worldDistanceSq');
    const node = inst.octree?.nodes?.[0];
    if (!node || typeof node.boundingSphere?.w !== 'number') miss.push('octree.nodes.boundingSphere');
    if (typeof inst.placement?.node?.getWorldTransform !== 'function') miss.push('placement.node');
    const w = ws[0] as unknown as Anything | undefined;
    if (!w || typeof w.markInstancesNeedLodUpdate !== 'function') miss.push('markInstancesNeedLodUpdate');
    if (!w || typeof w._lodUpdateRequested !== 'boolean') miss.push('_lodUpdateRequested');
    return miss;
}

export interface ViewLodStats {
    /** the wrapper is on the engine's method and has not failed */
    active: boolean;
    /** what is missing in this engine (empty when active or not yet tried) */
    missing: string[];
    /** the exception that switched it off, if one did */
    failed: string | null;
    /** choices of detail in which the engine measured a node through the wrapper, and how many choices this file asked for (a turn) */
    calls: number;
    asked: number;
    /** file requests whose rank this file set (0 on an engine without requestFile, or with nearFirst off) */
    reordered: number;
    /** the wrapper's own time in the last choice's preparation (the frame, and with rimLevels the pass for the nearest node), ms; the per-node part is not timed (a clock read would cost more than the node) */
    lastMs: number;
    /** nodes the last choice measured: touching the frame, in the ring, beyond it */
    inFrame: number;
    ring: number;
    out: number;
    /** the turn rate the last tick saw (degrees per second) and the look-ahead it gave (degrees) */
    turnDegS: number;
    leadDeg: number;
}

interface Hook {
    /** the engine's own methods */
    origPrepare: (this: InstanceLike, cameraNode: Entity, params: unknown) => void;
    origMeasure: (this: InstanceLike, n: number) => number;
    /** the engine's own requestFile, when it has one to wrap (else the download order stays the engine's) */
    origRequest: ((this: InstanceLike, fileIndex: number, tier: number, distanceRank: number) => boolean) | null;
    /** the ViewLod that owns the wrapper now (null: the wrapper only calls through) */
    owner: ViewLod | null;
}

/**
 * The frame of one choice of detail on one octree instance, in the octree's own space, as prepareDistances found it: the
 * balancer measures the nodes of several instances in turn, so each keeps its own.
 */
interface Frame {
    px: number; py: number; pz: number;
    /** the camera's forward, right and up axes */
    f: V3; r: V3; u: V3;
    /** the same axes `lead` degrees further along the turn (ahead: there is a look-ahead) */
    ahead: boolean;
    pf: V3; pr: V3; pu: V3;
    halfH: number; halfV: number;
    sinH: number; cosH: number; sinV: number; cosV: number;
    ramp: ViewRamp;
    /** the ring's width, radians */
    ring: number;
    /** the far rim inside the frame: the multiplier, and the distance of the nearest node in the frame (at least a metre; Infinity: none) */
    multiplier: number;
    near: number;
    /** no node has been measured through the wrapper since this frame was taken (calls counts the first) */
    pending: boolean;
}

const _inv = new Mat4();
const _p = new Vec3();
const _t = new Vec3();
/** the distance of the node last placed by place() (set with its angle outside the frame) */
let _placedD = 0;

const v3 = (v: Vec3): V3 => ({ x: v.x, y: v.y, z: v.z });

/**
 * Where a node's sphere lies for a frame: -1 the camera is inside it, 0 it touches the frame (or the frame as it will be),
 * else the angle (radians) outside it. Sets _placedD to its distance (not for -1).
 */
function place(fr: Frame, s: { x: number; y: number; z: number; w: number }): number {
    const vx = s.x - fr.px, vy = s.y - fr.py, vz = s.z - fr.pz;
    const r = s.w;
    const d2 = vx * vx + vy * vy + vz * vz;
    if (d2 <= r * r) return -1;
    const z = vx * fr.f.x + vy * fr.f.y + vz * fr.f.z;
    const x = Math.abs(vx * fr.r.x + vy * fr.r.y + vz * fr.r.z);
    const y = Math.abs(vx * fr.u.x + vy * fr.u.y + vz * fr.u.z);
    const d = Math.sqrt(d2);
    _placedD = d;
    // touches the frame (its sphere reaches over both side planes): no trigonometry for most nodes
    if (z > -r && x * fr.cosH - z * fr.sinH <= r && y * fr.cosV - z * fr.sinV <= r) return 0;
    let e = outsideFrame(x, y, z, d, r, fr.halfH, fr.halfV);
    if (e > 0 && fr.ahead) {
        const z2 = vx * fr.pf.x + vy * fr.pf.y + vz * fr.pf.z;
        const x2 = vx * fr.pr.x + vy * fr.pr.y + vz * fr.pr.z;
        const y2 = vx * fr.pu.x + vy * fr.pu.y + vz * fr.pu.z;
        const e2 = outsideFrame(x2, y2, z2, d, r, fr.halfH, fr.halfV);
        if (e2 < e) e = e2;
    }
    return e > 0 ? e : 0;
}

/**
 * The frame's priority on one app's streamed scan. `tick()` once per frame (it installs the wrapper as soon as a streamed
 * scan is there, follows the turn rate and asks for a new choice when the view has turned); `dispose()` puts the engine's
 * method back.
 */
export class ViewLod {
    readonly params: ViewLodParams;
    enabled = true;
    private hook: Hook | null = null;
    private proto: Anything | null = null;
    private missing: string[] = [];
    private failed: string | null = null;
    private calls = 0;
    private asked = 0;
    private reordered = 0;
    /** when the last new choice was asked for (the frame's time, ms) */
    private askedAt = -Infinity;
    private lastMs = 0;
    private counts = { inFrame: 0, ring: 0, out: 0 };
    /** the frame of the last choice on each octree instance (prepareDistances), read by measureTreeNode */
    private frames = new WeakMap<object, Frame>();
    /** the view axis of the last choice (and the camera's right axis then), of the last tick, and when that tick was (ms) */
    private evalAxis: V3 | null = null;
    private evalRight: V3 | null = null;
    private tickAxis: V3 | null = null;
    private tickAt = 0;
    /** the present turn: its axis, rate, and the look-ahead in use by the last choice */
    private turnAxis: V3 = { x: 0, y: 1, z: 0 };
    private turnDegS = 0;
    private lead = 0;
    private evalLead = 0;

    private readonly app: AppBase;
    private readonly camera: Entity;

    constructor(app: AppBase, camera: Entity, params: Partial<ViewLodParams> = {}) {
        this.app = app;
        this.camera = camera;
        this.params = { ...VIEW_LOD_DEFAULTS, ...params };
    }

    /** Puts the wrapper on the engine's method (once per engine class; later calls only take it over). False while it cannot. */
    install(): boolean {
        if (this.failed) return false;
        if (this.hook && this.hook.owner === this) return true;
        const miss = viewLodMissing(this.app);
        if (miss.length) {
            this.missing = miss[0] === 'no streamed scan yet' ? [] : miss;
            return false;
        }
        const inst = firstInstance(this.app) as InstanceLike;
        const proto = Object.getPrototypeOf(inst) as Anything;
        let hook = proto.__gsfpvViewLod as Hook | undefined;
        if (!hook) {
            const origPrepare = proto.prepareDistances as Hook['origPrepare'];
            const origMeasure = proto.measureTreeNode as Hook['origMeasure'];
            const origRequest = typeof proto.requestFile === 'function' ? (proto.requestFile as NonNullable<Hook['origRequest']>) : null;
            const h: Hook = { origPrepare, origMeasure, origRequest, owner: null };
            hook = h;
            proto.prepareDistances = function (this: InstanceLike, cameraNode: Entity, params: unknown): void {
                origPrepare.call(this, cameraNode, params);
                h.owner?.prepared(this, cameraNode);
            };
            // the balancer uses the value returned (its place on the scale axis) and the request order reads the one written
            proto.measureTreeNode = function (this: InstanceLike, n: number): number {
                const o = h.owner;
                return o ? o.measured(this, n, origMeasure) : origMeasure.call(this, n);
            };
            // the download order: the same call with another rank (nearFirstRank); the engine's own code decides the rest
            if (origRequest) {
                proto.requestFile = function (this: InstanceLike, fileIndex: number, tier: number, distanceRank: number): boolean {
                    const o = h.owner;
                    return origRequest.call(this, fileIndex, tier, o ? o.rankFor(this, fileIndex, tier, distanceRank) : distanceRank);
                };
            }
            proto.__gsfpvViewLod = h;
        }
        hook.owner = this;
        this.hook = hook;
        this.proto = proto;
        this.missing = [];
        return true;
    }

    /** The engine's own method back in its place (nothing else of the engine was changed). */
    dispose(): void {
        if (this.hook && this.hook.owner === this) {
            this.hook.owner = null;
            if (this.proto && this.proto.__gsfpvViewLod === this.hook) {
                this.proto.prepareDistances = this.hook.origPrepare;
                this.proto.measureTreeNode = this.hook.origMeasure;
                if (this.hook.origRequest) this.proto.requestFile = this.hook.origRequest;
                delete this.proto.__gsfpvViewLod;
            }
        }
        this.hook = null;
        this.proto = null;
    }

    /** Once per frame, before the engine's update. `nowMs`: the frame's time. */
    tick(nowMs: number): void {
        if (!this.enabled || this.failed) return;
        if (!this.install()) return;
        // the wrapper stays on the engine's class after a streamed scan is gone (a scan in one file flown next, or the gap of
        // a scan change): with no octree instance the engine never chooses through it, so the axis of the last choice would
        // never move and a turned view would ask the engine for a full update every MIN_ASK_MS for nothing (review 2026-11-15)
        if (!firstInstance(this.app)) {
            this.evalAxis = this.evalRight = this.tickAxis = null;
            this.evalLead = this.lead = this.turnDegS = 0;
            return;
        }
        const f = this.camera.forward;
        const axis: V3 = { x: f.x, y: f.y, z: f.z };
        if (this.tickAxis && nowMs > this.tickAt) {
            const dt = (nowMs - this.tickAt) / 1000;
            // a long gap (a hidden tab, a hitch) says nothing about a turn
            const turn = dt < 0.5 ? turnOf(this.tickAxis, axis, dt) : { axis: this.turnAxis, degPerS: 0 };
            // smoothed a little: one odd frame must not switch the look-ahead on and off
            this.turnDegS = this.turnDegS * 0.5 + turn.degPerS * 0.5;
            if (turn.degPerS > 0) this.turnAxis = turn.axis;
            this.lead = leadDeg(this.turnDegS, this.params.predictS);
        }
        this.tickAxis = axis;
        this.tickAt = nowMs;
        // a new choice: the view has left the axis of the last one, or the look-ahead the last one used has gone (the turn ended)
        let ask = false;
        if (this.evalAxis) {
            const dot = Math.min(1, Math.max(-1, axis.x * this.evalAxis.x + axis.y * this.evalAxis.y + axis.z * this.evalAxis.z));
            if (Math.acos(dot) > this.params.refreshDeg * D2R) ask = true;
        }
        // a roll about the view axis leaves the axis where it was and still turns the frame (its wide side comes to where its
        // narrow side was): the camera's right axis tells it
        if (!ask && this.evalRight) {
            const r = this.camera.right;
            const dot = Math.min(1, Math.max(-1, r.x * this.evalRight.x + r.y * this.evalRight.y + r.z * this.evalRight.z));
            if (Math.acos(dot) > 2 * this.params.refreshDeg * D2R) ask = true;
        }
        if (this.evalLead > 0 && this.lead === 0) ask = true;
        if (ask && nowMs - this.askedAt >= MIN_ASK_MS) this.ask(nowMs);
    }

    /** Asks the engine for a new choice of detail on its next update. */
    private ask(nowMs: number): void {
        for (const w of worlds(this.app)) {
            w._lodUpdateRequested = true;
            w.markInstancesNeedLodUpdate();
        }
        this.asked++;
        this.askedAt = nowMs;
    }

    /** The rank a file is asked for with (the wrapper on the engine's requestFile): nearest first while at work, the engine's own otherwise. */
    private rankFor(inst: InstanceLike, fileIndex: number, tier: number, rank: number): number {
        if (!this.enabled || this.failed || !this.params.nearFirst) return rank;
        const level = inst.octree.files?.[fileIndex]?.lodLevel;
        const levels = inst.octree.lodLevels;
        if (typeof level !== 'number' || typeof levels !== 'number') return rank;
        this.reordered++;
        return nearFirstRank(tier, rank, level, levels);
    }

    /** After the engine's own prepareDistances: the frame of this choice, in the octree's space, kept for the instance. */
    private prepared(inst: InstanceLike, cameraNode: Entity): void {
        if (!this.enabled || this.failed) return;
        const t0 = performance.now();
        try {
            this.prepare(inst, cameraNode);
        } catch (e) {
            // never into the engine's update: off for good, said once (stats().failed)
            this.fail(e);
        }
        this.lastMs = performance.now() - t0;
    }

    /**
     * The engine's own measureTreeNode with the frame's factor applied ONCE: the node ends at
     * max(its own squared distance * its own factor squared, its parent's stored value). The engine clamps a child to its
     * parent's stored value, and that value is already scaled by the parent's factor; scaling the clamped value again would
     * compound the factor down the tree outside the frame (review of view-lod7, finding 1). So the engine measures the node
     * with the parent's value hidden for that one call (its own distance, unclamped), the parent's value goes back, and the
     * clamp is made here on the scaled values. With a factor of 1 that is exactly the engine's own result.
     */
    private measured(inst: InstanceLike, n: number, orig: (this: InstanceLike, n: number) => number): number {
        if (!this.enabled || this.failed) return orig.call(inst, n);
        const fr = this.frames.get(inst);
        if (!fr) return orig.call(inst, n);
        if (fr.pending) {
            fr.pending = false;
            this.calls++;
        }
        const infos = inst.nodeInfos;
        const parent = inst.octree.parentIndex?.[n] ?? -1;
        const pInfo = parent >= 0 ? (infos[parent] as { worldDistanceSq: number } | undefined) : undefined;
        const parentValue = pInfo ? pInfo.worldDistanceSq : 0;
        let own: number;
        if (pInfo) {
            // the engine's clamp is `value < parent's value`: with 0 there it never fires (a distance is never below 0)
            pInfo.worldDistanceSq = 0;
            try {
                own = orig.call(inst, n);
            } finally {
                pInfo.worldDistanceSq = parentValue;
            }
        } else {
            own = orig.call(inst, n);
        }
        let k = 1;
        try {
            k = this.factorOf(fr, inst, n);
        } catch (e) {
            this.fail(e);
            k = 1;
        }
        const value = Math.max(k > 1 ? own * k * k : own, parentValue);
        (infos[n] as { worldDistanceSq: number }).worldDistanceSq = value;
        return value;
    }

    private fail(e: unknown): void {
        this.failed = String((e as Error)?.message ?? e).slice(0, 200);
    }

    private prepare(inst: InstanceLike, cameraNode: Entity): void {
        const camera = cameraNode.camera;
        if (!camera) {
            this.frames.delete(inst);
            return;
        }
        const multiplier = inst.placement.lodMultiplier ?? ENGINE_LOD_MULTIPLIER;
        const ramp = rampFor(this.params, multiplier);
        const half = frameHalfAngles(camera.fov, camera.horizontalFov, camera.aspectRatio);
        // the camera in the octree's own space: its place and its three axes
        _inv.copy(inst.placement.node.getWorldTransform()).invert();
        _inv.transformPoint(cameraNode.getPosition(), _p);
        const f = v3(_inv.transformVector(cameraNode.forward, _t).normalize());
        const r = v3(_inv.transformVector(cameraNode.right, _t).normalize());
        const u = v3(_inv.transformVector(cameraNode.up, _t).normalize());
        const fw = cameraNode.forward;
        const rt = cameraNode.right;
        this.evalAxis = { x: fw.x, y: fw.y, z: fw.z };
        this.evalRight = { x: rt.x, y: rt.y, z: rt.z };
        // the frame as it will be `lead` degrees further along the present turn (world axis, taken into the octree's space)
        const lead = this.lead;
        this.evalLead = lead;
        const ahead = lead > 0;
        let pf = f, pr = r, pu = u;
        if (ahead) {
            const ax = v3(_inv.transformVector(new Vec3(this.turnAxis.x, this.turnAxis.y, this.turnAxis.z), _t).normalize());
            pf = turned(f, ax, lead);
            pr = turned(r, ax, lead);
            pu = turned(u, ax, lead);
        }
        const fr: Frame = {
            px: _p.x, py: _p.y, pz: _p.z, f, r, u, ahead, pf, pr, pu,
            halfH: half.h, halfV: half.v, sinH: Math.sin(half.h), cosH: Math.cos(half.h), sinV: Math.sin(half.v), cosV: Math.cos(half.v),
            ramp, ring: ramp.ringDeg * D2R, multiplier, near: Infinity, pending: true
        };
        // the far rim inside the frame (rimLevels > 0): the nearest node in the frame, by its centre as the engine's own
        // distance once was (a big node's surface may touch the camera); one pass over the nodes, only with the rim on
        if (this.params.rimLevels > 0) {
            let dNear = Infinity;
            const nodes = inst.octree.nodes;
            for (let i = 0; i < nodes.length; i++) {
                if (place(fr, (nodes[i] as NodeLike).boundingSphere) === 0 && _placedD < dNear) dNear = _placedD;
            }
            // a node around the camera's own place is no measure of the near field: at least a metre
            fr.near = Math.max(1, dNear);
        }
        this.frames.set(inst, fr);
        this.counts = { inFrame: 0, ring: 0, out: 0 };
    }

    /** The factor on node n's distance for this frame (1: the engine's own), counted into the last choice's nodes. */
    private factorOf(fr: Frame, inst: InstanceLike, n: number): number {
        const e = place(fr, (inst.octree.nodes[n] as NodeLike).boundingSphere);
        if (e < 0) {
            this.counts.inFrame++;
            return 1;
        }
        if (e === 0) {
            this.counts.inFrame++;
            return rimFactor(_placedD, fr.near, this.params.rimLevels, fr.multiplier);
        }
        if (e < fr.ring) this.counts.ring++;
        else this.counts.out++;
        return viewFactor(e, fr.ramp);
    }

    /** The wrapper is on the engine's method, has not failed, is wanted, and there is a streamed scan for it to work on. */
    get active(): boolean {
        return !!this.hook && this.hook.owner === this && !this.failed && this.enabled && firstInstance(this.app) !== null;
    }

    stats(): ViewLodStats {
        return {
            active: this.active,
            missing: [...this.missing],
            failed: this.failed,
            calls: this.calls,
            asked: this.asked,
            reordered: this.reordered,
            lastMs: Math.round(this.lastMs * 100) / 100,
            ...this.counts,
            turnDegS: Math.round(this.turnDegS),
            leadDeg: Math.round(this.lead)
        };
    }
}
