// Lane w1-forbid (train 5, design w1-diag R3): the splat mass map, where the scan holds splats and where it does not.
//
// Per column of a horizontal grid over the scan's footprint: the sum of the splats' linear opacity whose centre falls in it,
// at every height, summed again over the 3 x 3 cells around. The generator reads it only to FORBID (plan.ts zoneAt): a tile
// under a share of the scan's median mass takes no gate. The voxel roughness (scan.ts quality) is no measure of capture:
// floaters and broken roofs are rough, and on eb5f51dc it ranked the worst captured place best (w1-diag Cause).
//
// The same splats give the same map in every browser and in Node: every step is + - x / and Math.floor/round on the splats in
// their stored order; each splat's opacity is quantized to OPACITY_STEPS integer steps before it is summed (the sums are
// whole numbers, exact in a double), and the logistic of a logit opacity uses expDet below, not the engine's exp (its last bit
// is the engine's own; scripts/check-architecture.mjs forbids it in the generator). Pure: no DOM, no clock, no Math.random. This is the generator's own count: gen-quality's judge
// (tools/bench/src/splat-rank.ts) counts the same thing on its own and neither imports the other.

/** the version of the map's rule; a course link laid with the map names it (request.ts '.m<version>'). 2: the grid covers the
 *  walls' footprint (densityFootprint); version 1 gridded the trimmed splat extent, which missed the walls on 3 of the 6 scans
 *  of gen-quality's full set (s3-calibrate-map1.json) and never shipped */
export const DENSITY_VERSION = 2;
/** cells over the longer side of the footprint (the judge uses 100 over the walls' footprint) ... */
export const DENSITY_CELLS = 128;
/** ... unless a cell would be wider than this (scene units): a long scan gets more cells, ... */
export const DENSITY_CELL_MAX = 3;
/** ... at most this many over the longer side */
export const DENSITY_CELLS_MAX = 512;
/** one splat's linear opacity in whole steps of 1 / OPACITY_STEPS (the byte of a SOG file) */
export const OPACITY_STEPS = 255;
/** the data table's x to the walls' frame: SuperSplat's data is (-x, -y, z) in the scene; gen-quality's frame check measured
 *  it on every scan of its set (2026-11-26: on the walls 0.96 to 1.0 of the opaque splats, 0 to 0.11 the other way) */
export const DATA_X_SIGN = -1;

/** the most splats the map reads: the finest LOD level of a streamed scan at or under it (the levels halve: eb5f51dc level 3 of
 *  1.47 M, 2f1ddf5f level 7 of 2.02 M); a page reads it in a few seconds and about 150 MB */
export const DENSITY_MAX_SPLATS = 2_500_000;

/**
 * The fixed part of a scan the map is read from, the same in every browser and in Node (never 'what has streamed so far'):
 * for a streamed scan (lod-meta.json) the finest level whose count (`counts`, finest first; a meta without them, as 887f27aa,
 * 7a475d38 and 39e63ce9: the sums over its tree's leaves, lodCounts) is at most DENSITY_MAX_SPLATS, else the coarsest.
 * (The coarsest level is no stand-in: on 7a475d38 it holds splats in 12 % of the walls' cells, s3-calibrate-map2.json.)
 * A single file (meta.json): null, the whole file.
 */
export function densityLevel(meta: LodMeta | null): number | null {
    if (!meta || !(Number(meta.lodLevels) > 0) && !meta.counts?.length) return null;
    const counts = meta.counts?.length ? meta.counts : lodCounts(meta.tree);
    const levels = Math.min(counts.length || Infinity, Number(meta.lodLevels) || Infinity);
    const fit = counts.findIndex((n) => n <= DENSITY_MAX_SPLATS);
    return fit >= 0 && fit < levels ? fit : levels - 1;
}

/** the parts of a streamed scan's lod-meta.json the level is chosen from */
export interface LodNode {
    readonly children?: readonly LodNode[];
    /** per level (its number as the key) the leaf's own splats */
    readonly lods?: Readonly<Record<string, { readonly count?: number }>>;
}
export interface LodMeta {
    readonly counts?: readonly number[];
    readonly lodLevels?: number;
    readonly tree?: LodNode;
}

