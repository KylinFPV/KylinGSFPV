// The course generator off the main thread (train 1, lane tracks, T2; model voxels.worker.ts): it gets its own copy of the
// flown walls' octree, runs freeSpace and generateCourse of @gsfpv/tracks and answers the track. Measured in Node
// (docs/wip/tracks.md, Findings): 0.7-1.4 s a course on Winter Garden, 21.5-23.9 s on 887f27aa, so never on the page's thread.
import { VoxelCollision, FlippedVoxelCollision } from '@gsfpv/collision';
import { COURSE_DEFAULTS, FIT_BUDGET_MS, SMALLEST_DRONE_RADIUS_M, fitCourse, freeAtMargin, freeSpace, generateCourse, goodForGate, planCourse, qualityBounds, qualityMap, sceneUnitM } from '@gsfpv/tracks';
import type { CourseGaps, CourseRequest, PlanStats, PlanStep, ScanKind, SplatDensity } from '@gsfpv/tracks';
import type { TrackFile } from '@shramko/sonic-fpv';
import { FREE_SPACE_MS, courseTryMs, layTries, planStepMs } from './progress';
import { metadataOf } from './grid';
import { loadCheck, problemText } from './load-check';
import type { FitVerdict } from './load-check';
import type { CourseGrid } from './grid';

export type { CourseGrid } from './grid';

export interface CourseJob {
    t: 'generate';
    job: number;
    grid: CourseGrid;
    nodes: Uint32Array;
    leaf: Uint32Array;
    /** the spawn, flown world */
    spawn: [number, number, number];
    seed: number;
    scene: { id: string; version: number };
    /** [s, tx, ty, tz] of the flight now */
    transform: [number, number, number, number];
    created: string;
    /** course4 C4: compose competition elements (tunnel, flat square, cube); the sound mode's job leaves it out */
    elements?: boolean;
    /** course5 Z2 (A3, review CU-7): the flown craft's boundRadius, flown m: the ladder's smallest gate lets it pass */
    craftRadiusM?: number;
    /** lane gen4b B2: the pilot's choice in the dialog (or a 'g2.' link): planCourse lays it. Absent: a 'g1.' link's seed,
     *  laid by the old path below, so old links rebuild the very same course */
    request?: CourseRequest;
    /** lane w1-dialog, Add here: the course shown now; planCourse keeps its gates and splices the asked course into it */
    keep?: TrackFile;
    /** lane w1-forbid: the scan's splat mass map (course/density.ts), for a request with forbid 'mass'; absent: laid without */
    density?: SplatDensity;
}

/** lane gen4b B2: what planCourse said besides the track (the page's hook, the probes, the no-room box) */
export type PlanNote =
    | { readonly ok: true; readonly stats: PlanStats; readonly shrunk: boolean }
    | { readonly ok: false; readonly kind: ScanKind; readonly fitSize: number | null; readonly reason: 'no-room' | 'no-join' | 'not-here' | 'gaps'; readonly gaps?: CourseGaps };

/** T3: prove a course from the server on the pilot's own walls before it is shown. Lane m87-fit: by the editor's rule
 *  (load-check.ts loadCheck): a route course is held to its route; the verdict never hides it (fitShown). */
export interface CheckJob {
    t: 'check';
    job: number;
    grid: CourseGrid;
    nodes: Uint32Array;
    leaf: Uint32Array;
    track: TrackFile;
    transform: [number, number, number, number];
    /** lane m87-fit: the flown craft's boundRadius (a route course's limits, as the editor's checks); null: a 5-inch */
    craftRadiusM: number | null;
}

export type FromCourseWorker =
    /** stage G1-progress: a step starts ('free': the free space; 'lay': one try of the obstacles), with its expected ms */
    | { t: 'progress'; job: number; step: PlanStep; estMs: number }
    | { t: 'track'; job: number; track: TrackFile | null; short?: boolean; proven?: boolean; ms: number; plan?: PlanNote }
    | { t: 'checked'; job: number; verdict: FitVerdict; issues: string[]; ms: number }
    | { t: 'error'; job: number; message: string };

