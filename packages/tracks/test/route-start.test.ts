// Lane n-route S2 (t7 plan Decision 6): the craft starts a course the level's straight before gate 1, facing it. The plain
// flight used to keep the scene's spawn (eye-gen4a: 13 m to 503 m from gate 1); the generator's stored start was the walk's.
import { describe, expect, it } from 'vitest';
import { FIVE_INCH_RADIUS_M, LEVEL_TABLE, START_FLOOR_M, START_MIN_M, courseLevelOf, gatesInStartCone, courseStartPose, flownStart, levelLimits, planCourse, routeGates, startOnStraight, startPose } from '../src';
import type { CourseLevel, RouteGate, TrackFile, Vec3 } from '../src';
import { IDENTITY } from './worlds';
import { ROOM_IN, scannedRoom } from './scan-worlds';

const H = Math.SQRT1_2;
const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
/** a ring at `pos` crossed toward +x (quat: -90 deg about y) */
const ringPlusX = (id: string, pos: Vec3) => ({ id, shape: { kind: 'ring', diameter: 1.2, tube: 0.05 }, pos, quat: [H, 0, -H, 0], direction: 'forward' });
type HandGate = Omit<ReturnType<typeof ringPlusX>, 'shape'> & { shape: { kind: string } & Record<string, number | string> };
const handTrack = (id: string, gates: HandGate[], start?: Vec3): TrackFile =>
    ({ v: 1, id, title: 't', scene: { id: 'abcdef12', version: 1 }, transform: [1, 0, 0, 0], laps: 1, gates, ...(start ? { start: { pos: start, yawDeg: 0 } } : {}) }) as unknown as TrackFile;

describe('n-route S2: startPose', () => {
    const g: RouteGate = { pos: [10, 2, 0], normal: [1, 0, 0], openingM: 1.5 };
    for (const level of ['beginner', 'medium', 'pro'] as CourseLevel[]) {
        it(`${level}: the level's straight before gate 1 (at least START_MIN_M), facing it`, () => {
            const p = startPose([g], levelLimits(level, 1, true))!;
            const want = Math.max(LEVEL_TABLE[level].straightM, START_MIN_M);
            expect(dist(p.pos, g.pos)).toBeCloseTo(want, 9);
            expect(p.pos[1]).toBe(2);
            expect(p.yawDeg).toBeCloseTo(90, 6);
        });
    }

    it('a blocked straight is shortened until the way to the gate is free; none free: the shortest', () => {
        const lim = levelLimits('beginner', 1, true);
        const upTo = (m: number) => (a: Vec3, b: Vec3): boolean => dist(a, b) <= m + 1e-9;
        expect(dist(startPose([g], lim, upTo(10))!.pos, g.pos)).toBeCloseTo(6, 9);
        expect(dist(startPose([g], lim, upTo(5))!.pos, g.pos)).toBeCloseTo(4.5, 9);
        expect(dist(startPose([g], lim, upTo(3.2))!.pos, g.pos)).toBeCloseTo(3, 9);
        expect(dist(startPose([g], lim, () => false)!.pos, g.pos)).toBeCloseTo(START_MIN_M, 9);
        expect(startPose([], lim)).toBeNull();
    });
});

describe('n-route S2: courseStartPose (the flight\'s one call)', () => {
    it('the level of a generated course is its link\'s; a hand-built one flies at the pilot\'s level', () => {
        expect(courseLevelOf({ id: 'g2.7.pc' }, 'beginner')).toBe('pro');
        expect(courseLevelOf({ id: 'g2.7.mw' }, 'pro')).toBe('medium');
        expect(courseLevelOf({ id: 'my-course' }, 'medium')).toBe('medium');
        expect(courseLevelOf({ id: 'my-course' }, 'nonsense')).toBe('beginner');
    });

    it('in a scanned room: the full straight where the air allows, shortened before a wall, never through it', () => {
        const room = scannedRoom();
        const deep = courseStartPose(handTrack('g2.7.bc', [ringPlusX('a', [8, 2, 4])]), IDENTITY, 'pro', FIVE_INCH_RADIUS_M, room)!;
        expect(dist(deep.pos, [8, 2, 4])).toBeCloseTo(6, 9);
        expect(deep.yawDeg).toBeCloseTo(90, 6);
        // gate 1 is 2 m inside the wall at x = 0: 6, 4.5 and 3 m would start through it
        const near = courseStartPose(handTrack('mine', [ringPlusX('a', [2, 2, 4])]), IDENTITY, 'beginner', FIVE_INCH_RADIUS_M, room)!;
        expect(dist(near.pos, [2, 2, 4])).toBeCloseTo(START_MIN_M, 9);
        expect(near.pos[0]).toBeGreaterThan(ROOM_IN[0][0]);
        // a bigger craft: lengths scale with it (2 x the 5 inch radius: 12 m); no walls yet: nothing shortens it
        const big = courseStartPose(handTrack('g2.7.bc', [ringPlusX('a', [9.5, 2, 4])]), IDENTITY, 'x', 2 * FIVE_INCH_RADIUS_M, null)!;
        expect(dist(big.pos, [9.5, 2, 4])).toBeCloseTo(12, 9);
    });
});

