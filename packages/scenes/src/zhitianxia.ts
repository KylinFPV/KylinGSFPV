// Zhitianxia (3d.explorerglobal.cn) model id -> SOG resolution and download (same contract as
// KylinGSstage src/zhitianxia.js). Chain: public detail API returns an encrypted csign envelope ->
// a local WASM decoder yields { u, c, exp } -> fetch the .sog as a simple GET with `?csign=`. csign is a
// one-time auth, so every load resolves and decodes fresh. Pure: no DOM; fetch and the csign decoder
// are injected, so it is unit-testable. The same answer carries the model's own rotation (modelRotate),
// which the Zhitianxia viewer applies to the model entity.

export const ZTX_API = 'https://model-api.explorerglobal.cn';

/** Zhitianxia model ids are 8 lowercase alphanumerics (e.g. jlg97gxq); author ids share the shape. */
export const ZTX_ID_RE = /^[a-z0-9]{8}$/i;

const MAX_LINK_CHARS = 2048;
const WRAP_BEFORE = `<("'[`;
const WRAP_AFTER = `>)"'].,;:!?`;

export type ZtxErrorCode = 'invalid-link' | 'not-found' | 'unsupported' | 'expired' | 'network' | 'broken';

export class ZtxError extends Error {
    code: ZtxErrorCode;
    constructor(code: ZtxErrorCode, message: string) {
        super(message);
        this.code = code;
        this.name = 'ZtxError';
    }
}

export interface ZtxCsignPayload {
    u: string;
    c: string;
    exp?: number;
}

export interface ZtxSogInfo {
    id: string;
    name: string;
    url: string;
    csign: string;
    exp?: number;
    size?: number;
    filename: string;
    /** the model's own euler rotation in degrees (X, Y, Z; PlayCanvas XYZ), the orientation the Zhitianxia viewer shows */
    rotation: ZtxRotation;
    /** the camera Zhitianxia opens the model with (its default view), the pose the FPV starts the scan from; null if none */
    camera: ZtxCamera | null;
}

/** Euler angles in degrees (PlayCanvas setEulerAngles order: X, then Y, then Z). */
export type ZtxRotation = [number, number, number];

