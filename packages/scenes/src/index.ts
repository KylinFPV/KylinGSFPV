// Scenes: parse a SuperSplat link, load everything straight from the public CDN (never through
// our server), cache collision/settings with ETag revalidation, keep history and favourites
// in the browser only, with the version folder of each republished scene.
import * as lib from './library';
import { DEFAULT_FILTER } from './library';
import type { LibraryEntry, SceneFilter, SceneLibraryData } from './library';
import { SCENE_ID_RE, parseSceneLink } from './link';
import { contentOrder } from './content';
import type { ContentKind, ContentSeen as Seen, SceneContent } from './content';

export const CDN = 'https://d28zzqy0iyovbz.cloudfront.net';
/** Posters live in their own bucket, in the same v<N> folder as the scene. */
const POSTERS = 'https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat';

/** Scene ids: 6..32 hex digits (link.ts). */
const ID_RE = SCENE_ID_RE;

/**
 * Why a scene does not open. The scene picker (apps/fly ui/scenes.ts showError) shows each code as the
 * fly locale's `error.<code>` in every language, except 'unsupported' (scenes.unsupported); a test holds
 * every code to that. The technical reason stays in the error's message (the test hook's error, a bug
 * report's details), never on screen.
 * 'unsupported': the scene exists, but in a format the simulator cannot open yet (GSAF, SuperSplat's animated
 * scans: UNSUPPORTED_FILES); the message names the format.
 * 'broken': the scene's content files arrived, but none is a scan the engine can open (a damaged
 * lod-meta.json and nothing to fall back to).
 */
export const SCENE_ERROR_CODES = ['invalid-link', 'not-found', 'network', 'blocked', 'unsupported', 'broken'] as const;
export type SceneErrorCode = (typeof SCENE_ERROR_CODES)[number];

export class SceneError extends Error {
    code: SceneErrorCode;
    constructor(code: SceneErrorCode, message: string) {
        super(message);
        this.code = code;
        this.name = 'SceneError';
    }
}

/** One content file of scene.content that did not open (the session's loadContent tries them in order). */
export interface ContentAttempt {
    url: string;
    /** the technical reason (the renderer's error message) */
    error: string;
    /** the CDN confirmed the file before it was tried (SceneContent.verified) */
    verified: boolean;
    /** the file arrived but is not a scan the engine can open (render-pc BrokenFileError), not a network failure */
    broken: boolean;
    /** what the renderer threw */
    e: unknown;
}

/**
 * The error for a scene none of whose content files opened, in this order: nothing to try is
 * 'not-found'; every file arrived damaged is 'broken'; a file whose lookup never answered makes it
 * 'network'; otherwise the first file's own error (an engine failure: the picker's generic text).
 */
export function noContentError(id: string, failures: readonly ContentAttempt[]): unknown {
    const first = failures[0];
    if (!first) return new SceneError('not-found', `scene ${id}: no content file to open`);
    if (failures.every((x) => x.broken)) return new SceneError('broken', `scene ${id}: no content file the engine can open (${failures.map((x) => `${x.url}: ${x.error}`).join('; ')})`);
    if (failures.some((x) => !x.verified)) return new SceneError('network', `scene ${id}: the scan could not be read (${first.error})`);
    return first.e;
}

/**
 * Accepts: https://superspl.at/scene/<id>, https://superspl.at/s?id=<id>, or a bare id.
 * Returns the lower-case id or null. The link's drawing parameters (budget, stochastic): parseSceneLink.
 */
export function parseSceneInput(raw: string): string | null {
    return parseSceneLink(raw)?.id ?? null;
}

export interface SceneCamera {
    position: [number, number, number];
    target: [number, number, number];
    fov: number;
}