describe('n-route S2: a generated course stores the same start', () => {
    it('startOnStraight: the straight before gate 1 in the course frame when it is clear, else the walk\'s start stays', () => {
        const room = scannedRoom();
        const tr = handTrack('g2.7.bc', [ringPlusX('a', [8, 2, 4]), ringPlusX('b', [9, 2, 6])], [1, 1, 1]);
        const got = startOnStraight(tr, room, IDENTITY, 'beginner', FIVE_INCH_RADIUS_M);
        expect(dist(got.start!.pos, [2, 2, 4])).toBeLessThan(1e-3);
        expect(got.start!.yawDeg).toBe(90);
        // the course frame: a flown transform of scale 2 shifted by 1 m in x writes the start back through it
        const T: [number, number, number, number] = [2, 1, 0, 0];
        const half = handTrack('g2.7.bc', [ringPlusX('a', [3.5, 1, 2])], [0.5, 0.5, 0.5]);
        const scaled = startOnStraight(half, room, T, 'beginner', FIVE_INCH_RADIUS_M);
        expect(dist(flownStart(scaled, T)!.pos, [2, 2, 4])).toBeLessThan(2e-3);
        // gate 1 against the wall, crossed into it: no clear start before it, the walk's start is kept
        const wall = handTrack('g2.7.bc', [ringPlusX('a', [0.3, 2, 4])], [5, 2, 4]);
        expect(startOnStraight(wall, room, IDENTITY, 'beginner', FIVE_INCH_RADIUS_M).start!.pos).toEqual([5, 2, 4]);
    });

    it('planCourse in a scanned room: the stored start is the level\'s straight (or shorter, never longer) before gate 1, facing it', () => {
        for (const level of ['beginner', 'medium'] as CourseLevel[]) {
            const r = planCourse({ walls: scannedRoom(), transform: IDENTITY, spawn: [5, 1, 4], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: FIVE_INCH_RADIUS_M, request: { seed: 7, level, spread: 'compact', anyQuality: false, anchor: null }, elements: true });
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            const g1 = routeGates(r.track)[0]!;
            const d = dist(r.start.pos, g1.pos);
            expect(d).toBeLessThanOrEqual(Math.max(LEVEL_TABLE[level].straightM, START_MIN_M) + 1e-2);
            // lane fix-gen3 S3: under START_MIN_M only where another gate stood before gate 1 in the camera's cone at it
            expect(d).toBeGreaterThanOrEqual(START_FLOOR_M - 1e-2);
            if (d < START_MIN_M - 1e-2) {
                const gs = routeGates(r.track).map((x) => ({ pos: x.pos, radiusM: x.openingM / 2 }));
                const n = Math.hypot(g1.normal[0], g1.normal[1], g1.normal[2]);
                const at: Vec3 = [g1.pos[0] - (g1.normal[0] / n) * START_MIN_M, g1.pos[1] - (g1.normal[1] / n) * START_MIN_M, g1.pos[2] - (g1.normal[2] / n) * START_MIN_M];
                expect(gatesInStartCone(gs, { pos: at, yawDeg: r.start.yawDeg }, true).length).toBeGreaterThan(0);
            }
            const to = [g1.pos[0] - r.start.pos[0], g1.pos[2] - r.start.pos[2]];
            const cos = (to[0]! * g1.normal[0] + to[1]! * g1.normal[2]) / Math.hypot(to[0]!, to[1]!) / Math.hypot(g1.normal[0], g1.normal[2]);
            expect(cos).toBeGreaterThan(Math.cos((15 * Math.PI) / 180));
        }
    });
});

// lane fix-gen3 S3 run 4: the sweep's last 23 courses with another gate before START had the lap's last gate, a square,
// 0.22-0.34 m before the START ring on its own approach line (887f27aa pro g4.gxfrrm.pc.0.2.0.m2: gates 14, 15, 1 in one
// line); every start on that line sees it. Generation 4 turns the lap so that the square is gate 1.
describe('fix-gen3 S3: a lap whose last gate stands before START is turned (generation 4 only)', () => {
    const square = (id: string, pos: Vec3) => ({ ...ringPlusX(id, pos), shape: { kind: 'square', side: 0.8, bar: 0.05 } });
    const lap = (): TrackFile => ({ ...handTrack('g4.7.pc', [ringPlusX('g1', [5, 2, 2]), ringPlusX('g2', [8, 2, 4]), ringPlusX('g3', [5, 2, 6]), ringPlusX('g4', [2, 2, 4]), square('g5', [4.78, 2, 2])], [1, 1, 1]), laps: 3 });
    const beforeAtPage = (t: TrackFile): number[] => {
        const gs = routeGates(t, IDENTITY);
        const page = courseStartPose(t, IDENTITY, 'pro', FIVE_INCH_RADIUS_M, scannedRoom())!;
        return gatesInStartCone(gs.map((g) => ({ pos: g.pos, radiusM: g.frameM ?? g.openingM / 2 })), page, true);
    };
    it('the square becomes gate 1, the cyclic order kept, the ids renumbered, the page start clean', () => {
        const room = scannedRoom();
        expect(beforeAtPage(lap())).toEqual([4]);
        const got = startOnStraight(lap(), room, IDENTITY, 'pro', FIVE_INCH_RADIUS_M, () => true);
        expect(got.gates.map((g) => g.pos)).toEqual([[4.78, 2, 2], [5, 2, 2], [8, 2, 4], [5, 2, 6], [2, 2, 4]]);
        expect(got.gates.map((g) => g.id)).toEqual(['g1', 'g2', 'g3', 'g4', 'g5']);
        expect(beforeAtPage(got)).toEqual([]);
    });
    it('no turn without the generation 4 hook or when the Here bound refuses it; the start alone as before', () => {
        const room = scannedRoom();
        for (const turn of [undefined, () => false]) {
            const got = startOnStraight(lap(), room, IDENTITY, 'pro', FIVE_INCH_RADIUS_M, turn);
            expect(got.gates).toEqual(lap().gates);
            expect(got.start).toEqual(startOnStraight(lap(), room, IDENTITY, 'pro', FIVE_INCH_RADIUS_M).start);
        }
    });
});