interface WorkerScope {
    onmessage: ((e: MessageEvent<CourseJob | CheckJob>) => void) | null;
    postMessage(m: FromCourseWorker): void;
}
const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
    const m = e.data;
    const t0 = performance.now();
    if (m.t === 'check') {
        try {
            const meta = metadataOf(m.grid, m.nodes.length, m.leaf.length);
            const walls = m.grid.flip ? new FlippedVoxelCollision(meta, m.nodes, m.leaf) : new VoxelCollision(meta, m.nodes, m.leaf);
            const verdict = loadCheck(m.track, walls, m.transform, m.craftRadiusM);
            const issues = verdict.fit === 'touches' ? verdict.problems.slice(0, 4).map(problemText) : [];
            scope.postMessage({ t: 'checked', job: m.job, verdict, issues, ms: Math.round(performance.now() - t0) });
        } catch (err) {
            scope.postMessage({ t: 'error', job: m.job, message: err instanceof Error ? err.message : String(err) });
        }
        return;
    }
    if (m.t !== 'generate') return;
    try {
        const meta = metadataOf(m.grid, m.nodes.length, m.leaf.length);
        const walls = m.grid.flip ? new FlippedVoxelCollision(meta, m.nodes, m.leaf) : new VoxelCollision(meta, m.nodes, m.leaf);
        if (m.request) {
            // gen4 design section 3: the course the pilot asked for (level, spread, the voxels-only view), every step announced
            const res = m.grid.res;
            const a = planCourse(
                { walls, transform: m.transform, spawn: m.spawn, scene: m.scene, created: m.created, craftRadiusM: m.craftRadiusM ?? SMALLEST_DRONE_RADIUS_M, request: m.request, elements: m.elements === true, keep: m.keep ?? null, density: m.density ?? null },
                { onStep: (step, estMs) => scope.postMessage({ t: 'progress', job: m.job, step, estMs: planStepMs(step, estMs, res) }), deadline: { at: t0 + FIT_BUDGET_MS, now: () => performance.now() } }
            );
            const ms = Math.round(performance.now() - t0);
            if (a.ok) scope.postMessage({ t: 'track', job: m.job, track: a.track, ms, plan: { ok: true, stats: a.stats, shrunk: a.shrunk } });
            else scope.postMessage({ t: 'track', job: m.job, track: null, ms, plan: { ok: false, kind: a.kind, fitSize: a.fitSize, reason: a.reason, ...(a.reason === 'gaps' ? { gaps: a.gaps } : {}) } });
            return;
        }
        scope.postMessage({ t: 'progress', job: m.job, step: 'free', estMs: FREE_SPACE_MS });
        // G2: where the scan is good (the dense height band over well-scanned tiles, from these walls): the free space covers
        // the well-scanned extent and the gates go into the band along all of it; no good tile keeps the box around the spawn
        const quality = qualityMap(walls, { unitM: sceneUnitM(m.transform) });
        const box = qualityBounds(quality, m.spawn);
        // course4 C0: a spawn in a closed pocket of a poor scan gets the course in the well-scanned part (the guide leads there)
        const freeOpts = { spawn: m.spawn, bounds: box ?? undefined, goodAt: box ? goodForGate(quality) : undefined, unitM: sceneUnitM(m.transform) };
        const free = freeSpace(walls, freeOpts);
        // G1-progress: every try is announced with its expected time: by the rates of progress.ts before the first, then
        // what the last try took here
        const make = layTries((estMs) => scope.postMessage({ t: 'progress', job: m.job, step: 'lay', estMs }), courseTryMs(m.grid.res, free.volumeM3), () => performance.now(), generateCourse);
        // lane review TR-8: a course under gatesMin is retried with derived seeds; K1.2: then at smaller sizes, and when none
        // reaches gatesMin the one with the most gates is flown (short), never nothing while one gate fits
        const got = fitCourse(free, walls, { seed: m.seed, scene: m.scene, transform: m.transform, created: m.created, quality: box ? quality : undefined, spawn: m.spawn, elements: m.elements === true, craftRadiusM: m.craftRadiusM }, COURSE_DEFAULTS.gatesMin, make, { at: t0 + FIT_BUDGET_MS, now: () => performance.now() }, (marginM) => freeAtMargin(walls, freeOpts, marginM));
        scope.postMessage({ t: 'track', job: m.job, track: got.track, short: got.short, proven: got.proven, ms: Math.round(performance.now() - t0) });
    } catch (err) {
        scope.postMessage({ t: 'error', job: m.job, message: err instanceof Error ? err.message : String(err) });
    }
};
