// Lane w1-forbid S2 (design w1-diag R3, point 2): the splat mass map of the scan on the page, read from one fixed, named part of
// the scan's data, the same in every browser: a streamed scan's LOD level `densityLevel(lod-meta.json)` (the finest at or under
// DENSITY_MAX_SPLATS splats), a single file's whole SOG (meta.json). Never what the renderer has streamed so far. It reads the
// files as the walls' bake reads them (bake.ts wholeFileSystem: whole files, the browser decodes them) and the splats as the bake
// turns them into walls (materializeToDataTable, position + geometric), then counts packages/tracks splat-density.ts over the walls' footprint (densityFootprint of the session's walls). Run in
// density-worker.ts; the page keeps the answer for the session (density.ts).
import { densityHash, densityLevel, splatDensity } from '@gsfpv/tracks';
import type { DensityFootprint, LodMeta, SplatDensity } from '@gsfpv/tracks';
import { wholeFileSystem } from '../bake';

/** the map of a scan and the part of the scan it was read from */
export interface SceneDensity {
    readonly density: SplatDensity;
    /** densityHash: two browsers that read the same splats show the same */
    readonly hash: string;
    /** the LOD level read (null: a single file, read whole) */
    readonly level: number | null;
    readonly ms: number;
}

/** the steps of a read: the files, the splats, the count (the page's progress line shows the share) */
export type DensityStage = 'files' | 'splats' | 'count';

export async function readSceneDensity(contentUrl: string, kind: 'meta' | 'lod-meta', footprint: DensityFootprint, onProgress: (stage: DensityStage, share: number) => void, f: (u: string) => Promise<Response> = fetch): Promise<SceneDensity> {
    const t0 = performance.now();
    onProgress('files', 0);
    const level = kind === 'lod-meta' ? densityLevel((await (await f(contentUrl)).json()) as LodMeta) : null;
    const st = await import('@playcanvas/splat-transform');
    st.WebPCodec.wasmUrl = (await import('@playcanvas/splat-transform/lib/webp.wasm?url')).default;
    const base = contentUrl.slice(0, contentUrl.lastIndexOf('/') + 1);
    const sources = await st.readFile({ filename: contentUrl.slice(base.length), inputFormat: kind === 'lod-meta' ? 'lod' : 'sog', fileSystem: wholeFileSystem(st, base, f) });
    onProgress('splats', 0);
    const src = level !== null ? st.selectLod(sources[0]!, level) : sources[0]!;
    const table = await st.materializeToDataTable(src, st.createChunkDataPool(), new Set(['position', 'geometric']));
    for (const s of sources) await s.close();
    const col = (n: string): Float32Array => table.getColumnByName(n)!.data as Float32Array;
    onProgress('count', 0);
    const density = splatDensity({ x: col('x'), z: col('z'), opacity: col('opacity') }, footprint, (share) => onProgress('count', share));
    return { density, hash: densityHash(density), level, ms: Math.round(performance.now() - t0) };
}
