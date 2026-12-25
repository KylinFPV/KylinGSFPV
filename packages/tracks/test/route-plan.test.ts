// Lane n-route S4: path-first generation (generation 3, link 'g3.'): the loop is laid by the level's limits, then the gates
// stand on it. Pure layouts first, then planCourse on a synthetic park and on a room too small for the level.
import { describe, expect, it } from 'vitest';
import { analyticCollision } from '@gsfpv/collision';
import {
    GOOD_Q, HEADING_STEP_DEG, LEVEL_TABLE, ROUTE_VARIANTS, WALL_REACH_OPENINGS, WIDE_SPAN, analyzeScan, courseLinkId, craftScaleOf, headingDir, levelLimits, loopTurns,
    parseCourseLink, planCourse, route, routeGates, routeLayout, scanTile, validateServerTrack
} from '../src';
import type { CourseLevel, CourseRequest, PlanInput, TrackFile, Vec3, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FIELD_AT, scannedRoom, villageBesideField } from './scan-worlds';

const LEVELS: CourseLevel[] = ['beginner', 'medium', 'pro'];
const WHOOP_R = 0.0425;

/** a park 60 x 60 m: a ground slab under y 0 and posts (1 m square, 6 m high) on a 12 m pitch; voxel 0.2 m */
function park(): VoxelCollision {
    return analyticCollision([-6, -1, -6], [66, 10, 66], 0.2, (x, y, z) => {
        if (x < 0 || z < 0 || x >= 60 || z >= 60) return false;
        if (y < 0) return true;
        const px = x - Math.floor(x / 12) * 12, pz = z - Math.floor(z / 12) * 12;
        return y < 6 && px >= 6 && px < 7 && pz >= 6 && pz < 7;
    });
}
let parkWalls: VoxelCollision | null = null;
const walls = (): VoxelCollision => (parkWalls ??= park());

const ask = (level: CourseLevel, spread: 'compact' | 'wide' = 'compact', seed = 3): CourseRequest => ({ seed, level, spread, anyQuality: false, anchor: null, generation: 3 });
const input = (w: VoxelCollision, request: CourseRequest, craftRadiusM = WHOOP_R): PlanInput => ({
    walls: w, transform: IDENTITY, spawn: [30, 1.5, 30], scene: { id: 'park', version: 1 }, created: '2026-11-21T00:00:00.000Z', craftRadiusM, request, elements: true
});

/** the route a pilot flies on a course (the page's own call) and whether every leg keeps the level */
function flown(track: TrackFile, level: CourseLevel, craftR: number): { ok: boolean; worst: string } {
    const limits = levelLimits(level, craftScaleOf(craftR), true);
    const full = ((track.generator?.params as { scale?: number }).scale ?? 0) >= 1;
    const r = route(routeGates(track, IDENTITY), limits);
    const bad = r.legs.filter((l) => (full ? !l.feasible : l.turnDeg > limits.maxTurnDeg + 0.01 || Math.abs(l.climbM) > limits.maxClimbM + 1e-3));
    return { ok: bad.length === 0, worst: bad.map((l) => `${l.from}: r ${l.minRadiusM.toFixed(2)} turn ${l.turnDeg.toFixed(0)} climb ${l.climbM.toFixed(2)}`).join('; ') };
}

function spanOf(track: TrackFile): number {
    let best = 0;
    for (const a of track.gates) for (const b of track.gates) best = Math.max(best, Math.sqrt((a.pos[0] - b.pos[0]) ** 2 + (a.pos[2] - b.pos[2]) ** 2));
    return best;
}