export interface ResolvedScene {
    id: string;
    /** the v<N> folder the files come from: SuperSplat bumps it on every republish */
    version: number;
    settings: Record<string, unknown>;
    camera: SceneCamera | null;
    /** the file to open first: content[0] (content.ts: levels of detail first) */
    contentUrl: string;
    contentKind: ContentKind;
    /** every file to try, best first (content.ts contentOrder); the session opens the first that works */
    content: SceneContent[];
    collisionUrl: string | null;
    background: number[] | undefined;
    /** Published equirectangular skybox, if supported. */
    skyboxUrl?: string;
    tonemapping: string | undefined;
    /**
     * The scan's own model rotation (euler degrees, PlayCanvas XYZ order): the orientation the provider
     * publishes for this file, e.g. a Zhitianxia model's modelRotate. Absent: the renderer's default
     * (0, 0, 180) flip that SOG/PLY scans are stored with.
     */
    rotation?: readonly [number, number, number];
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE = 'gsfpv-scenes-v1';

/**
 * GET with Cache Storage + If-None-Match revalidation (S3 sends no-cache but exposes ETag).
 * Falls back to a plain fetch where Cache Storage is unavailable.
 */
export async function cachedFetch(url: string, f: FetchLike = fetch): Promise<Response> {
    let cache: Cache | null = null;
    try {
        cache = typeof caches !== 'undefined' ? await caches.open(CACHE) : null;
    } catch {
        cache = null;
    }
    const hit = cache ? await cache.match(url) : undefined;
    const etag = hit?.headers.get('etag');
    let r: Response;
    try {
        r = await f(url, etag ? { headers: { 'If-None-Match': etag } } : undefined);
    } catch (e) {
        if (hit) return hit;
        throw new SceneError('network', `network error loading ${url}: ${String(e)}`);
    }
    if (r.status === 304 && hit) return hit;
    if (r.ok && cache) {
        try { await cache.put(url, r.clone()); } catch { /* quota / opaque */ }
    }
    return r;
}

function num3(v: unknown): [number, number, number] | null {
    return Array.isArray(v) && v.length >= 3 && v.every((x) => typeof x === 'number') ? [v[0], v[1], v[2]] : null;
}

/** SuperSplat v2 background.skyboxUrl, or the box projection of the proposed skybox object.
 * Relative assets are resolved beside the versioned settings.json; dome needs a different renderer.
 * https://github.com/playcanvas/supersplat-viewer/blob/main/docs/api.md
 * https://github.com/playcanvas/supersplat-viewer/pull/143/files
 */
export function readSceneSkybox(settings: Record<string, unknown>, settingsUrl: string): string | undefined {
    const bg = settings.background as { skyboxUrl?: unknown; skybox?: unknown } | null | undefined;
    if (!bg || typeof bg !== 'object') return;
    let raw = bg.skyboxUrl;
    if (bg.skybox !== undefined && bg.skybox !== null) {
        if (typeof bg.skybox !== 'object') return;
        const box = bg.skybox as { url?: unknown; projection?: unknown };
        if (box.projection !== undefined && box.projection !== 'box') return;
        raw = box.url;
    }
    if (typeof raw !== 'string' || !raw.trim()) return;
    try {
        const url = new URL(raw.trim(), settingsUrl);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* invalid metadata: use the default */ }
}

/** Read the initial camera from a SuperSplat settings.json (v2 cameras[0].initial or v1 camera). */
export function readSceneCamera(settings: Record<string, unknown>): SceneCamera | null {
    // settings v2: cameras[0].initial; v1: camera
    const cams = settings.cameras as Array<{ initial?: Record<string, unknown> }> | undefined;
    const c = (cams?.[0]?.initial ?? settings.camera) as Record<string, unknown> | undefined;
    if (!c) return null;
    const position = num3(c.position);
    const target = num3(c.target);
    if (!position || !target) return null;
    return { position, target, fov: typeof c.fov === 'number' ? c.fov : 90 };
}

// What one lookup learned (content.ts ContentSeen). S3 behind the CDN answers 403 alike for a missing file, a
// deleted old version and a private scene, so 403/404 is "no"; a 5xx, a 429 or no answer at all is "unknown".

function seen(status: number): Seen {
    if (status >= 200 && status < 300) return 'yes';
    return status === 403 || status === 404 ? 'no' : 'unknown';
}

/** Two tries: one dropped request must not read as "no walls" or "does not exist". */
async function twice<T extends { seen: Seen }>(attempt: () => Promise<T>, silent: T): Promise<T> {
    let last = silent;
    for (let i = 0; i < 2; i++) {
        try {
            last = await attempt();
            if (last.seen !== 'unknown') return last;
        } catch {
            last = silent;
        }
    }
    return last;
}

async function exists(url: string, f: FetchLike): Promise<Seen> {
    // HEAD, not a ranged GET: 360 of the 2,934 streamed scenes store lod-meta.json gzip/br-encoded, and
    // one byte of such a stream makes Chrome fail the whole fetch (ERR_CONTENT_DECODING_FAILED), so those
    // scenes read as "no content". HEAD is CORS-safelisted; the CDN answers it with the same 200/403 and ACAO *.
    const x = await twice(async () => ({ seen: seen((await f(url, { method: 'HEAD' })).status) }), { seen: 'unknown' as Seen });
    return x.seen;
}

/**
 * SuperSplat keeps a scene under <id>/v<N>/ and bumps N on every republish; the current folder is the
 * highest one. The API that names N answers only superspl.at (CORS), so the CDN is asked window by
 * window. Old folders are usually deleted, not always: 18 of the 830 republished public scenes kept
 * some, at most 3 versions below the current one and never above it. So the search stops once the
 * highest folder found has CLEAR empty versions above it. Census of all 15,836 public scenes on
 * 2026-09-25: 94.8% v1, 99.5% v4 or lower, the highest v28. A scene that is not there costs 64 small 403s.
 */
export const VERSION_WINDOWS: ReadonlyArray<readonly [number, number]> = [[1, 5], [6, 12], [13, 32], [33, 64]];
const CLEAR = 4;

type Probe = { v: number; seen: Seen; r?: Response };

function probeSettings(id: string, v: number, f: FetchLike): Promise<Probe> {
    return twice(async () => {
        const r = await cachedFetch(`${CDN}/${id}/v${v}/settings.json`, f);
        const s = seen(r.status);
        return s === 'yes' ? { v, seen: s, r } : { v, seen: s };
    }, { v, seen: 'unknown' });
}

/** The current version and its settings; `onFound` hears each new best so its files can be asked early. */
async function findVersion(id: string, f: FetchLike, onFound: (v: number) => void): Promise<{ v: number; r: Response }> {
    let best: { v: number; r: Response } | null = null;
    let unsure = false;
    for (const [lo, hi] of VERSION_WINDOWS) {
        const vs = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
        for (const p of await Promise.all(vs.map((v) => probeSettings(id, v, f)))) {
            if (p.r) best = { v: p.v, r: p.r }; // ascending: the last hit is the highest
            else if (p.seen === 'unknown') unsure = true;
        }
        // a version that stayed silent above the best one is taken as absent: an older edit of the
        // scene (it takes a leftover folder AND a failed request) beats refusing a scene that loads
        if (best) {
            onFound(best.v);
            if (hi - best.v >= CLEAR) return best;
        }
    }
    if (best) return best;
    if (unsure) throw new SceneError('network', `scene ${id}: the CDN did not answer for every version`);
    throw new SceneError('not-found', `scene ${id} not found`);
}

/**
 * Files SuperSplat publishes that no PlayCanvas engine reads (up to 2.25.0-beta.10, 2026-11-20): a folder
 * holding one of them and none of CONTENT_FILES is 'unsupported' with the format's name, not 'not-found'.
 * GSAF: SuperSplat's animated (4D) scans, `scene.gsaf`, API format 'gsaf' (superspl.ts UNSUPPORTED_FORMATS).
 */
export const UNSUPPORTED_FILES: ReadonlyArray<{ readonly file: string; readonly format: string }> = [
    { file: 'scene.gsaf', format: 'GSAF' }
];

export async function resolveScene(id: string, f: FetchLike = fetch, blocked: string[] = []): Promise<ResolvedScene> {
    if (!ID_RE.test(id)) throw new SceneError('invalid-link', `not a scene id: ${id}`);
    if (blocked.includes(id)) throw new SceneError('blocked', `scene ${id} was taken down on request`);
    const files = (v: number) => {
        const dir = `${CDN}/${id}/v${v}`;
        return {
            lod: `${dir}/lod-meta.json`,
            meta: `${dir}/meta.json`,
            ply: `${dir}/scene.compressed.ply`,
            // walls from the CDN, not S3: the same objects (ETag, sha256) with the same CORS and 304s,
            // 0.2-0.6 s for 15-19 MB where S3 took up to 19 s
            walls: `${dir}/scene.voxel.json`
        };
    };
    // what a folder holds does not depend on the search: ask v1 (95% of scenes) at once and any other
    // version the moment it is found. lod-meta and meta together: 62% of scenes are meta-only.
    const asked = new Map<number, Promise<[Seen, Seen, Seen]>>();
    const ask = (v: number): Promise<[Seen, Seen, Seen]> => {
        let p = asked.get(v);
        if (!p) {
            const at = files(v);
            p = Promise.all([exists(at.lod, f), exists(at.meta, f), exists(at.walls, f)]);
            asked.set(v, p);
        }
        return p;
    };
    void ask(1);
    const { v, r } = await findVersion(id, f, (found) => { void ask(found); });
    const at = files(v);
    const [lod, meta, walls] = await ask(v);
    // levels of detail first; a file whose lookup did not answer is still tried before the next one
    let content = contentOrder(`${CDN}/${id}/v${v}`, { 'lod-meta': lod, meta });
    if (content.length === 0) {
        if (lod === 'unknown' || meta === 'unknown') throw new SceneError('network', `scene ${id} v${v}: the CDN did not say which format it is`);
        // 2025 uploads (19% of the catalogue in 2026-09): one compressed PLY, which the engine parses
        content = contentOrder(`${CDN}/${id}/v${v}`, { ply: await exists(at.ply, f) });
    }
    if (content.length === 0) {
        // a folder with a file of a format the engine does not read is that format, not a missing scene
        for (const u of UNSUPPORTED_FILES) {
            const there = await exists(`${CDN}/${id}/v${v}/${u.file}`, f);
            if (there === 'yes') throw new SceneError('unsupported', `scene ${id} v${v} is ${u.format} (${u.file}), a format the engine does not read`);
            if (there === 'unknown') throw new SceneError('network', `scene ${id} v${v}: the CDN did not say whether ${u.file} is there`);
        }
        throw new SceneError('not-found', `scene ${id} v${v} has no splat content on the CDN`);
    }
    const settings = (await r.json()) as Record<string, unknown>;
    rememberVersion(id, v);
    const bg = (settings.background as { color?: number[] } | undefined)?.color;
    const skyboxUrl = readSceneSkybox(settings, `${CDN}/${id}/v${v}/settings.json`);
    return {
        id,
        version: v,
        settings,
        camera: readSceneCamera(settings),
        contentUrl: content[0].url,
        contentKind: content[0].kind,
        content,
        // "unknown" is worth a try: the walls loader reads a 403 as "no walls" and a real failure as one
        collisionUrl: walls === 'no' ? null : at.walls,
        background: bg,
        skyboxUrl,
        tonemapping: typeof settings.tonemapping === 'string' ? settings.tonemapping : undefined
    };
}

/** Poster image of a scene; it sits in the scene's current v<N> folder like the splats. */
export function posterUrl(id: string, size: 'm' | 'l' | 'xl' = 'm', version: number = knownVersion(id)): string {
    return `${POSTERS}/${id}/v${version}/${size}.webp`;
}

// ---------------- history, favourites, filter (browser storage, try/catch) ----------------

/** A history row as the picker reads it (a LibraryEntry has these and more). */
export interface HistoryEntry {
    id: string;
    title?: string;
    lastFlown: number;
    flights: number;
    hasCollision: boolean | null;
}

const KEY_HISTORY = 'gsfpv.history.v1';
const KEY_FAV = 'gsfpv.favourites.v1'; // gitleaks:allow (a localStorage key name, not a secret)
const KEY_FILTER = 'gsfpv.filter.v1';

function readJson<T>(key: string, fallback: T): T {
    try {
        const s = localStorage.getItem(key);
        return s ? (JSON.parse(s) as T) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key: string, v: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(v));
    } catch {
        /* private mode / quota */
    }
}