/** A camera pose in the model's world frame: position, look-at target, vertical field of view (degrees). */
export interface ZtxCamera {
    position: [number, number, number];
    target: [number, number, number];
    fov: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type DecodeCsign = (envelope: string) => ZtxCsignPayload;

function unwrap(raw: string): string {
    const t = String(raw ?? '').trim();
    let a = 0;
    while (a < t.length && WRAP_BEFORE.includes(t[a])) a++;
    let b = t.length;
    while (b > a && WRAP_AFTER.includes(t[b - 1])) b--;
    return t.slice(a, b).trim();
}

/** Parse a Zhitianxia model id or link into a lower-case 8-char id, or null. Rejects /models/author/<id>. */
export function parseZtxId(raw: string): string | null {
    const s = unwrap(raw);
    if (!s || s.length > MAX_LINK_CHARS) return null;
    if (ZTX_ID_RE.test(s)) return s.toLowerCase();
    let u: URL;
    try {
        u = new URL(s.includes('://') ? s : `https://${s}`);
    } catch {
        return null;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== '3d.explorerglobal.cn' && host !== 'www.3d.explorerglobal.cn' && host !== 'explorerglobal.cn') return null;
    const m = u.pathname.match(/^\/model\/([a-z0-9]{8})\/?$/i);
    return m ? m[1].toLowerCase() : null;
}

interface ReadyFile {
    kind?: string;
    status?: string;
    csign?: string | null;
    size?: number;
    user_id?: string | null;
    voxel_params?: { world_rotate?: unknown } | null;
}

interface ZtxModelData {
    name?: unknown;
    ready_files?: unknown;
    images?: unknown;
    showing_detail?: {
        info?: {
            modelRotate?: unknown;
            user_has_edited_point_cloud?: unknown;
            camera?: unknown;
            openingCameras?: unknown;
            rotateCenter?: unknown;
            modelPosition?: unknown;
            defaultControlType?: unknown;
        } | null;
    } | null;
    shooting_detail?: {
        raw_data?: unknown;
        photo_count?: unknown;
        video_count?: unknown;
        duration?: unknown;
        source_file?: unknown;
        upload_channel?: unknown;
        settings?: { compute_mode?: unknown; image_segments?: unknown; video_segments?: unknown } | null;
    } | null;
}

/** Pick the directly downloadable SOG (status=done, csign present) from ready_files. */
export function pickZtxSogFile(files: unknown): ReadyFile | null {
    if (!Array.isArray(files)) return null;
    const f = (files as ReadyFile[]).find(
        (x) => x?.kind === 'sog' && x?.status === 'done' && typeof x?.csign === 'string' && !!x.csign.trim(),
    );
    return f ?? null;
}

/** Raw capture kinds and ready-file kinds that mean "captured on site", as the Zhitianxia site counts them. */
const ZTX_RAW_KINDS = new Set(['mixed', 'insv', 'osv', 'mp4', 'mov']);
const ZTX_CAPTURED_KINDS = new Set(['insv', 'osv', 'mp4', 'mov', 'video_preview']);

function ztxEuler(raw: unknown): ZtxRotation | null {
    if (!Array.isArray(raw) || raw.length < 3) return null;
    const v = raw.slice(0, 3).map((x) => Number(x));
    if (!v.every(Number.isFinite)) return null;
    return [v[0], v[1], v[2]];
}

function ztxPhotoCount(sd: ZtxModelData['shooting_detail'], images: unknown): number {
    const direct = Number(sd?.photo_count) || 0;
    if (direct > 0) return direct;
    const segs = sd?.settings?.image_segments;
    if (Array.isArray(segs) && segs.length > 0) {
        const sum = segs.reduce((s, x) => s + (Number((x as { photo_count?: unknown } | null)?.photo_count) || 0), 0);
        if (sum > 0) return sum;
    }
    if (Array.isArray(images) && images.length > 0) {
        return (images as { kind?: string }[]).filter((x) => !x?.kind || x.kind === 'raw').length;
    }
    return 0;
}

/** Captured on site (photos / video / insv pano) rather than uploaded as a finished point cloud. */
function ztxIsCapture(d: ZtxModelData): boolean {
    const sd = d.shooting_detail;
    if (sd) {
        if (
            ZTX_RAW_KINDS.has(String(sd.raw_data ?? '').toLowerCase()) ||
            ztxPhotoCount(sd, d.images) > 0 ||
            (Number(sd.video_count) || 0) > 0 ||
            (Number(sd.duration) || 0) > 0
        ) {
            return true;
        }
        const st = sd.settings;
        if (
            st &&
            (st.compute_mode ||
                (Array.isArray(st.image_segments) && st.image_segments.length > 0) ||
                (Array.isArray(st.video_segments) && st.video_segments.length > 0))
        ) {
            return true;
        }
    }
    const files = Array.isArray(d.ready_files) ? (d.ready_files as ReadyFile[]) : [];
    return (
        (Array.isArray(d.images) && d.images.length > 0) ||
        files.some((f) => ZTX_CAPTURED_KINDS.has(String(f?.kind ?? '').toLowerCase()))
    );
}

/** The Zhitianxia viewer's `fromUserUploadFile` (modelFileMaintenance: jd/S): a finished point cloud the user uploaded. */
function ztxIsUserUpload(d: ZtxModelData): boolean {
    if (d.showing_detail?.info?.user_has_edited_point_cloud) return true;
    if (ztxIsCapture(d)) return false;
    const files = Array.isArray(d.ready_files) ? (d.ready_files as ReadyFile[]) : [];
    const sog = files.find((f) => f?.kind === 'sog' && f?.status === 'done');
    const sd = d.shooting_detail;
    return !!(
        sog?.user_id ||
        sd?.source_file ||
        (sd?.upload_channel === 'pcadmin' && files.some((f) => f?.kind === 'cply'))
    );
}

/**
 * The model's own rotation in the Zhitianxia viewer (ShowingDetail / modelFileMaintenance: B): the entity's
 * euler is showing_detail.info.modelRotate when it is a finite 3-vector, else [0, 0, user upload ? 180 : 0]
 * (their default for a PLY uploaded by a user, whose data comes in upside down). Their SOG files are stored
 * in that same raw frame, so this rotation is what turns a model upright: e.g. jlg97gxq is [1, 0, 0] and
 * 4l1qyr02 is [0, 0, 180]. Without it an FPV / SuperSplat viewer's own (0, 0, 180) flip of SOG/PLY data
 * leaves upright models upside down (gravity "reversed").
 */
export function ztxModelRotation(model: unknown): ZtxRotation {
    const d = (model ?? {}) as ZtxModelData;
    const rot = ztxEuler(d.showing_detail?.info?.modelRotate);
    if (rot) return rot;
    const files = Array.isArray(d.ready_files) ? (d.ready_files as ReadyFile[]) : [];
    const wr = ztxEuler(files.find((f) => f?.kind === 'sog')?.voxel_params?.world_rotate);
    if (wr) return wr;
    return [0, 0, ztxIsUserUpload(d) ? 180 : 0];
}

function ztxVec3(raw: unknown): [number, number, number] | null {
    if (!Array.isArray(raw) || raw.length < 3) return null;
    const v = raw.slice(0, 3).map((x) => Number(x));
    return v.every(Number.isFinite) ? [v[0], v[1], v[2]] : null;
}

/** Forward (-Z) of a PlayCanvas euler (degrees), the rotation Quat.setFromEulerAngles makes. */
function ztxForward(e: ZtxRotation): [number, number, number] {
    const h = Math.PI / 360;
    const ex = e[0] * h;
    const ey = e[1] * h;
    const ez = e[2] * h;
    const sx = Math.sin(ex);
    const cx = Math.cos(ex);
    const sy = Math.sin(ey);
    const cy = Math.cos(ey);
    const sz = Math.sin(ez);
    const cz = Math.cos(ez);
    const qx = sx * cy * cz - cx * sy * sz;
    const qy = cx * sy * cz + sx * cy * sz;
    const qz = cx * cy * sz - sx * sy * cz;
    const qw = cx * cy * cz + sx * sy * sz;
    // v' = v + w*t + q x t, t = 2 q x v, with v = (0, 0, -1)
    const tx = -2 * qy;
    const ty = 2 * qx;
    return [qw * tx - qz * ty, qw * ty + qz * tx, -1 + qx * ty - qy * tx];
}

interface ZtxCameraJson {
    position?: unknown;
    lookat?: unknown;
    eulerAngles?: unknown;
    fov?: unknown;
}

/**
 * The camera Zhitianxia opens a model with (ShowingDetail / model2 Xo): showing_detail.info.camera
 * (position, with lookat, else eulerAngles, else looking at rotateCenter / [0,0,0]), else the
 * openingCameras entry of the default control type. Coordinates are the world frame after
 * modelRotate (the same frame our renderer puts the scan in), which is why FPV can start the scan
 * where the Zhitianxia viewer opens it instead of at the fixed (0, 1.5, 0) — that point can sit in
 * a scan's walls (8lyp4mzl). rotateCenter / modelPosition shift camera and target as their viewer
 * does. Returns null when the model records no usable camera.
 */
export function ztxDefaultCamera(model: unknown): ZtxCamera | null {
    const d = (model ?? {}) as ZtxModelData;
    const info = d.showing_detail?.info;
    if (!info) return null;
    const oc = info.openingCameras && typeof info.openingCameras === 'object' ? (info.openingCameras as Record<string, unknown>) : {};
    const mode = typeof info.defaultControlType === 'string' ? info.defaultControlType : '';
    const candidates: unknown[] = [info.camera];
    for (const k of [mode, 'fly', 'walk', 'thirdperson', 'orbit']) {
        if (k && oc[k] !== undefined) candidates.push(oc[k]);
    }
    const rc = ztxVec3(info.rotateCenter) ?? [0, 0, 0];
    const mp = ztxVec3(info.modelPosition) ?? [0, 0, 0];
    // their viewer adds r = [0, -2*rotateCenter.y, 0] - modelPosition to position and lookat
    const off: [number, number, number] = [-mp[0], -2 * rc[1] - mp[1], -mp[2]];
    for (const raw of candidates) {
        if (!raw || typeof raw !== 'object') continue;
        const c = raw as ZtxCameraJson;
        const position = ztxVec3(c.position);
        if (!position) continue;
        let target = ztxVec3(c.lookat);
        if (!target) {
            const e = ztxEuler(c.eulerAngles);
            if (e) {
                const f = ztxForward(e);
                target = [position[0] + f[0] * 10, position[1] + f[1] * 10, position[2] + f[2] * 10];
            } else {
                target = ztxVec3(info.rotateCenter) ?? [0, 0, 0];
            }
        }
        if (off[0] !== 0 || off[1] !== 0 || off[2] !== 0) {
            position[0] += off[0];
            position[1] += off[1];
            position[2] += off[2];
            target[0] += off[0];
            target[1] += off[1];
            target[2] += off[2];
        }
        const dist = Math.hypot(target[0] - position[0], target[1] - position[1], target[2] - position[2]);
        if (dist < 1e-6) target = [position[0], position[1], position[2] - 1];
        const fov = Number(c.fov);
        return { position, target, fov: Number.isFinite(fov) && fov > 0 ? fov : 60 };
    }
    return null;
}

/** Resolve a model's SOG load info; decodeCsign is injected (local WASM decoder). */
export async function resolveZtxSog(
    id: string,
    o: { fetchFn?: FetchLike; decodeCsign: DecodeCsign } = { decodeCsign: () => { throw new Error('no decoder'); } },
): Promise<ZtxSogInfo> {
    const zid = String(id ?? '').toLowerCase();
    if (!ZTX_ID_RE.test(zid)) throw new ZtxError('invalid-link', `not a zitianxia id: ${id}`);
    const f = o.fetchFn ?? ((u, i) => fetch(u, i));
    let resp: Response;
    try {
        resp = await f(`${ZTX_API}/api/public/models/${zid}?view_kind=view`, {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
        });
    } catch (e) {
        throw new ZtxError('network', `zitianxia API did not answer for ${zid}: ${String(e)}`);
    }
    if (resp.status === 404) throw new ZtxError('not-found', `zitianxia model ${zid} not found`);
    if (!resp.ok) throw new ZtxError('network', `zitianxia API answered ${resp.status}`);
    let doc: { succ?: boolean; data?: ZtxModelData };
    try {
        doc = await resp.json();
    } catch {
        throw new ZtxError('broken', 'zitianxia API answer is not JSON');
    }
    if (!doc?.succ || !doc?.data) throw new ZtxError('not-found', `zitianxia model ${zid} is not available`);
    const data = doc.data;
    const file = pickZtxSogFile(data.ready_files);
    if (!file?.csign) {
        const kinds = Array.isArray(data.ready_files)
            ? (data.ready_files as ReadyFile[]).map((x) => x?.kind).filter(Boolean).join(', ')
            : 'none';
        throw new ZtxError('unsupported', `zitianxia model ${zid} has no openable SOG (files: ${kinds || 'none'})`);
    }
    let decoded: ZtxCsignPayload;
    try {
        decoded = o.decodeCsign(file.csign);
    } catch (e) {
        throw new ZtxError('broken', `csign decode failed for ${zid}: ${String(e)}`);
    }
    if (!decoded?.u || !decoded?.c) throw new ZtxError('broken', 'csign payload is missing u or c');
    if (typeof decoded.exp === 'number' && decoded.exp <= Math.floor(Date.now() / 1000)) {
        throw new ZtxError('expired', `csign expired for ${zid}`);
    }
    return {
        id: zid,
        name: typeof data.name === 'string' ? data.name : zid,
        url: decoded.u,
        csign: decoded.c,
        exp: decoded.exp,
        size: file.size,
        filename: `${zid}.sog`,
        rotation: ztxModelRotation(data),
        camera: ztxDefaultCamera(data),
    };
}

/** The shareable SOG URL: csign as a query parameter, which OSS accepts as a simple GET (no preflight). */
export function ztxSogUrl(info: ZtxSogInfo): string {
    const u = new URL(info.url);
    u.searchParams.set('csign', info.csign);
    return u.toString();
}

/**
 * Fetch the SOG bytes as a simple GET (csign in the URL, no custom header -> no CORS preflight).
 * referrerPolicy 'no-referrer' is required: OSS's Referer ACL rejects a page's own origin on the CDN.
 */
export async function fetchZtxSog(
    info: ZtxSogInfo,
    o: { fetchFn?: FetchLike; signal?: AbortSignal } = {},
): Promise<ArrayBuffer> {
    const f = o.fetchFn ?? ((u, i) => fetch(u, i));
    let resp: Response;
    try {
        resp = await f(ztxSogUrl(info), {
            referrerPolicy: 'no-referrer',
            cache: 'no-store',
            signal: o.signal,
        });
    } catch (e) {
        throw new ZtxError('network', `SOG download failed: ${String(e)}`);
    }
    if (!resp.ok) throw new ZtxError('network', `SOG download answered ${resp.status}`);
    return resp.arrayBuffer();
}