describe('n-route S4 loop shapes by level', () => {
    it('the turns of a lap sum to one full turn and keep the level: beginner within 35 deg, medium 90, pro two hairpins', () => {
        for (const level of LEVELS)
            for (let seed = 1; seed <= 6; seed++)
                for (let v = 0; v < ROUTE_VARIANTS; v++) {
                    const t = loopTurns(level, seed, v);
                    const T = LEVEL_TABLE[level];
                    expect(t.reduce((a, b) => a + b, 0) * HEADING_STEP_DEG).toBe(360);
                    expect(Math.max(...t.map(Math.abs)) * HEADING_STEP_DEG).toBeLessThanOrEqual(T.maxTurnDeg);
                    expect(t.length).toBeGreaterThanOrEqual(T.gatesMin);
                    expect(t.length).toBeLessThanOrEqual(T.gatesMax);
                    if (level === 'pro') expect(t.filter((x) => Math.abs(x) * HEADING_STEP_DEG >= T.hardTurnDeg).length).toBeGreaterThanOrEqual(T.hardTurnsMin);
                }
    });

    it('a layout at full size flies every leg inside the level (radius, turn, climb) at the 5 inch and the whoop scale', () => {
        for (const level of LEVELS)
            for (const k of [1, craftScaleOf(WHOOP_R)]) {
                const limits = levelLimits(level, k, true);
                for (let seed = 1; seed <= 4; seed++) {
                    const shapes = Array.from({ length: ROUTE_VARIANTS }, (_, v) => routeLayout(level, seed, v, limits, k, 1)).filter((x) => x !== null);
                    expect(shapes.length, `${level} seed ${seed}`).toBeGreaterThan(0);
                    for (const L of shapes) {
                        const r = route(L.gates, limits);
                        expect(r.legs.every((l) => l.feasible), `${level} ${seed} v${L.variant}`).toBe(true);
                        // the gates stand on the route: a gate's normal is the route's tangent there
                        for (const g of L.gates) {
                            const at = r.points.find((p) => Math.abs(p.pos[0] - g.pos[0]) + Math.abs(p.pos[2] - g.pos[2]) < 1e-9)!;
                            expect(at.tangent[0] * g.normal[0] + at.tangent[2] * g.normal[2]).toBeGreaterThan(0.999);
                        }
                    }
                }
            }
    });

    it('heading 0 flies to -z and a quarter turn to +x (the yaw of the gates)', () => {
        expect(headingDir(0)).toEqual([0, 0, -1]);
        expect(headingDir(8)[0]).toBeCloseTo(1, 12);
    });
});

describe('n-route S4 the g3 link', () => {
    it('generation 3 names g3 and a g3 link asks generation 3; g2 links stay the walk', () => {
        const r = ask('pro', 'wide', 1000);
        expect(courseLinkId(r)).toBe('g3.rs.pw');
        expect(parseCourseLink('g3.rs.pw')).toEqual({ kind: 'request', request: r, adds: [] });
        const old = parseCourseLink('g2.rs.pw');
        expect(old?.kind === 'request' && old.request.generation).toBeFalsy();
        expect(courseLinkId({ seed: 1000, level: 'pro', spread: 'wide', anyQuality: false, anchor: null })).toBe('g2.rs.pw');
    });
});

