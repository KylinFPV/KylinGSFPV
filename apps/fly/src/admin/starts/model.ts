// The admin's Starts tab (lane p-start-server, S3): the starts pilots offered for a scan, typed, and what the page works out from
// them: the scans in the order the owner reviews them, the corrected numbers of Edit, the height over the ground, the distance from the
// scan's present start, the page's own check of a pose (a start that fails it is "broken") and the picture from above, drawn from
// the scan's walls by this page (no picture is ever sent by a pilot). No DOM and no i18n here, so it runs in Node
// (tools/bench/test/p-start-server-admin.test.ts). The server (apps/api/starts.py, starts_admin.py) checks every number again.
import { goodStart, pilotStartCheck, placeStart } from '@gsfpv/collision';
import type { Collision, PilotStartWhy } from '@gsfpv/collision';

/** One offered start (starts.py row): the place in the scan's own coordinates (the walls' frame), the heading, the scan version. */
export interface StartOffer {
    readonly id: string;
    readonly scene: string;
    readonly v: number;
    readonly p: readonly [number, number, number];
    readonly yawDeg: number;
    readonly release: string;
    /** ISO time the offer was stored */
    readonly at: string;
    /** 'ok': the server found it clear of the published walls; 'unchecked': the server has no walls (this page checks it) */
    readonly walls: 'ok' | 'unchecked';
}

/** The catalogue entry's optional `defaultStart` (admin.py clean_scene): the accepted start, and the offer it came from. */
export interface DefaultStart {
    readonly p: readonly [number, number, number];
    readonly yawDeg: number;
    readonly v: number;
    readonly offer?: string;
}

/** GET /api/admin/starts */
export interface StartsState {
    readonly offers: readonly StartOffer[];
    /** older unreviewed offers that fell out of a full scan (STARTS_PER_SCENE) */
    readonly dropped: Readonly<Record<string, number>>;
    readonly unreviewed: number;
    /** the server checks offers against the published walls */
    readonly walls: boolean;
    readonly current: Readonly<Record<string, { readonly draft: DefaultStart | null; readonly published: DefaultStart | null }>>;
}

/** One scan as the tab shows it. */
export interface SceneStarts {
    readonly scene: string;
    /** newest first */
    readonly offers: StartOffer[];
    readonly dropped: number;
    readonly draft: DefaultStart | null;
    readonly published: DefaultStart | null;
}

/** starts.py LIMITS offers_per_scene: the unreviewed offers kept a scan (the oldest falls out). */
export const STARTS_PER_SCENE = 20;
/** starts.py: a coordinate's limit, metres */
export const POSE_MAX_M = 10000;
/** ESTIMATE: the craft radius of the page's own check here, metres. The flight page checks with the flown craft's bound radius plus
 *  0.03 m (session pilotStartWhy); the admin knows no craft, so it checks with a large 7-inch class radius: what passes here passes
 *  for the smaller crafts too. */
export const ADMIN_START_RADIUS_M = 0.25;
/** how far down the height over the ground is looked for, metres */
export const GROUND_RAY_M = 200;

/** The scans to review: those with offers first (the most offers first, ties by id), then those with only an accepted start. */
export function scenesOf(st: StartsState): SceneStarts[] {
    const ids = new Set<string>([...st.offers.map((o) => o.scene), ...Object.keys(st.current)]);
    const out = [...ids].map((scene): SceneStarts => ({
        scene,
        offers: st.offers.filter((o) => o.scene === scene).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1)),
        dropped: st.dropped[scene] ?? 0,
        draft: st.current[scene]?.draft ?? null,
        published: st.current[scene]?.published ?? null
    }));
    return out.sort((a, b) => b.offers.length - a.offers.length || (a.scene < b.scene ? -1 : 1));
}

/** The tab's words with the count of unreviewed offers: "Starts (3)"; none: the bare words. */
export function tabLabel(words: string, unreviewed: number): string {
    return unreviewed > 0 ? `${words} (${unreviewed})` : words;
}

/** The text fields of Edit. */
export interface PoseFields {
    readonly x: string;
    readonly y: string;
    readonly z: string;
    readonly yaw: string;
}

export type PoseIssue = 'number' | 'range' | 'heading';

/** A typed number: a comma is read as the decimal point; '' and anything else that is not a finite number is NaN. */
function num(s: string): number {
    const t = s.trim().replace(',', '.');
    return t === '' ? NaN : Number(t);
}

/** The corrected numbers of Edit as a pose, or why not (the same limits as the server's starts.clean_pose). */
export function editedPose(f: PoseFields): { ok: true; p: [number, number, number]; yawDeg: number } | { ok: false; issue: PoseIssue } {
    const p: [number, number, number] = [num(f.x), num(f.y), num(f.z)];
    const yaw = num(f.yaw);
    if (!p.every(Number.isFinite) || !Number.isFinite(yaw)) return { ok: false, issue: 'number' };
    if (p.some((c) => Math.abs(c) > POSE_MAX_M)) return { ok: false, issue: 'range' };
    if (yaw < -180 || yaw > 180) return { ok: false, issue: 'heading' };
    return { ok: true, p, yawDeg: yaw };
}

/** The fields Edit opens with: the offer's numbers, two decimals (a centimetre; the heading a whole degree's tenth). */
export function fieldsOf(o: Pick<StartOffer, 'p' | 'yawDeg'>): PoseFields {
    return { x: o.p[0].toFixed(2), y: o.p[1].toFixed(2), z: o.p[2].toFixed(2), yaw: o.yawDeg.toFixed(1) };
}

