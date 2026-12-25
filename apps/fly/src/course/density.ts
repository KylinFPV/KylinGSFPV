// Lane w1-forbid S2 (design w1-diag R3, points 2 and 5): the scan's splat mass map on the page. It is read once a scene, in a
// worker (density-worker.ts, from the fixed part of the scan density-read.ts names), and kept for the session: every course of
// the scene, the dialog's, a link's and a room's, is laid on the same map. A course asked with the map (CourseForbid 'mass')
// waits for it with its own progress step; a map that cannot be read lays the course without one, and its link says so ('.n').
import type { CourseAsk, CourseForbid, CourseRequest, DensityFootprint } from '@gsfpv/tracks';
import type { ContentKind } from '@gsfpv/scenes';
import type { SceneDensity } from './density-read';
import type { DensityReply, DensityRequest } from './density-worker';
import type { Step } from './progress';

export type { SceneDensity } from './density-read';

/** ESTIMATE (S2: eb5f51dc level 3, 1.47 M splats: 19.5 s cold in headless Chrome on the lane's PC, 4-7 s from the HTTP cache) */
export const DENSITY_MS = 20_000;
/** ESTIMATE: a read that takes longer is stopped and the course is laid without the map (never a dead end) */
export const DENSITY_LIMIT_MS = 120_000;

/**
 * The filter a course is asked with: a course the pilot asks for now (the dialog, the direct press) is laid with the map; a link's
 * or a room's request keeps the filter its id names (absent: an old link, laid as before, request.ts CourseForbid).
 */
export function askedForbid(named: boolean, ask: CourseAsk): CourseForbid | undefined {
    return named ? ask.forbid : 'mass';
}

/** the request the worker is given once the map is known: asked with the map but none could be read, it is laid as 'none' */
export function withMap(r: CourseRequest, map: SceneDensity | null): CourseRequest {
    return r.forbid === 'mass' && !map ? { ...r, forbid: 'none' } : r;
}

/** the progress steps of a course that waits for the map first */
export function densitySteps(steps: readonly Step[]): Step[] {
    return [{ key: 'density', estMs: DENSITY_MS }, ...steps];
}

/** what the page hook shows of the map (the probes compare `hash` between browsers) */
export interface DensityState {
    readonly state: 'reading' | 'ready' | 'failed';
    readonly hash: string | null;
    readonly level: number | null;
    readonly splats: number | null;
    readonly ms: number | null;
    readonly why: string | null;
}

interface Entry {
    readonly promise: Promise<SceneDensity | null>;
    map: SceneDensity | null;
    state: DensityState['state'];
    why: string | null;
    readonly listeners: Set<(share: number) => void>;
    /** footKey of the walls' footprint the map covers */
    readonly foot: string;
}

/** the footprint as a key: a map read over other walls is not this scan's map */
function footKey(f: DensityFootprint): string {
    return `${f.x0},${f.z0},${f.x1},${f.z1}`;
}

export type MakeWorker = () => Pick<Worker, 'postMessage' | 'terminate'> & { onmessage: ((ev: MessageEvent<DensityReply>) => void) | null; onerror: ((ev: ErrorEvent) => void) | null };
const defaultWorker: MakeWorker = () => new Worker(new URL('./density-worker.ts', import.meta.url), { type: 'module' });

/** the maps of this session, by the scan's content address (a failed read is not kept: the next ask tries again) */
const maps = new Map<string, Entry>();
/** the last failed read of a scan (the hook says why) */
const failures = new Map<string, string>();
/** densityState's why for a compressed PLY scan (no SOG means to read) */
export const NO_MAP_PLY = 'compressed PLY: no density map';

/** the share of the read so far: the files and the splats are 0 to 0.7 of it, the count the rest */
function shareOf(m: Extract<DensityReply, { type: 'progress' }>): number {
    return m.stage === 'count' ? 0.7 + 0.3 * m.share : m.stage === 'splats' ? 0.35 : 0;
}