/**
 * Where the library lives (E.1). The page puts it in its preferences store (the collection
 * `sceneLibrary`, app/prefs.ts) with useLibraryStore; until then (and in a page without the store)
 * it is v0.2's own keys, so nothing a pilot had is lost.
 */
export interface LibraryStore {
    read(): SceneLibraryData;
    write(d: SceneLibraryData): void;
}

/** v0.2's keys: history, favourites and filter each under its own localStorage key. */
export const legacyLibraryStore: LibraryStore = {
    read() {
        const hist = readJson<unknown>(KEY_HISTORY, []);
        const favs = readJson<unknown>(KEY_FAV, []);
        const history: LibraryEntry[] = (Array.isArray(hist) ? hist : [])
            .filter((e): e is HistoryEntry => !!e && typeof (e as HistoryEntry).id === 'string')
            .map((e) => ({ version: 1, airtimeS: 0, ...e, lastFlown: Number(e.lastFlown) || 0, flights: Number(e.flights) || 0, hasCollision: e.hasCollision ?? null }));
        const favourites = (Array.isArray(favs) ? favs : []).filter((x): x is string => typeof x === 'string');
        return { v: 1, history, favourites, filter: { ...DEFAULT_FILTER, ...readJson<Partial<SceneFilter>>(KEY_FILTER, {}) }, versions: {} };
    },
    write(d) {
        writeJson(KEY_HISTORY, d.history);
        writeJson(KEY_FAV, d.favourites);
        writeJson(KEY_FILTER, d.filter);
    }
};

