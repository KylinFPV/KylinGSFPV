// Lane n-route2 S3 (left item 3): the editor's Save check of a route course. The generator accepts a path-first course by
// its gates and its route (plan.ts layByRoute, routeHolds); the editor's wallsCheck held it to the walk's straight-leg rule
// and blocked Save on a generated course the pilot never touched (eb5f51dc medium g4: 39.4 deg off). The check now holds a
// route course to its route (editor.ts routeAccepted): an untouched one saves, a gate turned round still does not.
import { describe, expect, it } from 'vitest';
import { checkTrack, courseAnchor, marginOf, planCourse, reportProblems, upgradeTrack, wallsCheck } from '../src';
import type { CourseRequest, PlanInput, TrackFile, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FRINGE_SPAWN, fringeField } from './scan-worlds';

const WHOOP_R = 0.0425;
const input = (walls: VoxelCollision, request: CourseRequest): PlanInput => ({
    walls, transform: IDENTITY, spawn: [FRINGE_SPAWN[0], FRINGE_SPAWN[1], FRINGE_SPAWN[2]], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, keep: null
});
const directions = (t: TrackFile, walls: VoxelCollision): string[] =>
    wallsCheck(walls, IDENTITY, marginOf(t), WHOOP_R)(upgradeTrack(t)).filter((p) => p.code === 'gate-direction').map((p) => (p.code === 'gate-direction' ? p.gate : ''));

describe('n-route2 S3: the editor holds a route course to its route', () => {
    const field = fringeField();
    const planned = planCourse(input(field, { seed: 2, level: 'medium', spread: 'compact', anyQuality: false, anchor: courseAnchor(FRINGE_SPAWN), generation: 3 }));
    const base = planned.ok ? planned.track : null;
    /** the gates the walk's straight-leg rule finds off their axis on the untouched course */
    const off = base ? reportProblems(checkTrack(base, field, IDENTITY, marginOf(base), false)).filter((p) => p.code === 'gate-direction') : [];

    it('the route course is laid and its straight legs break the walk rule somewhere (else this proves nothing)', () => {
        expect(base?.generator?.version.startsWith('6.')).toBe(true);
        expect(off.length).toBeGreaterThan(0);
    });

    it('untouched: no gate-direction problem, so Save is not blocked', () => {
        expect(directions(base!, field)).toEqual([]);
    });

    it('any other course (the same gates, not a route course) keeps the walk rule', () => {
        const walk: TrackFile = { ...base!, generator: { ...base!.generator!, version: '5.mc.v0' } };
        expect(directions(walk, field).length).toBe(off.length);
    });

    it('a gate turned round: the route cannot fly it, the problem stands', () => {
        const i = 2;
        const q = base!.gates[i]!.quat;
        // a half turn about the vertical: (0, 1, 0, 0) * q
        const turned: TrackFile['gates'][number]['quat'] = [-q[2], q[3], q[0], -q[1]] as unknown as TrackFile['gates'][number]['quat'];
        const t: TrackFile = { ...base!, gates: base!.gates.map((g, n) => (n === i ? { ...g, quat: turned } : g)) };
        expect(directions(t, field)).toContain(base!.gates[i]!.id);
    });
}, 240_000);