/** the splats of every level (finest first), summed over the tree's leaves; [] without a tree */
export function lodCounts(tree: LodNode | undefined): number[] {
    const sum: number[] = [];
    const stack: LodNode[] = tree ? [tree] : [];
    while (stack.length) {
        const n = stack.pop()!;
        if (n.children?.length) for (const c of n.children) stack.push(c);
        for (const [k, v] of Object.entries(n.lods ?? {})) {
            const l = Number(k);
            if (Number.isInteger(l) && l >= 0) sum[l] = (sum[l] ?? 0) + (Number(v?.count) || 0);
        }
    }
    for (let l = 0; l < sum.length; l++) sum[l] ??= 0;
    return sum;
}

/** the splat columns the map reads, in the data table's frame and order (splat-transform: x, z, opacity) */
export interface SplatColumns {
    readonly x: ArrayLike<number>;
    readonly z: ArrayLike<number>;
    /** logit (as PLY and splat-transform store it) or linear 0..1: read from the column itself */
    readonly opacity: ArrayLike<number>;
}

/** the mass map in the walls' frame (the scene's own units, before the flight's transform) */
export interface SplatDensity {
    readonly version: number;
    /** the corner of cell (0, 0), walls' frame x and z */
    readonly x0: number;
    readonly z0: number;
    /** the side of a cell, scene units */
    readonly cell: number;
    readonly nx: number;
    readonly nz: number;
    /** per cell (row z, then x) the 3 x 3 sum of the quantized opacity, in steps of 1 / OPACITY_STEPS: whole numbers */
    readonly mass: Float64Array;
    /** the median mass of the cells with any mass (a splat in their 3 x 3): the scale gen-quality's judge ranks tiles on */
    readonly median: number;
    readonly splats: number;
}

const LN2 = 0.6931471805599453;

/** e^x by + - x / only (range reduction by ln 2, 14 Taylor terms, the power of two by doubling): bit-equal everywhere */
export function expDet(x: number): number {
    const n = Math.round(x / LN2);
    const r = x - n * LN2;
    let term = 1, sum = 1;
    for (let k = 1; k <= 14; k++) {
        term = (term * r) / k;
        sum += term;
    }
    if (n > 0) for (let i = 0; i < n; i++) sum *= 2;
    else for (let i = 0; i < -n; i++) sum *= 0.5;
    return sum;
}

/** a logit beyond this is fully opaque or clear at OPACITY_STEPS (the logistic of 20 is 1 - 2e-9) */
const LOGIT_MAX = 20;

/** one splat's opacity in whole steps (0..OPACITY_STEPS) */
export function opacitySteps(o: number, logit: boolean): number {
    if (!(o === o)) return 0;
    const lin = logit ? 1 / (1 + expDet(-Math.max(-LOGIT_MAX, Math.min(LOGIT_MAX, o)))) : Math.max(0, Math.min(1, o));
    return Math.round(lin * OPACITY_STEPS);
}

/** the rectangle the map covers, in the walls' frame (scene units): the walls' own horizontal span */
export interface DensityFootprint {
    readonly x0: number;
    readonly z0: number;
    readonly x1: number;
    readonly z1: number;
}

/** the fields of a voxel grid the footprint needs (a VoxelCollision has them) */
export interface DensityWalls {
    readonly flipXY: boolean;
    readonly gridMinX: number;
    readonly gridMinZ: number;
    readonly voxelResolution: number;
    readonly numVoxelsX: number;
    readonly numVoxelsZ: number;
}

/** the walls' horizontal span exactly as scan.ts analyzeScan frames its tiles (whole 4-voxel blocks; a legacy grid stores x
 *  negated), with no trim: every tile the generator can lay a gate on lies on the map */
export function densityFootprint(w: DensityWalls): DensityFootprint {
    const blockM = 4 * w.voxelResolution;
    const sx = Math.ceil(w.numVoxelsX / 4) * blockM, sz = Math.ceil(w.numVoxelsZ / 4) * blockM;
    const x0 = (w.flipXY ? -(w.gridMinX + sx) : w.gridMinX) + 0; // + 0: never -0
    return { x0, z0: w.gridMinZ, x1: x0 + sx, z1: w.gridMinZ + sz };
}

