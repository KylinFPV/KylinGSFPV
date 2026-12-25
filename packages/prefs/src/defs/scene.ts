// The scene settings (A.8, E.7, G.3). Owners: W3-3 (transform), W4-2 (dropFloaters), W3-4 (walls,
// already shipped on main; one value for every scan since schema 2, its default per scan). A file,
// not a group: the transform sits in group scenes, the floater filter and the walls switch in group
// voxels (Settings: "Walls and voxel grid").
import type { SettingDef } from '../schema';

/** T(w) = s*w + t around the drone (E.7); v = the scene version it was set on (0 = none). */
export interface SceneTransform { s: number; t: [number, number, number]; v: number }

export const SCALE_MIN = 0.25;
/** x100 (the owner's message 16): a room as big as a city, a dive along a chair like a mosquito */
export const SCALE_MAX = 100;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Scale is clamped into SCALE_MIN..SCALE_MAX; a transform stored before versions were known gets v = 0. */
export function validateTransform(v: unknown): SceneTransform | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (!fin(o.s) || o.s <= 0 || !Array.isArray(o.t) || o.t.length !== 3 || !o.t.every(fin)) return null;
    const ver = o.v === undefined ? 0 : o.v;
    if (!Number.isInteger(ver) || (ver as number) < 0) return null;
    const s = o.s < SCALE_MIN ? SCALE_MIN : o.s > SCALE_MAX ? SCALE_MAX : o.s;
    return { s, t: [o.t[0], o.t[1], o.t[2]], v: ver as number };
}

/**
 * A pilot's own start on a scan (lane p-start, "Start here" in the pause menu): the place `p` in the scan's own
 * coordinates (metres, y up, before Scene size: the size can change and the start stays on the same spot of the scan),
 * the heading `yawDeg` (degrees, atan2(dx, -dz), -180..180) and `v`, the scan version it was set on (a newer version
 * of the scan may have moved: the session does not use a start of another version).
 */
export interface PilotStart { p: [number, number, number]; yawDeg: number; v: number }

/** A stored pilot's start, or null; the heading is folded into -180..180. */
export function validatePilotStart(v: unknown): PilotStart | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (!Array.isArray(o.p) || o.p.length !== 3 || !o.p.every(fin) || !fin(o.yawDeg) || !Number.isInteger(o.v) || (o.v as number) < 0) return null;
    let yaw = o.yawDeg % 360;
    if (yaw > 180) yaw -= 360;
    if (yaw <= -180) yaw += 360;
    if (yaw === 0) yaw = 0; // -0 stores as 0: one value for the same heading
    return { p: [o.p[0], o.p[1], o.p[2]], yawDeg: yaw, v: o.v as number };
}

/** The walls switch's values, as showcase.json's "walls" field and main's gsfpv.walls.<scene> key write them. */
export const WALLS_OPTIONS: readonly string[] = ['on', 'off'];

/** scene.ceiling's options: the scan's own ceiling (the admin's), none, the pilot's height (scene.ceilingM). */
export const CEILING_OPTIONS: readonly string[] = ['scene', 'off', 'custom'];
/** scene.ceilingM's bound, the catalogue's range: a ceiling this high ignores nothing (the default where the admin set none). */
export const CEILING_LIMIT_M = 10000;

export const SCENE_DEFS: readonly SettingDef[] = [
    // The walls (collisions) switch (C, the walls menu, Settings). ONE choice for every scan (the
    // owner's message 16, schema 2; per scan before, migrate.ts 1 -> 2): a pilot who switched the
    // walls off flies every scan without them. A pilot who never switched follows the admin's value
    // for each scan (showcase.json "walls": "off" for a noisy scan), also when the admin changes it
    // later (A.6). ?walls= is this load's value (the session layer) over both. The id keeps its
    // name: it is in exported files and links. A new flight model and log at the same spot: a life setting.
    { id: 'scene.walls', group: 'voxels', scope: 'global', type: 'enum', options: WALLS_OPTIONS, default: { curated: 'walls', fallback: 'on' }, apply: 'life', shown: ['key', 'settings', 'url'], action: 'walls.toggle', url: 'walls', status: 'shipped', since: 1 },
    // default: the curated scale of the scene, else 1 (the store asks PresetResolver.curatedScale)
    { id: 'scene.transform', group: 'scenes', scope: 'scene', type: 'json', kind: 'transform', validate: validateTransform, default: null, apply: 'live', shown: ['pause', 'key', 'settings'], action: ['scale.down', 'scale.up'], status: 'shipped', since: 1, items: [11] },
    // G.3 phantom walls: drops the walls' connected pieces under N blocks (0 = off). Per scan like
    // the walls switch: the admin's default is showcase.json's "dropFloaters", the pilot's value for
    // a scan wins. It changes the walls, so a life setting (a world record and a new life).
    { id: 'scene.dropFloaters', group: 'voxels', scope: 'scene', type: 'number', min: 0, max: 64, step: 1, unit: 'blocks', default: { curated: 'dropFloaters', fallback: 0 }, apply: 'life', shown: ['settings'], status: 'shipped', since: 1, items: [24] },
    // v0.7 lane E, the owner's item 10: collisions are ignored above a height (outdoor scans have
    // floating sky splats). 'scene': the admin's ceiling for this scan (catalogue ceilingM), none where
    // there is none; 'off': none; 'custom': scene.ceilingM. Per scan. It changes the walls as the scene
    // size does: a world record at once, the craft flies on (no new flight model): 'live'.
    { id: 'scene.ceiling', group: 'voxels', scope: 'scene', type: 'enum', options: CEILING_OPTIONS, default: 'scene', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // the height, in the scan's own coordinates (the world before Scene size, scale 1, metres up),
    // like the catalogue's ceilingM, which is its default. Set in the ceiling panel, where it reads as
    // metres above the start at the size flown; the raw number is an advanced row.
    // lane p-start: the pilot's own start on this scan (the pause menu's "Start here"; "Use the scan's own start" resets
    // it). The reset to the start and the next visit use it (app/builtin/start-here.ts). Kept in this browser only.
    { id: 'scene.start', group: 'scenes', scope: 'scene', type: 'json', kind: 'pose', validate: validatePilotStart, default: null, apply: 'live', shown: ['pause'], status: 'shipped', since: 2 },
    { id: 'scene.ceilingM', group: 'voxels', scope: 'scene', type: 'number', min: -CEILING_LIMIT_M, max: CEILING_LIMIT_M, step: 0.1, unit: 'm', default: { curated: 'ceilingM', fallback: CEILING_LIMIT_M }, apply: 'live', shown: ['settings'], advanced: true, status: 'shipped', since: 2 }
];