/**
 * The map of the scan at `contentUrl` over the walls' footprint `footprint` (tracks densityFootprint of the session's walls):
 * read on the first ask, the same promise after it (other walls: read again). `onProgress(share)` follows the read.
 * Resolves null when the map cannot be read (a worker error, no splat content, DENSITY_LIMIT_MS, a compressed PLY scan:
 * the worker reads only the SOG kinds 'meta' and 'lod-meta'; n-scan's ContentKind 'ply' is named 'failed' with why NO_MAP_PLY).
 */
export function sceneDensity(contentUrl: string, kind: ContentKind, footprint: DensityFootprint, onProgress?: (share: number) => void, make: MakeWorker = defaultWorker, limitMs = DENSITY_LIMIT_MS): Promise<SceneDensity | null> {
    if (kind === 'ply' || kind === 'sog') {
        maps.delete(contentUrl);
        failures.set(contentUrl, NO_MAP_PLY);
        return Promise.resolve(null);
    }
    const sog: 'meta' | 'lod-meta' = kind;
    const foot = footKey(footprint);
    const had = maps.get(contentUrl);
    if (had && had.foot === foot) {
        if (onProgress && had.state === 'reading') had.listeners.add(onProgress);
        return had.promise;
    }
    const listeners = new Set<(share: number) => void>(onProgress ? [onProgress] : []);
    let entry: Entry;
    const promise = new Promise<SceneDensity | null>((resolve) => {
        let w: ReturnType<MakeWorker> | null = null;
        const end = (map: SceneDensity | null, why: string | null): void => {
            clearTimeout(timer);
            try { w?.terminate(); } catch { /* ended */ }
            entry.map = map;
            entry.state = map ? 'ready' : 'failed';
            entry.why = why;
            listeners.clear();
            if (!map) { if (maps.get(contentUrl) === entry) maps.delete(contentUrl); failures.set(contentUrl, why ?? 'failed'); } else failures.delete(contentUrl);
            if (why) console.warn('scan density map not read:', why);
            resolve(map);
        };
        const timer = setTimeout(() => end(null, 'time limit'), limitMs);
        try {
            w = make();
        } catch (e) {
            return void queueMicrotask(() => end(null, String((e as Error)?.message ?? e)));
        }
        w.onmessage = (ev) => {
            const m = ev.data;
            if (m.type === 'progress') for (const l of listeners) l(shareOf(m));
            else if (m.type === 'done') end(m.r, null);
            else end(null, m.why);
        };
        w.onerror = (ev) => {
            ev.preventDefault?.();
            end(null, String(ev.message || 'worker error'));
        };
        w.postMessage({ contentUrl, kind: sog, footprint } satisfies DensityRequest);
    });
    entry = { promise, map: null, state: 'reading', why: null, listeners, foot };
    maps.set(contentUrl, entry);
    return promise;
}

/** the map of `contentUrl` over `footprint` when it is read already (a course asked now need not wait), else undefined */
export function densityNow(contentUrl: string, footprint: DensityFootprint): SceneDensity | undefined {
    const e = maps.get(contentUrl);
    return e?.state === 'ready' && e.map && e.foot === footKey(footprint) ? e.map : undefined;
}

/** the hook's view of the map of `contentUrl`; null before it was asked for */
export function densityState(contentUrl: string): DensityState | null {
    const e = maps.get(contentUrl);
    if (!e) { const why = failures.get(contentUrl); return why === undefined ? null : { state: 'failed', hash: null, level: null, splats: null, ms: null, why }; }
    const d = e.map;
    return { state: e.state, hash: d?.hash ?? null, level: d?.level ?? null, splats: d?.density.splats ?? null, ms: d?.ms ?? null, why: e.why };
}

/** tests: forget the session's maps */
export function forgetDensity(): void {
    maps.clear();
    failures.clear();
}