let libraryStore: LibraryStore = legacyLibraryStore;

/** The page's library from now on (app/prefs.ts: the prefs collection). */
export function useLibraryStore(s: LibraryStore): void {
    libraryStore = s;
}

/** The whole library now (a copy). */
export function getLibrary(): SceneLibraryData {
    return libraryStore.read();
}

function updateLibrary(fn: (d: SceneLibraryData) => SceneLibraryData): void {
    libraryStore.write(fn(libraryStore.read()));
}

/** The scenes opened here, newest first (a scene starred but never opened is not in it). */
export function getHistory(): HistoryEntry[] {
    return lib.opened(libraryStore.read());
}

export function recordOpen(id: string, hasCollision: boolean | null, title?: string, version = 1): void {
    updateLibrary((d) => lib.recordOpen(d, { id, version, title, hasCollision }, Date.now()));
}

export function recordFlight(id: string, airtimeS = 0): void {
    updateLibrary((d) => lib.recordFlight(d, id, airtimeS));
}

/** A scene that failed to load (the rotation skips it for a day). */
export function recordFailure(id: string, code: string): void {
    updateLibrary((d) => lib.recordFailure(d, id, code, Date.now()));
}

const KEY_VERSIONS = 'gsfpv.versions.v1';
const MAX_VERSIONS = 200;