describe('n-route S4 planCourse lays the route first', () => {
    const laid = new Map<string, TrackFile>();
    const lay = (level: CourseLevel, spread: 'compact' | 'wide'): TrackFile => {
        const key = `${level}.${spread}`;
        if (!laid.has(key)) {
            const a = planCourse(input(walls(), ask(level, spread)));
            expect(a.ok, key).toBe(true);
            if (a.ok) laid.set(key, a.track);
        }
        return laid.get(key)!;
    };

    for (const level of LEVELS)
        it(`${level}: a g3 course whose every leg keeps the level, its gates square to the route, gate 1 after a straight`, () => {
            const t = lay(level, 'compact');
            expect(t.id.startsWith('g3.')).toBe(true);
            expect(t.generator?.version.startsWith('6.')).toBe(true);
            expect(t.laps).toBeGreaterThan(1);
            // the stored format does not change: the server takes a g3 course as it is (generator.params known keys only)
            const served = validateServerTrack({ ...t, scene: { ...t.scene, id: '0a0b0c0d' } }); // the test park's id is no hex
            expect(served.ok, JSON.stringify(served)).toBe(true);
            const f = flown(t, level, WHOOP_R);
            expect(f.ok, f.worst).toBe(true);
            const limits = levelLimits(level, craftScaleOf(WHOOP_R), true);
            // the start is the level's straight (at least 1.5 m) before gate 1, facing it
            const g1 = routeGates(t, IDENTITY)[0]!;
            const st = t.start!.pos as Vec3;
            const back: Vec3 = [g1.pos[0] - st[0], g1.pos[1] - st[1], g1.pos[2] - st[2]];
            const d = Math.sqrt(back[0] ** 2 + back[1] ** 2 + back[2] ** 2);
            expect(d).toBeGreaterThan(0.2);
            expect(d).toBeLessThanOrEqual(Math.max(limits.straightM, 1.5) + 1e-3);
            expect((back[0] * g1.normal[0] + back[2] * g1.normal[2]) / d).toBeGreaterThan(0.96);
        }, 120_000);

    it("'whole scene' spans at least 1.6 x the compact lap where the scan allows", () => {
        for (const level of ['beginner', 'medium'] as CourseLevel[]) {
            const c = spanOf(lay(level, 'compact')), w = spanOf(lay(level, 'wide'));
            expect(w, level).toBeGreaterThanOrEqual(WIDE_SPAN * c * 0.95);
        }
    }, 240_000);

    // the owner: courses stand where the scan has structure, the start gate never in haze. A village (houses 2 x 2 m, 5 m
    // high, on a 7 m pitch) beside an open field of the same size; the pilot spawns in the field
    let villageWalls: VoxelCollision | null = null;
    const village = (): VoxelCollision => (villageWalls ??= villageBesideField());
    for (const level of LEVELS)
        it(`${level}: most gates have a wall within reach at their own height; gate 1 and its start on good scan`, () => {
            const w = village();
            const a = planCourse({ ...input(w, ask(level)), spawn: FIELD_AT });
            expect(a.ok).toBe(true);
            if (!a.ok) return;
            const t = a.track;
            expect(t.id.startsWith('g3.')).toBe(true);
            const nearShare = (reach: number): number => {
                let near = 0;
                for (const g of t.gates) {
                    let hit = false;
                    for (let j = 0; j < 16 && !hit; j++) {
                        const ang = (j * Math.PI) / 8;
                        hit = w.queryRay(g.pos[0], g.pos[1], g.pos[2], Math.cos(ang), 0, Math.sin(ang), reach) !== null;
                    }
                    if (hit) near++;
                }
                return near / t.gates.length;
            };
            const where = `${t.generator?.version} ${JSON.stringify(t.generator?.params)} x ${t.gates.map((g) => g.pos[0].toFixed(0)).join(',')} y ${t.gates.map((g) => g.pos[1].toFixed(1)).join(',')}`;
            // among the houses, not over the roofs (5 m) nor in the field: most gates within half a street (2.6 m) of a wall
            for (const g of t.gates) expect(g.pos[1], where).toBeLessThan(5);
            expect(nearShare(2.6), where).toBeGreaterThan(0.5);
            // the level's own reach (WALL_REACH_OPENINGS openings past the gate): a beginner's 0.85 x lap among the houses
            // beats the full lap beside them in the field. A pro whoop gate's reach (1.7 m) is under half a street here.
            if (level !== 'pro') expect(nearShare((WALL_REACH_OPENINGS + 1) * a.stats.openingM), where).toBeGreaterThan(0.5);
            const scan = analyzeScan(w, IDENTITY);
            const good = (p: readonly number[]): boolean => {
                const i = scanTile(scan, p as Vec3);
                return i >= 0 && scan.quality[i]! >= GOOD_Q;
            };
            expect(good(t.gates[0]!.pos)).toBe(true);
            expect(good(t.start!.pos)).toBe(true);
        }, 120_000);

    it('the same link lays the same course', () => {
        const a = planCourse(input(walls(), ask('medium')));
        const b = planCourse(input(walls(), ask('medium')));
        expect(a.ok && b.ok && JSON.stringify(a.track)).toBe(b.ok && JSON.stringify(b.track));
    }, 120_000);

    it('a room too small for the level: never refused, the turns and climbs of the level kept (the lap shrinks)', () => {
        const room = scannedRoom();
        for (const level of ['beginner', 'pro'] as CourseLevel[]) {
            const a = planCourse({ ...input(room, ask(level)), spawn: [5, 2, 4] });
            expect(a.ok, level).toBe(true);
            if (!a.ok) continue;
            if (a.track.generator?.version.startsWith('6.')) {
                const f = flown(a.track, level, WHOOP_R);
                expect(f.ok, `${level}: ${f.worst}`).toBe(true);
            }
        }
    }, 240_000);
});
