// Lane n-route S5b: 'whole scene' is never smaller than 'compact' of the same link. The audit on the 12 scenes found wide
// courses 0.58-0.99 of the compact span (1994c65c pro, 9baef54b beginner, Lublin pro): when no wide span placed, the compact
// scales were laid again in the wide box and a smaller size or another variant won there. layByRoute answers through
// notSmallerThan; the audit (gen4-place-audit --levels, rule `wide`, ratio >= 1) is the proof on the real scans.
import { describe, expect, it } from 'vitest';
import { analyticCollision } from '@gsfpv/collision';
import { GENERATOR_VERSION_ROUTE, analyzeScan, notSmallerThan, routeOverScan } from '../src';
import type { CourseRequest, PlanInput } from '../src';
import { IDENTITY } from './worlds';

describe('a compact ask with no loop in the core zone', () => {
    // 9baef54b beginner compact walked the old way although the whole scan held a route course (x0.232): planCourse now lays
    // the compact ask over the whole scan before the walk; the course keeps the asked version letters (b c)
    it('is laid over the whole scan as a route course with the asked letters', () => {
        const w = analyticCollision([-6, -1, -6], [66, 10, 66], 0.2, (x, y, z) => {
            if (x < 0 || z < 0 || x >= 60 || z >= 60) return false;
            if (y < 0) return true;
            const px = x - Math.floor(x / 12) * 12, pz = z - Math.floor(z / 12) * 12;
            return y < 6 && px >= 6 && px < 7 && pz >= 6 && pz < 7;
        });
        const request: CourseRequest = { seed: 3, level: 'beginner', spread: 'compact', anyQuality: false, anchor: null, generation: 3 };
        const input: PlanInput = { walls: w, transform: IDENTITY, spawn: [30, 1.5, 30], scene: { id: 'park', version: 1 }, created: '2026-11-26T00:00:00.000Z', craftRadiusM: 0.0425, request, elements: true };
        const laid = routeOverScan(input, analyzeScan(w, IDENTITY), 0.0425, () => false);
        expect(laid).not.toBeNull();
        const v = laid!.track.generator!.version.split('.');
        expect(v[0]).toBe(GENERATOR_VERSION_ROUTE);
        expect(v[1]).toBe('bc');
    }, 240_000);
});

describe("'whole scene' against 'compact'", () => {
    const compact = { name: 'compact', spanM: 40 };
    it('a wide course smaller than the compact one gives way to the compact one', () => {
        expect(notSmallerThan(compact, { name: 'wide', spanM: 23 })).toBe(compact);
    });
    it('no wide course placed: the compact one, never a refusal', () => {
        expect(notSmallerThan(compact, null)).toBe(compact);
    });
    it('a wide course at least as wide is kept', () => {
        const w = { name: 'wide', spanM: 64 };
        expect(notSmallerThan(compact, w)).toBe(w);
        const same = { name: 'wide', spanM: 40 };
        expect(notSmallerThan(compact, same)).toBe(same);
    });
    it('a compact ask (no compact course to compare) keeps its own answer', () => {
        const c = { name: 'c', spanM: 12 };
        expect(notSmallerThan(null, c)).toBe(c);
        expect(notSmallerThan(null, null)).toBeNull();
    });
});