function readVersions(): Array<[string, number]> {
    const all = readJson<unknown>(KEY_VERSIONS, []);
    return Array.isArray(all) ? all.filter((e): e is [string, number] => Array.isArray(e) && typeof e[0] === 'string' && Number.isInteger(e[1])) : [];
}

/** The v<N> folder a scene was last resolved to here; 1 for the 95% never republished. */
export function knownVersion(id: string): number {
    const v = readVersions().find((e) => e[0] === id)?.[1] ?? 1;
    return v > 1 ? v : 1;
}

/** Only republished scenes get an entry, newest first, so recent and favourite posters find their folder. */
function rememberVersion(id: string, v: number): void {
    if (knownVersion(id) === v) return;
    const rest = readVersions().filter((e) => e[0] !== id);
    writeJson(KEY_VERSIONS, (v > 1 ? [[id, v], ...rest] : rest).slice(0, MAX_VERSIONS));
}

export function getFavourites(): string[] {
    return libraryStore.read().favourites;
}

/**
 * Star or unstar a scene; true when it is starred now. `meta`: what the caller knows of it (title,
 * walls, the SuperSplat version), kept with the favourite so the Favourites tab and the rotation
 * know a scene never opened here (library.ts toggleFavourite).
 */
export function toggleFavourite(id: string, meta?: lib.FavouriteMeta): boolean {
    let on = false;
    updateLibrary((d) => {
        const r = lib.toggleFavourite(d, id, meta);
        on = r.on;
        return r.data;
    });
    return on;
}

/**
 * Keep the title, author and licence a listing showed for a scene (the picker's SuperSplat tab, when
 * the pilot picks a card): a flight over a scan outside the catalogue credits its author with them.
 */
export function rememberSceneFacts(id: string, f: lib.SceneFacts): void {
    updateLibrary((d) => lib.rememberFacts(d, id, f));
}

/** What the library knows of a scene's title, author and licence; empty when nothing. */
export function sceneFacts(id: string): lib.SceneFacts {
    return lib.factsOf(libraryStore.read(), id);
}

export function getFilter(): SceneFilter {
    return { ...DEFAULT_FILTER, ...libraryStore.read().filter };
}

export function setFilter(f: SceneFilter): void {
    updateLibrary((d) => ({ ...d, filter: { ...f } }));
}

/** Spawn heading (deg, right-turn positive, 0 = -z) from the authored camera. */
export function headingFromCamera(c: SceneCamera): number {
    const fx = c.target[0] - c.position[0];
    const fz = c.target[2] - c.position[2];
    return (Math.atan2(fx, -fz) * 180) / Math.PI;
}

// SuperSplat catalogue (the list superspl.at shows, through our caching proxy): see superspl.ts
export * from './superspl';
// Zhitianxia model id -> SOG resolution: see zhitianxia.ts
export * from './zhitianxia';
export * from './rotation';
export * from './tour';
export * from './catalog';
export * from './link';
export * from './shared-settings';
export * from './facts';
export * from './content';
export * as library from './library';
export { DEFAULT_FILTER, HISTORY_CAP, TAB_FILTERS, emptyLibrary, mergeLibraries, lastScene, failedRecently, pickerList, pickerEmpty, tabCandidates, filterCandidates, favouriteEntries, tabObeys } from './library';
export type { SceneFilter, LibraryEntry, SceneLibraryData, FavouriteMeta, PickerRow, PickerCandidate, PickerList, CuratedCard, PickerTabId, FilterKey, SceneFacts } from './library';
