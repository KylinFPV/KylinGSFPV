// Lane w1-forbid S2: the splat mass map read off the page's main thread (density-read.ts). One worker a read: terminating it is
// the only way to stop splat-transform, and it frees the splats at once (about 150 MB at DENSITY_MAX_SPLATS).
import type { DensityFootprint } from '@gsfpv/tracks';
import { readSceneDensity } from './density-read';
import type { DensityStage, SceneDensity } from './density-read';

export interface DensityRequest { contentUrl: string; kind: 'meta' | 'lod-meta'; footprint: DensityFootprint }
export type DensityReply =
    | { type: 'progress'; stage: DensityStage; share: number }
    | { type: 'done'; r: SceneDensity }
    | { type: 'error'; why: string };

interface WorkerScope { postMessage(m: DensityReply, transfer?: Transferable[]): void; onmessage: ((ev: MessageEvent<DensityRequest>) => void) | null }
const scope = globalThis as unknown as WorkerScope;

scope.onmessage = (ev) => {
    const { contentUrl, kind, footprint } = ev.data;
    readSceneDensity(contentUrl, kind, footprint, (stage, share) => scope.postMessage({ type: 'progress', stage, share })).then(
        (r) => scope.postMessage({ type: 'done', r }, [r.density.mass.buffer]),
        (e: unknown) => scope.postMessage({ type: 'error', why: String((e as Error)?.message ?? e).slice(0, 200) })
    );
};
