// Lane n-route2 S2: a path-first course (generation 3, link 'g3.') grows from its anchor, the pilot's place, and is scored
// without the voxels' roughness. The fringe world: a well-captured village round the author's camera and a rough fringe in
// the far corner where the analysis core lies (the roughness ranked the worst place of eb5f51dc best: w1-diag). The route
// of a request with the splat mass map or with none starts by the anchor at every level; an old link (no anchor, no
// marker: the roughness filter) lays what it laid.
// Negative control: the S1 merge commit scores placements by the roughness share and the walls within reach, and makes
// gate 1 the gate on 'good' (rough) scan: gate 1 stands away from the anchor.
import { describe, expect, it } from 'vitest';
import {
    FORBID_SHARE, addedLinkId, allowedTiles, analyzeScan, courseAnchor, courseLinkId, parseCourseLink, planCourse, scanTile, splatDensity, densityFootprint
} from '../src';
import type { CourseLevel, CourseRequest, CourseSpread, PlanInput, SplatDensity, Vec3, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FIELD_AT, FRINGE_MOVED, FRINGE_SPAWN, fringeField, fringeSplats, gatesHash, villageBesideField } from './scan-worlds';

const WHOOP_R = 0.0425;
const LEVELS: CourseLevel[] = ['beginner', 'medium', 'pro'];
/** the brief's measure (w1-diag, gen-quality): gate 1 within 10 m of the anchor (plan.ts ANCHOR_GATE_M; a literal here so
 *  the negative control runs on code without that name) */
const ANCHOR_GATE_M = 10;
const input = (walls: VoxelCollision, request: CourseRequest, density: SplatDensity | null = null): PlanInput => ({
    walls, transform: IDENTITY, spawn: [0, 1, 0], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-29T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, density
});
const req = (level: CourseLevel, seed: number, anchor: Vec3 | null, forbid?: CourseRequest['forbid'], spread: CourseSpread = 'compact'): CourseRequest => ({ seed, level, spread, anyQuality: false, anchor, generation: 3, ...(forbid ? { forbid } : {}) });
const flat = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!);