/** The body of Accept: the corrected numbers only when Edit changed them (the server then takes the offer's own). */
export function acceptBody(o: Pick<StartOffer, 'p' | 'yawDeg'>, edited: { p: readonly number[]; yawDeg: number } | null): { p?: number[]; yawDeg?: number } {
    if (!edited) return {};
    const same = edited.p.every((c, i) => Math.abs(c - o.p[i]!) < 0.005) && Math.abs(edited.yawDeg - o.yawDeg) < 0.05;
    return same ? {} : { p: [...edited.p], yawDeg: edited.yawDeg };
}

/** Straight-line distance between two places, metres. */
export function distanceM(a: readonly number[], b: readonly number[]): number {
    const dx = a[0]! - b[0]!, dy = a[1]! - b[1]!, dz = a[2]! - b[2]!;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** The height of `p` over the first wall under it (the scan's ground), metres; null when nothing is under it within GROUND_RAY_M. */
export function heightOverGround(col: Collision, p: readonly number[]): number | null {
    const hit = col.queryRay(p[0]!, p[1]!, p[2]!, 0, -1, 0, GROUND_RAY_M);
    return hit ? p[1]! - hit.y : null;
}

/** The page's own check of a start (@gsfpv/collision pilotStartCheck, the flight page's "Start here" rule): 'ok', or why it is
 *  broken; 'no-walls' when the scan's walls could not be read (nothing is said either way). */
export type StartHealth = 'ok' | PilotStartWhy | 'no-walls';

export function startHealth(col: Collision | null, p: readonly number[]): StartHealth {
    return col ? pilotStartCheck(col, p, ADMIN_START_RADIUS_M) ?? 'ok' : 'no-walls';
}

/** The scan's camera as @gsfpv/scenes reads it from SuperSplat (ResolvedScene.camera). */
export interface CameraLike {
    readonly position: readonly number[];
    readonly target: readonly number[];
}

/** The scan's own start as the flight page places it (session findSpawn without a Scene size and without the splat map, which
 *  the admin does not read): the camera's place moved onto the scan; [x, y, z, heading]. */
export function ownStartOf(col: Collision, cam: CameraLike | null, headingDeg: number): [number, number, number, number] {
    const pos = cam ? cam.position : [0, 1.5, 0];
    const st = goodStart(col, placeStart(col, pos, cam ? cam.target : null, ADMIN_START_RADIUS_M), null, ADMIN_START_RADIUS_M);
    return [st.pos[0], st.pos[1], st.pos[2], st.yawDeg ?? headingDeg];
}

/** The picture from above: n x n columns around a place, each the height of the highest wall top under `above` metres over it. */
export interface TopView {
    readonly n: number;
    /** half the side, metres */
    readonly half: number;
    readonly centre: readonly [number, number, number];
    /** row-major, z grows down the picture, x to the right; NaN: no wall in that column */
    readonly tops: Float32Array;
}

export const TOP_VIEW_N = 72;
export const TOP_VIEW_HALF_M = 30;
/** the rays start this far over the place and look this far down, metres */
export const TOP_VIEW_ABOVE_M = 30;
export const TOP_VIEW_DEPTH_M = 120;

export function topView(col: Collision, centre: readonly number[], n = TOP_VIEW_N, half = TOP_VIEW_HALF_M): TopView {
    const tops = new Float32Array(n * n);
    const y0 = centre[1]! + TOP_VIEW_ABOVE_M, step = (2 * half) / n;
    for (let j = 0; j < n; j++) {
        const z = centre[2]! - half + (j + 0.5) * step;
        for (let i = 0; i < n; i++) {
            const x = centre[0]! - half + (i + 0.5) * step;
            const hit = col.queryRay(x, y0, z, 0, -1, 0, TOP_VIEW_DEPTH_M);
            tops[j * n + i] = hit ? hit.y : NaN;
        }
    }
    return { n, half, centre: [centre[0]!, centre[1]!, centre[2]!], tops };
}

/** metres over the start's height from which a wall top counts as standing in the way (red in the picture) */
export const IN_THE_WAY_M = -0.5;

/** The picture's pixels (RGBA, n x n): no wall dark blue-grey, a wall top under the start grey (lighter when higher), a top at the
 *  start's height or over it red (the craft would meet it). */
export function topViewRgba(v: TopView): Uint8ClampedArray<ArrayBuffer> {
    const out = new Uint8ClampedArray(v.n * v.n * 4);
    for (let k = 0; k < v.tops.length; k++) {
        const top = v.tops[k]!;
        let r = 22, g = 26, b = 34;
        if (!Number.isNaN(top)) {
            const rel = top - v.centre[1];
            if (rel >= IN_THE_WAY_M) {
                r = 220; g = 70; b = 60;
            } else {
                const shade = Math.max(0, Math.min(1, 1 + rel / 15)); // 15 m under the start: darkest
                r = g = b = Math.round(70 + 120 * shade);
            }
        }
        out[4 * k] = r; out[4 * k + 1] = g; out[4 * k + 2] = b; out[4 * k + 3] = 255;
    }
    return out;
}

/** Where a place falls in a picture of `size` pixels (x right, z down); null when outside it. */
export function pixelOf(v: TopView, p: readonly number[], size: number): [number, number] | null {
    const u = (p[0]! - (v.centre[0] - v.half)) / (2 * v.half), w = (p[2]! - (v.centre[2] - v.half)) / (2 * v.half);
    return u < 0 || u > 1 || w < 0 || w > 1 ? null : [u * size, w * size];
}

/** The end of the heading's arrow from (px, py), `len` pixels long: heading 0 faces -z (up the picture), right-turn positive. */
export function headingTip(px: number, py: number, yawDeg: number, len: number): [number, number] {
    const a = (yawDeg * Math.PI) / 180;
    return [px + Math.sin(a) * len, py - Math.cos(a) * len];
}
