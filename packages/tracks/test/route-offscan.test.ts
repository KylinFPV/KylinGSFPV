// Lane n-route S5b run 3/4: one test of "outside the scanned territory" (offScan), used by placementStats and by
// layByRoute's placement. The 12-scene audit found Winter Garden beginner (7a475d38) at x0.142 standing gates over the
// roof (audit rule `inside` FAIL): placement had no such test, only placementStats counted it. A gate is off the scan when
// its tile is outside the grid or the footprint, or when its centre is more than two openings over the tile's roofs.
import { describe, expect, it } from 'vitest';
import { offScan, placementStats } from '../src';
import type { ScanAnalysis, TrackFile, Vec3 } from '../src';

/** two 10 m tiles along x: tile 0 scanned with roofs at y 5, tile 1 off the footprint */
function fakeScan(): ScanAnalysis {
    const f = (a: number[]): Float32Array => Float32Array.from(a);
    return {
        kind: 'city', unitM: 1, tileM: 10, x0: 0, z0: 0, nx: 2, nz: 1,
        quality: f([1, 1]), footprint: Uint8Array.from([1, 0]), groundTop: f([0, 0]), roofTop: f([5, NaN]),
        ceiling: f([NaN, NaN]), core: [5, 2, 5], coreRadiusM: 5, extentM: 20,
        measures: {} as ScanAnalysis['measures'],
    } as unknown as ScanAnalysis;
}

describe('offScan', () => {
    const a = fakeScan();
    it('a gate inside the footprint, under or up to two openings over the roofs, is on the scan', () => {
        expect(offScan(a, [5, 3, 5], 1.5)).toBe(false);
        expect(offScan(a, [5, 5 + 2 * 1.5, 5], 1.5)).toBe(false);
    });
    it('more than two openings over the roofs is off the scan (the Winter Garden roof case)', () => {
        expect(offScan(a, [5, 5 + 2 * 1.5 + 0.01, 5], 1.5)).toBe(true);
        expect(offScan(a, [5, 12, 5], 1.5)).toBe(true);
    });
    it('off the footprint or outside the grid is off the scan', () => {
        expect(offScan(a, [15, 1, 5], 1.5)).toBe(true);
        expect(offScan(a, [-1, 1, 5], 1.5)).toBe(true);
        expect(offScan(a, [5, 1, 11], 1.5)).toBe(true);
    });
    it('placementStats counts the same gates as outside', () => {
        const ring = { kind: 'ring', diameter: 1.5, tube: 0.1 };
        const g = (pos: Vec3) => ({ pos, rot: [0, 0, 0, 1], shape: ring });
        const track = { gates: [g([5, 3, 5]), g([5, 12, 5]), g([15, 1, 5])], laps: 1 } as unknown as TrackFile;
        const st = placementStats(track, a, [1, 0, 0, 0] as never);
        expect(st.gates).toBe(3);
        expect(st.outside).toBe(track.gates.filter((x) => offScan(a, x.pos as Vec3, 1.5)).length);
        expect(st.outside).toBe(2);
    });
});