describe('n-route2: the route grows from the anchor, scored without the roughness', () => {
    const field = fringeField();
    const scan = analyzeScan(field, IDENTITY);
    const gate1 = (r: ReturnType<typeof planCourse>): readonly number[] => (r.ok ? r.track.gates[0]!.pos : [Infinity, Infinity, Infinity]);

    it('the world bites: the analysis core lies in the rough fringe, 60 m and more from the camera', () => {
        expect(flat(scan.core, FRINGE_SPAWN)).toBeGreaterThan(60);
    });

    for (const level of LEVELS)
        for (const spread of ['compact', 'wide'] as CourseSpread[])
            for (const seed of [1, 2, 3])
            it(`${level} ${spread} seed ${seed}, no map: a route course, gate 1 within ${ANCHOR_GATE_M} m of the anchor, gate 1 the gate nearest it`, () => {
                const r = planCourse(input(field, req(level, seed, FRINGE_SPAWN, 'none', spread)));
                expect(r.ok).toBe(true);
                if (!r.ok) return;
                // laid path first (generator version 6.*), not by the walk
                expect(r.track.generator?.version.startsWith('6.'), r.track.generator?.version).toBe(true);
                expect(r.track.id).toBe(courseLinkId(req(level, seed, FRINGE_SPAWN, 'none', spread)));
                const ds = r.track.gates.map((g) => flat(g.pos, FRINGE_SPAWN));
                expect(ds[0], ds.map((x) => x.toFixed(1)).join(',')).toBeLessThanOrEqual(ANCHOR_GATE_M);
                expect(ds[0]).toBe(Math.min(...ds));
                // Here stays in the village; Whole scan with no map may spread anywhere (nothing is forbidden: the map
                // cases below keep it off the fringe)
                if (spread === 'compact') for (const g of r.track.gates) expect(flat(g.pos, scan.core)).toBeGreaterThan(30);
            }, 120_000);

    it('the anchor moved 28 m to the far street of the village: the route moves with it', () => {
        const here = planCourse(input(field, req('medium', 2, FRINGE_SPAWN, 'none')));
        const there = planCourse(input(field, req('medium', 2, FRINGE_MOVED, 'none')));
        expect(here.ok && there.ok).toBe(true);
        expect(flat(gate1(here), FRINGE_SPAWN)).toBeLessThanOrEqual(ANCHOR_GATE_M);
        expect(flat(gate1(there), FRINGE_MOVED)).toBeLessThanOrEqual(ANCHOR_GATE_M);
        expect(flat(gate1(there), gate1(here))).toBeGreaterThan(15);
    }, 120_000);

    describe('with the splat mass map', () => {
        const d = splatDensity(fringeSplats(), densityFootprint(field));
        const allowed = allowedTiles(scan, d, IDENTITY, FORBID_SHARE);
        const forbidden = (p: readonly number[]): boolean => allowed[scanTile(scan, p as Vec3)] !== 1;
        for (const level of LEVELS)
            for (const [spread, seed] of [['compact', 1], ['compact', 2], ['compact', 3], ['wide', 1]] as [CourseSpread, number][])
                it(`${level} ${spread} seed ${seed}: every gate on an allowed tile, gate 1 by the anchor, the g3 link names the anchor and the map`, () => {
                    const r = planCourse(input(field, req(level, seed, FRINGE_SPAWN, 'mass', spread), d));
                    expect(r.ok).toBe(true);
                    if (!r.ok) return;
                    expect(r.track.generator?.version.startsWith('6.'), r.track.generator?.version).toBe(true);
                    expect(r.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
                    expect(flat(gate1(r), FRINGE_SPAWN)).toBeLessThanOrEqual(ANCHOR_GATE_M);
                    expect(r.track.id).toBe(`${courseLinkId(req(level, seed, FRINGE_SPAWN, undefined, spread))}.m2`);
                    expect(parseCourseLink(r.track.id)).toEqual({ kind: 'request', request: req(level, seed, courseAnchor(FRINGE_SPAWN) as Vec3, 'mass', spread), adds: [] });
                }, 240_000);
    });

    // the old score pulled the route to the walls and the rough tiles: among the houses 20 m and more away, gate 1 on a house
    // street. Grown from the anchor, gate 1 stands by the pilot in the open field
    describe('the pilot in an open field beside a village', () => {
        const village = villageBesideField();
        for (const level of LEVELS)
            for (const seed of [1, 2, 3])
                it(`${level} seed ${seed}: gate 1 within ${ANCHOR_GATE_M} m of the pilot, not among the houses`, () => {
                    const r = planCourse(input(village, req(level, seed, FIELD_AT, 'none')));
                    expect(r.ok).toBe(true);
                    if (!r.ok) return;
                    expect(r.track.generator?.version.startsWith('6.'), r.track.generator?.version).toBe(true);
                    expect(flat(gate1(r), FIELD_AT), r.track.gates.map((g) => g.pos[0].toFixed(0)).join(',')).toBeLessThanOrEqual(ANCHOR_GATE_M);
                }, 120_000);
    });

    it('Here and Add here: a g3 course, then Add here keeps every gate of it (the walk joins the part, as for the walk)', () => {
        const first = planCourse(input(field, req('beginner', 1, FRINGE_SPAWN, 'none')));
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        // the pilot flew to the village's middle street (a place where the join fits; at the far corner it says no-join, the
        // dialog's own answer) and asked Add here: the kept gates stay gate for gate, the part is spliced into the ring
        const at: Vec3 = [30, 2.5, 30];
        const added = planCourse({ ...input(field, req('beginner', 4, at, 'none')), keep: first.track });
        expect(added.ok).toBe(true);
        if (!added.ok) return;
        const key = (g: { pos: readonly number[] }): string => g.pos.join(',');
        const kept = new Set(added.track.gates.map(key));
        for (const g of first.track.gates) expect(kept.has(key(g))).toBe(true);
        expect(added.track.gates.length).toBeGreaterThan(first.track.gates.length);
        expect(added.track.id).toBe(addedLinkId(first.track.id, req('beginner', 4, at, 'none')));
        const link = parseCourseLink(added.track.id);
        expect(link?.kind === 'request' && link.adds.map((x) => x.generation)).toEqual([3]);
    }, 240_000);
});

describe('n-route2: links of the old forms lay what they laid at the S1 merge (58d1c108), gate for gate', () => {
    // the roughness path (no marker): a g3 link without an anchor (the analysis core) and one with an anchor; the hashes
    // were taken on the S1 merge commit, where the same test passes too
    const field = fringeField();
    const OLD: readonly [CourseRequest, string][] = [
        [req('medium', 1, null), '6.mc.v1 9:488134a0'],
        [req('beginner', 2, FRINGE_SPAWN), '6.bc.v0 12:ec303db5']
    ];
    for (const [r, hash] of OLD)
        it(`${courseLinkId(r)}: the same gates`, () => {
            const a = planCourse(input(field, r));
            expect(a.ok).toBe(true);
            if (a.ok) expect(`${a.track.generator?.version} ${gatesHash(a.track.gates)}`).toBe(hash);
        }, 120_000);
});

describe('n-route2: the g3 link through the codec of the g2 link', () => {
    it('anchor and map marker round trip; the older forms keep what they named', () => {
        const r = req('pro', 1234567, [-12, 3, 400]);
        for (const forbid of ['mass', 'none'] as const) {
            const id = courseLinkId({ ...r, forbid });
            expect(id).toBe(`g3.${(1234567).toString(36)}.pc.-12.3.400${forbid === 'mass' ? '.m2' : '.n'}`);
            expect(parseCourseLink(id)).toEqual({ kind: 'request', request: { ...r, forbid }, adds: [] });
            // the same link with g2 is the walk's: one codec, only the generation differs
            const g2 = parseCourseLink(id.replace(/^g3/, 'g2'));
            expect(g2).toEqual({ kind: 'request', request: { seed: r.seed, level: 'pro', spread: 'compact', anyQuality: false, anchor: r.anchor, forbid }, adds: [] });
        }
        // a g3 link without an anchor (n-route before this lane) and one without a marker keep the roughness path
        expect(parseCourseLink('g3.abc.bw')).toEqual({ kind: 'request', request: { seed: parseInt('abc', 36), level: 'beginner', spread: 'wide', anyQuality: false, anchor: null, generation: 3 }, adds: [] });
        const plain = parseCourseLink(courseLinkId(r));
        expect(plain?.kind === 'request' && plain.request.forbid).toBe(undefined);
        expect(parseCourseLink('g3.abc.mc.1.2.3.m3')).toBe(null);
        // Add here on a g3 link: the part is path first too and the link holds its anchor and marker
        const base = courseLinkId({ ...r, forbid: 'mass' });
        const add = { ...req('pro', 99, [5, 2, 7]), forbid: 'none' as const };
        const id = addedLinkId(base, add)!;
        expect(id).toBe(`${base}_${(99).toString(36)}.pc.5.2.7.n`);
        expect(parseCourseLink(id)).toEqual({ kind: 'request', request: { ...r, forbid: 'mass' }, adds: [add] });
    });
});