/** the side of a cell over a footprint: DENSITY_CELLS over the longer side, at most DENSITY_CELL_MAX wide unless that needs
 *  more than DENSITY_CELLS_MAX cells */
export function densityCell(f: DensityFootprint): number {
    const span = Math.max(f.x1 - f.x0, f.z1 - f.z0, 1e-6);
    return Math.max(span / DENSITY_CELLS_MAX, Math.min(span / DENSITY_CELLS, DENSITY_CELL_MAX));
}

/** the map of a scan's splats over the walls' footprint `f` (densityFootprint); splats outside it are not counted;
 *  `onProgress(share)` is called about every million splats (a worker posts it on) */
export function splatDensity(cols: SplatColumns, f: DensityFootprint, onProgress?: (share: number) => void): SplatDensity {
    const n = Math.min(cols.x.length, cols.z.length, cols.opacity.length);
    let logit = false;
    for (let i = 0; i < n && !logit; i++) {
        const o = cols.opacity[i]!;
        if (o < 0 || o > 1) logit = true;
    }
    const xa = f.x0, za = f.z0;
    const cell = densityCell(f);
    const nx = Math.max(1, Math.ceil((f.x1 - f.x0) / cell - 1e-9)), nz = Math.max(1, Math.ceil((f.z1 - f.z0) / cell - 1e-9));
    const raw = new Float64Array(nx * nz);
    const step = 1 << 20;
    for (let i = 0; i < n; i++) {
        if (onProgress && i % step === 0) onProgress(i / n);
        const tx = Math.floor((DATA_X_SIGN * cols.x[i]! - xa) / cell), tz = Math.floor((cols.z[i]! - za) / cell);
        if (tx < 0 || tz < 0 || tx >= nx || tz >= nz) continue;
        raw[tz * nx + tx] += opacitySteps(cols.opacity[i]!, logit);
    }
    const mass = new Float64Array(nx * nz);
    for (let tz = 0; tz < nz; tz++)
        for (let tx = 0; tx < nx; tx++) {
            let m = 0;
            for (let dz = -1; dz <= 1; dz++)
                for (let dx = -1; dx <= 1; dx++) {
                    const u = tx + dx, v = tz + dz;
                    if (u >= 0 && v >= 0 && u < nx && v < nz) m += raw[v * nx + u]!;
                }
            mass[tz * nx + tx] = m;
        }
    const filled: number[] = [];
    for (let t = 0; t < nx * nz; t++) if (mass[t]! > 0) filled.push(mass[t]!);
    filled.sort((p, q) => p - q);
    onProgress?.(1);
    return { version: DENSITY_VERSION, x0: xa, z0: za, cell, nx, nz, mass, median: filled[Math.floor(filled.length / 2)] ?? 0, splats: n };
}

/** the mass at a point of the walls' frame (x, z); 0 off the map */
export function massAt(d: SplatDensity, x: number, z: number): number {
    const tx = Math.floor((x - d.x0) / d.cell), tz = Math.floor((z - d.z0) / d.cell);
    return tx < 0 || tz < 0 || tx >= d.nx || tz >= d.nz ? 0 : d.mass[tz * d.nx + tx]!;
}

/** FNV-1a 32 of the map (its grid and every cell): two browsers that read the same splats print the same hash */
export function densityHash(d: SplatDensity): string {
    let h = 0x811c9dc5;
    const add = (s: string): void => {
        for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    };
    add(`${d.version}|${d.x0}|${d.z0}|${d.cell}|${d.nx}|${d.nz}|${d.median}|`);
    for (let t = 0; t < d.mass.length; t++) add(`${d.mass[t]},`);
    return `${d.version}:${h.toString(16).padStart(8, '0')}`;
}

/** the map as plain JSON (a cache file, a test fixture) and back */
export function densityToJson(d: SplatDensity): object {
    return { ...d, mass: Array.from(d.mass) };
}
export function densityFromJson(j: { version: number; x0: number; z0: number; cell: number; nx: number; nz: number; mass: readonly number[]; median: number; splats: number }): SplatDensity {
    return { ...j, mass: Float64Array.from(j.mass) };
}
