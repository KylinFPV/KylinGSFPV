// Lane fix-live7 (train 5, car 9): Add here lays a new gate within ADD_NEAR_M (10 m) of the drone whenever a walk variant
// can. The live check w1-dialog-where failed on eb5f51dc: by 14 old gates the asked seed's walk began 11-12 m away (7 of
// 20 seeds); the other variants of the same tier had a course with a gate 3-5 m from the drone.
// Negative control: on origin/main the first full course was kept, near or not: at (44, 2.5, 35) in the fringe world,
// seed 1 lays its nearest new gate 13.3 m from the drone.
import { describe, expect, it } from 'vitest';
import { checkTrack, courseAnchor, marginOf, planCourse } from '../src';
import type { CourseRequest, PlanInput, TrackFile, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FRINGE_SPAWN, fringeField } from './scan-worlds';

const WHOOP_R = 0.0425;
/** the dialog's promise (plan.ts ADD_NEAR_M): a literal here, so the old code fails on the distance, not on a missing name */
const NEAR_M = 10;
const input = (walls: VoxelCollision, request: CourseRequest, keep: TrackFile | null = null): PlanInput => ({
    walls, transform: IDENTITY, spawn: [FRINGE_SPAWN[0], FRINGE_SPAWN[1], FRINGE_SPAWN[2]], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, keep
});
const at = (seed: number, anchor: readonly [number, number, number]): CourseRequest => ({ seed, level: 'medium', spread: 'compact', anyQuality: false, anchor: courseAnchor(anchor) });
const flat = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!);

describe('fix-live7 Add here: a new gate near the drone when any walk variant has one', () => {
    const field = fringeField();
    const here = planCourse(input(field, at(2, FRINGE_SPAWN)));
    const base = here.ok ? here.track : null;
    const newOf = (t: TrackFile): TrackFile['gates'] => {
        const old = new Set(base!.gates.map((g) => g.pos.join(',')));
        return t.gates.filter((g) => !old.has(g.pos.join(',')));
    };
    // the village's east edge, two old gates within 12 m: the asked seed 1's own walk begins 13.3 m away
    const EDGE: [number, number, number] = [44, 2.5, 35];

    it('seeds 1 to 4 at the edge: every Add here has a new gate within 10 m, every old gate stays, the ring is proven', () => {
        expect(base).not.toBeNull();
        for (const seed of [1, 2, 3, 4]) {
            const r = planCourse(input(field, at(seed, EDGE), base));
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            const fresh = newOf(r.track);
            expect(fresh.length).toBeGreaterThan(0);
            expect(r.track.gates.length - fresh.length).toBe(base!.gates.length);
            expect(Math.min(...fresh.map((g) => flat(g.pos, EDGE)))).toBeLessThanOrEqual(NEAR_M);
            expect(checkTrack(r.track, field, IDENTITY, marginOf(r.track), false, true).ok).toBe(true);
        }
    }, 120000);

    it('where no variant lays near (the open field past the village, 16 m to the nearest room) the far course still comes', () => {
        const r = planCourse(input(field, at(1, [48, 2.5, 48]), base));
        expect(r.ok).toBe(true);
        if (r.ok) expect(Math.min(...newOf(r.track).map((g) => flat(g.pos, [48, 2.5, 48])))).toBeGreaterThan(NEAR_M);
    }, 60000);

    it('the same link lays the same course again (the variants are the seed\'s own)', () => {
        const a = planCourse(input(field, at(1, EDGE), base));
        const b = planCourse(input(field, at(1, EDGE), base));
        expect(a.ok && b.ok).toBe(true);
        if (a.ok && b.ok) expect(JSON.stringify(b.track.gates)).toBe(JSON.stringify(a.track.gates));
    }, 60000);
});
