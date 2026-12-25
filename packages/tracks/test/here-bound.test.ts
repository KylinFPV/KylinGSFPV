// Lane fix-gen3 S2: a Here ask of generation 4 is laid by the pilot or answers 'not-here' (plan.ts HereBound); the course
// address of generation 4 is 'g4.', and a 'g3.' address keeps its generation (it lays the course it laid before).
import { describe, expect, it } from 'vitest';
import { ANCHOR_GATE_M, ROUTE_GENERATION, courseAsk, courseLinkId, hereBoundOf, hereHolds, parseCourseLink } from '../src';
import type { CourseRequest, SceneTransform, TrackFile } from '../src';

const ask = (over: Partial<CourseRequest> = {}): CourseRequest => ({ seed: 1, level: 'beginner', spread: 'compact', anyQuality: false, anchor: [0, 2, 0], forbid: 'mass', generation: 4, ...over });
const trackAt = (x: number, z: number): TrackFile => ({ gates: [{ pos: [x, 2, z] }, { pos: [x + 1, 2, z] }] }) as unknown as TrackFile;
const T: SceneTransform = [1, 0, 0, 0];

describe('fix-gen3: the Here bound', () => {
    it('a new course is asked as generation 4 and its address says g4.', () => {
        expect(ROUTE_GENERATION).toBe(4);
        expect(courseAsk('beginner', 'compact', false).generation).toBe(4);
        expect(courseLinkId({ ...ask(), seed: parseInt('iviw32', 36) })).toBe('g4.iviw32.bc.0.2.0.m2');
    });

    it('g3. and g4. addresses keep their generation; g2. stays the walk', () => {
        const g3 = parseCourseLink('g3.iviw32.bc.0.2.0.m2');
        const g4 = parseCourseLink('g4.iviw32.bc.0.2.0.m2');
        expect(g3?.kind === 'request' && g3.request.generation).toBe(3);
        expect(g4?.kind === 'request' && g4.request.generation).toBe(4);
        expect(g4?.kind === 'request' && courseLinkId(g4.request)).toBe('g4.iviw32.bc.0.2.0.m2');
        expect(g3?.kind === 'request' && courseLinkId(g3.request)).toBe('g3.iviw32.bc.0.2.0.m2');
        const g2 = parseCourseLink('g2.iviw32.bc.0.2.0.m2');
        expect(g2?.kind === 'request' && g2.request.generation).toBeUndefined();
        const add = parseCourseLink('g4.iviw32.bc.0.2.0.m2_1.mc.5.2.5.m2');
        expect(add?.kind === 'request' && add.adds[0]!.generation).toBe(4);
        expect(parseCourseLink('g5.iviw32.bc.0.2.0.m2')).toBeNull();
    });

    it('only a Here ask of generation 4 without a kept course is bound', () => {
        expect(hereBoundOf(ask(), [1, 2, 3], false)).toEqual({ at: [1, 2, 3], far: 0 });
        expect(hereBoundOf(ask({ generation: 3 }), [0, 0, 0], false)).toBeUndefined();
        expect(hereBoundOf(ask({ spread: 'wide' }), [0, 0, 0], false)).toBeUndefined();
        expect(hereBoundOf(ask({ anyQuality: true }), [0, 0, 0], false)).toBeUndefined();
        expect(hereBoundOf(ask(), [0, 0, 0], true)).toBeUndefined();
    });

    it('gate 1 within ANCHOR_GATE_M over the ground holds; a farther one is counted', () => {
        const here = hereBoundOf(ask(), [0, 2, 0], false)!;
        expect(hereHolds(trackAt(6, 7.9), T, here)).toBe(true);
        expect(hereHolds(trackAt(0, ANCHOR_GATE_M), T, here)).toBe(true);
        expect(here.far).toBe(0);
        // the live far course: gate 1 41.5 m off
        expect(hereHolds(trackAt(-41.5, 0), T, here)).toBe(false);
        expect(hereHolds(trackAt(0, 10.1), T, here)).toBe(false);
        expect(here.far).toBe(2);
        // the course frame: scale and shift (flown = s * pos + t)
        expect(hereHolds(trackAt(4, 0), [3, 0, 0, 0], here)).toBe(false);
        expect(hereHolds(trackAt(4, 0), [2, -2, 0, 0], here)).toBe(true);
        // no bound: every course holds
        expect(hereHolds(trackAt(500, 0), T, undefined)).toBe(true);
    });
});
