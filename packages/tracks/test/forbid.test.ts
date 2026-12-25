// Lane w1-forbid (design w1-diag R3): the splat mass map (splat-density.ts) only forbids. On eb5f51dc the voxel roughness
// ranked the worst captured field best and drew courses there; the map, read from the splats, keeps every gate off the
// thin fringe at every level and spread, and an anchor in the fringe starts the course at the nearest allowed tile.
// Negative control: on the base there is no splat-density module and no PlanInput.density (the gates stand where the
// roughness pulls them: in the fringe).
import { describe, expect, it } from 'vitest';
import { FORBID_SHARE, shareStepAt, addedLinkId, courseAnchor, allowedTiles, analyzeScan, anchorOf, courseLinkId, densityFromJson, densityHash, densityToJson, expDet, massAt, opacitySteps, parseCourseLink, planCourse, scanTile, splatDensity } from '../src';
import type { CourseLevel, CourseRequest, CourseSpread, PlanInput, SplatDensity, Vec3, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { analyticCollision } from '@gsfpv/collision';
import { densityFootprint, densityLevel, lodCounts } from '../src';
import { FRINGE_SPAWN, fringeField, fringeSplats, gatesHash } from './scan-worlds';

const WHOOP_R = 0.0425;
/** the map covers the fringe world's walls (densityFootprint, the frame of analyzeScan) */
const FP = densityFootprint(fringeField());
const input = (walls: VoxelCollision, request: CourseRequest, density: SplatDensity | null): PlanInput => ({
    walls, transform: IDENTITY, spawn: [0, 1, 0], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, density
});

describe('splat-density: the mass map', () => {
    const cols = fringeSplats();
    const d = splatDensity(cols, FP);

    it('expDet is e^x to 1e-14 (by + - x / only) and opacitySteps quantizes logit and linear alike', () => {
        for (const v of [-20, -7.3, -1, -0.1, 0, 0.4, 2, 9.9, 20]) expect(Math.abs(expDet(v) / Math.exp(v) - 1)).toBeLessThan(1e-14);
        expect(opacitySteps(0, true)).toBe(128);
        expect(opacitySteps(2, true)).toBe(Math.round(255 / (1 + Math.exp(-2))));
        expect(opacitySteps(0.5, false)).toBe(128);
        expect(opacitySteps(NaN, true)).toBe(0);
    });

    it('the map: whole numbers, the dense part over the median, the fringe under the share, the same hash from a copy', () => {
        for (const m of d.mass) expect(Number.isInteger(m)).toBe(true);
        expect(massAt(d, 20, 20)).toBeGreaterThanOrEqual(d.median);
        expect(massAt(d, 85, 85)).toBeLessThan(FORBID_SHARE * d.median);
        expect(massAt(d, 1e6, 0)).toBe(0);
        const again = splatDensity({ x: Float32Array.from(cols.x), z: Float32Array.from(cols.z), opacity: Float32Array.from(cols.opacity) }, FP);
        expect(densityHash(again)).toBe(densityHash(d));
        expect(densityHash(densityFromJson(JSON.parse(JSON.stringify(densityToJson(d)))))).toBe(densityHash(d));
        // a linear column of the same opacities gives the same map
        const lin = splatDensity({ ...cols, opacity: (cols.opacity as number[]).map((o) => 1 / (1 + Math.exp(-o))) }, FP);
        expect(densityHash(lin)).toBe(densityHash(d));
        // one splat more in the fringe changes it
        const more = splatDensity({ x: [...(cols.x as number[]), -90], z: [...(cols.z as number[]), 90], opacity: [...(cols.opacity as number[]), 3] }, FP);
        expect(densityHash(more)).not.toBe(densityHash(d));
    });

    it('the level: the finest at or under DENSITY_MAX_SPLATS, from counts or, without them, from the tree (never the coarsest by default)', () => {
        const leaf = (n0: number): object => ({ lods: { 0: { count: n0 }, 1: { count: n0 / 2 }, 2: { count: n0 / 4 }, 3: { count: n0 / 8 } } });
        // 7a475d38's shape: no counts, every leaf holds every level
        const tree = { children: [{ children: [leaf(4_000_000), leaf(4_000_000)] }, leaf(8_000_000)] };
        expect(lodCounts(tree)).toEqual([16_000_000, 8_000_000, 4_000_000, 2_000_000]);
        expect(densityLevel({ lodLevels: 4, tree })).toBe(3);
        expect(densityLevel({ lodLevels: 4, tree: { children: [leaf(3_000_000)] } })).toBe(1);
        expect(densityLevel({ lodLevels: 8, counts: [11748234, 5874118, 2937061, 1468531, 734266] })).toBe(3);
        expect(densityLevel({ lodLevels: 3 })).toBe(2);
        expect(densityLevel({ lodLevels: 2, counts: [9e9, 8e9] })).toBe(1);
        expect(densityLevel(null)).toBe(null);
    });

    it('the footprint is the walls\' own span (v1 gridded the splats\' extent): every scan tile lies on the map, splats off it count nothing', () => {
        const scan = analyzeScan(fringeField(), IDENTITY);
        // the tiles of the scan's footprint (its walls); analyzeScan pads its grid by empty tiles beyond the walls
        let on = 0;
        for (let t = 0; t < scan.nx * scan.nz; t++) {
            if (scan.footprint[t] !== 1) continue;
            const cx = scan.x0 + ((t % scan.nx) + 0.5) * scan.tileM, cz = scan.z0 + (Math.floor(t / scan.nx) + 0.5) * scan.tileM;
            expect(cx > FP.x0 && cx < FP.x1 && cz > FP.z0 && cz < FP.z1).toBe(true);
            on++;
        }
        expect(on).toBeGreaterThan(50);
        expect([d.x0, d.z0]).toEqual([FP.x0, FP.z0]);
        // a far floater neither stretches the grid nor counts
        const far = splatDensity({ x: [...(cols.x as number[]), -5000], z: [...(cols.z as number[]), 5000], opacity: [...(cols.opacity as number[]), 3] }, FP);
        expect(densityHash(far)).toBe(densityHash(d));
        // a flipped (legacy) grid stores x negated: the same span in the walls' frame
        const flipped = densityFootprint({ flipXY: true, gridMinX: -100, gridMinZ: 0, voxelResolution: 0.25, numVoxelsX: 400, numVoxelsZ: 400 });
        expect(flipped).toEqual({ x0: 0, z0: 0, x1: 100, z1: 100 });
    });
});

describe('planCourse with the splat mass map: no gate on a forbidden tile', () => {
    const field = fringeField();
    const scan = analyzeScan(field, IDENTITY);
    const d = splatDensity(fringeSplats(), FP);
    const allowed = allowedTiles(scan, d, IDENTITY, FORBID_SHARE);
    const forbidden = (p: readonly number[]): boolean => allowed[scanTile(scan, p as Vec3)] !== 1;
    const req = (level: CourseLevel, spread: CourseSpread, seed: number, anchor: Vec3 | null, forbid?: CourseRequest['forbid']): CourseRequest => ({ seed, level, spread, anyQuality: false, anchor, ...(forbid ? { forbid } : {}) });
    const flat = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!);

    it('the world bites: the roughness core lies on a forbidden tile; an old link without anchor lays its gates there, with the map none', () => {
        expect(forbidden(scan.core)).toBe(true);
        const old = planCourse(input(field, req('medium', 'compact', 1, null), d));
        const now = planCourse(input(field, req('medium', 'compact', 1, null, 'mass'), d));
        expect(old.ok && now.ok).toBe(true);
        if (old.ok) expect(old.track.gates.filter((g) => forbidden(g.pos)).length).toBeGreaterThan(old.track.gates.length / 2);
        if (now.ok) expect(now.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
    });

    for (const level of ['beginner', 'medium', 'pro'] as CourseLevel[])
        for (const spread of ['compact', 'wide'] as CourseSpread[])
            for (const seed of [1, 2, 3])
                it(`${level} ${spread} seed ${seed} at the camera: every gate on an allowed tile, the link says m2`, () => {
                    const r = planCourse(input(field, req(level, spread, seed, FRINGE_SPAWN, 'mass'), d));
                    expect(r.ok).toBe(true);
                    if (!r.ok) return;
                    expect(r.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
                    // and no gate in the thin corner of an allowed tile: the gate's own place holds the mass too
                    expect(r.track.gates.filter((g) => massAt(d, g.pos[0]!, g.pos[2]!) < FORBID_SHARE * d.median).length).toBe(0);
                    expect(r.track.id).toBe(`${courseLinkId(req(level, spread, seed, FRINGE_SPAWN))}.m2`);
                    expect(parseCourseLink(r.track.id)).toEqual({ kind: 'request', request: req(level, spread, seed, courseAnchor(FRINGE_SPAWN) as Vec3, 'mass'), adds: [] });
                });

    // the fringe tile the pilot stands on, and the nearest allowed tile's centre to it
    const FAR: Vec3 = [85, 3, 85];
    const nearestAllowed = (): Vec3 => {
        let best: Vec3 = FAR, bd = Infinity;
        for (let t = 0; t < allowed.length; t++) {
            if (allowed[t] !== 1 || scan.footprint[t] !== 1 || !Number.isFinite(scan.groundTop[t]!)) continue;
            const c: Vec3 = [scan.x0 + ((t % scan.nx) + 0.5) * scan.tileM, FAR[1], scan.z0 + (Math.floor(t / scan.nx) + 0.5) * scan.tileM];
            if (flat(c, FAR) < bd) {
                bd = flat(c, FAR);
                best = c;
            }
        }
        return best;
    };

    it('anchorOf: an anchor on a forbidden tile moves to the nearest allowed tile; an allowed one stays', () => {
        const ask = (anchor: Vec3): PlanInput => input(field, req('medium', 'compact', 1, anchor, 'mass'), d);
        const moved = anchorOf(ask(FAR), scan, allowed);
        expect(moved).toEqual(nearestAllowed());
        expect(forbidden(moved)).toBe(false);
        expect(anchorOf(ask(FRINGE_SPAWN), scan, allowed)).toEqual(FRINGE_SPAWN);
    });

    it('anchorOf: a moved anchor goes to the nearest allowed tile at the pilot\'s level, not onto a roof over the pilot', () => {
        // 70b50d42's poor anchor (a street at 3 m): the nearest allowed tile was a building whose 'ground' is its roof 11 m
        // over the street, and no walk laid a course from there. Here: a street 60 x 60 m with one building 20 x 20 m, 12 m
        // high, at x, z 20-40, and a map dense only from x 21 on (the street west of the building is the fringe)
        const town = analyticCollision([-2, -0.5, -2], [62, 14, 62], 0.25, (x, y, z) => x >= 0 && z >= 0 && x < 60 && z < 60 && y >= 0 && (y < 1 || (x >= 20 && x < 40 && z >= 20 && z < 40 && y < 12)));
        const ts = analyzeScan(town, IDENTITY);
        const sx: number[] = [], sz: number[] = [], so: number[] = [];
        for (let px = 21.25; px < 60; px += 0.5)
            for (let pz = 0.25; pz < 60; pz += 0.5) {
                sx.push(-px);
                sz.push(pz);
                so.push(2);
            }
        const map = splatDensity({ x: sx, z: sz, opacity: so }, densityFootprint(town));
        const al = allowedTiles(ts, map, IDENTITY, FORBID_SHARE);
        const centre = (t: number): Vec3 => [ts.x0 + ((t % ts.nx) + 0.5) * ts.tileM, 2.5, ts.z0 + (Math.floor(t / ts.nx) + 0.5) * ts.tileM];
        const ok = (t: number): boolean => al[t] === 1 && ts.footprint[t] === 1 && Number.isFinite(ts.groundTop[t]!);
        const nearestOf = (p: Vec3, pick: (t: number) => boolean): number => {
            let best = -1, bd = Infinity;
            for (let t = 0; t < al.length; t++)
                if (pick(t) && flat(centre(t), p) < bd) {
                    bd = flat(centre(t), p);
                    best = t;
                }
            return best;
        };
        // the pilot on the street west of the building, level with its middle
        const p: Vec3 = [8, 2.5, 30];
        expect(al[scanTile(ts, p)]).not.toBe(1);
        const roof = nearestOf(p, ok);
        expect(ts.groundTop[roof]!).toBeGreaterThan(10);
        const moved = anchorOf(input(town, req('medium', 'compact', 1, p, 'mass'), map), ts, al);
        const mt = scanTile(ts, moved);
        expect(ts.groundTop[mt]!).toBeLessThan(p[1]);
        expect(mt).toBe(nearestOf(p, (u) => ok(u) && !(ts.groundTop[u]! > p[1])));
        expect(flat(moved, p)).toBeLessThan(20);
    });

    for (const seed of [1, 2, 3])
        it(`the pilot in the fringe, medium seed ${seed}: gate 1 within 10 m of the nearest allowed tile, no gate forbidden`, () => {
            const r = planCourse(input(field, req('medium', 'compact', seed, FAR, 'mass'), d));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(flat(r.track.gates[0]!.pos, nearestAllowed())).toBeLessThanOrEqual(10);
            expect(r.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
        });

    it('a map that forbids the whole footprint relaxes down to no map: never a refusal, the course of no map', () => {
        const away = splatDensity({ x: [-500, -501, -502], z: [500, 501, 502], opacity: [3, 3, 3] }, FP);
        const r = planCourse(input(field, req('medium', 'compact', 2, FRINGE_SPAWN, 'mass'), away));
        const none = planCourse(input(field, req('medium', 'compact', 2, FRINGE_SPAWN, 'none'), null));
        expect(r.ok && none.ok).toBe(true);
        if (r.ok && none.ok) {
            expect(gatesHash(r.track.gates)).toBe(gatesHash(none.track.gates));
            expect(r.track.id.endsWith('.m2')).toBe(true);
            expect(none.track.id.endsWith('.n')).toBe(true);
        }
    });

    it('each share step has its slice of the deadline: lays that use up the first steps still leave no map its turn (never a refusal)', () => {
        // one allowed tile in the corner x, z 0-1, far from the camera: the first shares lay nothing; a clock that charges each lay 40 s of a
        // 100 s deadline (70b50d42's poor anchor: the first share walked to the 120 s deadline and the pilot got no course)
        const x: number[] = [], z: number[] = [], opacity: number[] = [];
        for (let i = 0; i < 2; i++)
            for (let j = 0; j < 2; j++) {
                x.push(-(0.25 + i * 0.5));
                z.push(0.25 + j * 0.5);
                opacity.push(2);
            }
        const island = splatDensity({ x, z, opacity }, FP);
        const ask = input(field, req('medium', 'compact', 1, FRINGE_SPAWN, 'mass'), island);
        let t = 0, armed = false;
        const clock = { now: (): number => {
            const v = t;
            if (armed) {
                t += 40_000;
                armed = false;
            }
            return v;
        }, at: 100_000 };
        const r = planCourse(ask, { deadline: clock, onStep: (s) => { if (s === 'lay') armed = true; } });
        expect(r.ok).toBe(true);
        if (r.ok) {
            // laid by the last step, 'no map': gates beyond the island's tile (forbidden even at the ladder's lowest share)
            const lowest = allowedTiles(scan, island, IDENTITY, FORBID_SHARE * 0.25);
            process.stderr.write(`
`);
            expect(r.track.gates.some((g) => lowest[scanTile(scan, g.pos as Vec3)] !== 1)).toBe(true);
            expect(r.track.id.endsWith('.m2')).toBe(true);
        }
        expect(t).toBeLessThanOrEqual(clock.at + 40_000);
    });

    it('the share steps: the first may use three quarters of the deadline, only no map the last quarter', () => {
        // even slices (30 s of 120 a step) cut 7a475d38's first share short (its courses take 40-60 s): its good anchor was
        // laid at share 0.25 with a gate at judge rank 0.19
        expect(shareStepAt(0, 4, 0, 120_000)).toBe(90_000);
        expect(shareStepAt(2, 4, 0, 120_000)).toBe(90_000);
        expect(shareStepAt(3, 4, 0, 120_000)).toBe(120_000);
        expect(shareStepAt(0, 1, 5_000, 125_000)).toBe(125_000);
    });

    it('the map asked for but not given lays the course of no map, and its link says so', () => {
        const r = planCourse(input(field, req('pro', 'compact', 1, FRINGE_SPAWN, 'mass'), null));
        const none = planCourse(input(field, req('pro', 'compact', 1, FRINGE_SPAWN, 'none'), null));
        expect(r.ok && none.ok).toBe(true);
        if (r.ok && none.ok) {
            expect(gatesHash(r.track.gates)).toBe(gatesHash(none.track.gates));
            expect(r.track.id).toBe(none.track.id);
        }
    });

    it('Add here: the added part names its map too', () => {
        const base = courseLinkId(req('medium', 'compact', 1, FRINGE_SPAWN, 'mass'));
        const id = addedLinkId(base, req('pro', 'wide', 5, [30, 2, 30], 'mass'))!;
        expect(id).toBe('g2.1.mc.22.3.22.m2_5.pw.30.2.30.m2');
        const back = parseCourseLink(id);
        expect(back?.kind === 'request' && back.adds[0]!.forbid).toBe('mass');
    });
});

describe('course links of the map', () => {
    const r: CourseRequest = { seed: 1234567, level: 'pro', spread: 'wide', anyQuality: false, anchor: [-12, 3, 400] };
    it('round trip with the map marker, without a map, and the older forms without a marker (rough)', () => {
        for (const forbid of ['mass', 'none'] as const) {
            const id = courseLinkId({ ...r, forbid });
            expect(id.endsWith(forbid === 'mass' ? '.m2' : '.n')).toBe(true);
            expect(parseCourseLink(id)).toEqual({ kind: 'request', request: { ...r, forbid }, adds: [] });
        }
        // a w1-anchor link and an older one hold no marker: forbid absent, the roughness path
        const old = parseCourseLink(courseLinkId(r));
        expect(old?.kind === 'request' && old.request.forbid).toBe(undefined);
        expect(parseCourseLink('g2.abc.mc')).toEqual({ kind: 'request', request: { seed: parseInt('abc', 36), level: 'medium', spread: 'compact', anyQuality: false, anchor: null }, adds: [] });
        // 'rough' is written as no marker; a marker without an anchor and a map of another version are no link
        expect(courseLinkId({ ...r, forbid: 'rough' })).toBe(courseLinkId(r));
        expect(courseLinkId({ ...r, anchor: null, forbid: 'mass' })).toBe(`g2.${(1234567).toString(36)}.pw`);
        expect(parseCourseLink('g2.abc.mc.m2')).toBe(null);
        // version 1 of the map (the trimmed splat extent) never shipped: its links lay nothing this page can repeat
        expect(parseCourseLink('g2.1.mc.22.3.22.m1')).toBe(null);
        expect(parseCourseLink('g2.abc.mc.1.2.3.m3')).toBe(null);
    });
});
