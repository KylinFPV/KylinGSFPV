// Lane n-route S5b: a lap shrunk for a small scan is the same lap smaller (straights, arcs and climbs shrink, turns stay),
// 'whole scene' tries every span down to its floor, and a course's route is drawn and judged by the limits it was laid by.
import { describe, expect, it } from 'vitest';
import { FIVE_INCH_RADIUS_M, ROUTE_VARIANTS, SCALE_STEP, courseRouteLimits, craftScaleOf, levelLimits, route, routeLayout, routeSizes, shrunkLimits } from '../src';
import type { CourseLevel, TrackFile } from '../src';

const K = craftScaleOf(FIVE_INCH_RADIUS_M);
const heightRange = (gates: readonly { readonly pos: readonly number[] }[]): number => {
    const ys = gates.map((g) => g.pos[1]!);
    return Math.max(...ys) - Math.min(...ys);
};

describe('a shrunk lap', () => {
    it.each(['beginner', 'medium', 'pro'] as CourseLevel[])('%s: every leg of a lap at 0.377 x keeps the shrunk radius and straight (Lublin medium turned at 0.37 m of 1.5)', (level) => {
        const lim = levelLimits(level, K, true);
        const s = 0.377;
        let laid = 0;
        for (let v = 0; v < ROUTE_VARIANTS; v++) {
            const L = routeLayout(level, 1, v, lim, K, s);
            if (!L) continue;
            laid++;
            const r = route(L.gates, shrunkLimits(lim, s));
            for (const leg of r.legs) {
                expect(leg.feasible).toBe(true);
                expect(leg.minRadiusM).toBeGreaterThanOrEqual(lim.minRadiusM * s - 1e-6);
                expect(leg.turnDeg).toBeLessThanOrEqual(lim.maxTurnDeg + 0.01);
            }
        }
        expect(laid).toBeGreaterThan(0);
    });

    it('pro: the climbs shrink with the lap (full climbs on a lap half the size put pro gates into the roofs on Lublin)', () => {
        const lim = levelLimits('pro', K, true);
        let checked = 0;
        for (let v = 0; v < ROUTE_VARIANTS; v++) {
            const U = routeLayout('pro', 1, v, lim, K, 1), H = routeLayout('pro', 1, v, lim, K, 0.6);
            if (!U || !H || heightRange(U.gates) < 0.5) continue;
            checked++;
            expect(heightRange(H.gates)).toBeLessThanOrEqual(0.6 * heightRange(U.gates) + 1e-6);
        }
        expect(checked).toBeGreaterThan(0);
    });
});

describe("'whole scene' sizes", () => {
    it('step down by SCALE_STEP all the way to the floor (no jump: 152 m straight to the 33 m floor on Lublin before)', () => {
        const sizes = routeSizes(true, 820, 32.7).filter((z) => z.kind === 'span').map((z) => (z.kind === 'span' ? z.m : 0));
        expect(sizes[0]).toBeCloseTo(656, 6);
        expect(sizes[sizes.length - 1]).toBeCloseTo(32.7, 6);
        for (let i = 1; i < sizes.length; i++) expect(sizes[i]! / sizes[i - 1]!).toBeGreaterThanOrEqual(SCALE_STEP - 1e-9);
    });
});

describe('courseRouteLimits', () => {
    const track = (version: string, scale?: number): TrackFile =>
        ({ generator: { name: 'gsfpv', version, seed: 1, params: scale === undefined ? { marginM: 0.1 } : { marginM: 0.1, scale } } }) as unknown as TrackFile;
    it('a path-first course shrunk to 0.5 is judged by half the radius and straight; turns and climbs stay', () => {
        const full = levelLimits('medium', K, true);
        const l = courseRouteLimits(track('6.mc.v1', 0.5), 'medium', K, true);
        expect(l.minRadiusM).toBeCloseTo(full.minRadiusM * 0.5, 9);
        expect(l.straightM).toBeCloseTo(full.straightM * 0.5, 9);
        expect(l.maxTurnDeg).toBe(full.maxTurnDeg);
        expect(l.maxClimbM).toBe(full.maxClimbM);
    });
    it("a full-size, a walked (g2) and a hand-built course fly the level's own limits", () => {
        const full = levelLimits('beginner', K, true);
        expect(courseRouteLimits(track('6.bc.v0', 1), 'beginner', K, true)).toEqual(full);
        expect(courseRouteLimits(track('5.bc', 0.5), 'beginner', K, true)).toEqual(full);
        expect(courseRouteLimits({} as TrackFile, 'beginner', K, true)).toEqual(full);
    });
});
