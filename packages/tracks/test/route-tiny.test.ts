// Lane n-route S5b run 3: a scan too small for the level's lap still gets a route course (the brief: keep the turn and
// height rules, shrink the lap, never refuse). The 12-scene audit found a refusal on Winter Garden beginner (7a475d38,
// NO-ROOM after 122 s): the compact scales stopped at 0.85^10 = 0.197, and a 5 inch beginner lap spans about 116 m, so the
// garden's core zone never held one. Now the scales go on to 0.85^17, those tiny laps are tried after every opening
// (smallest opening first) and their clearance shrinks with them under TINY_SCALE. The real-scan proof is the audit
// (gen4-place-audit --levels --scenes 7a475d38: bc a route course).
import { describe, expect, it } from 'vitest';
import { SCALE_STEP, SCALE_STEPS, TINY_SCALE, levelLimits, routePasses, routeSizes, shrunkLimits } from '../src';
import type { RouteSize } from '../src';

describe('shrunkLimits under TINY_SCALE', () => {
    const lim = levelLimits('beginner', 1, true);
    it('keeps the clearance down to TINY_SCALE', () => {
        expect(shrunkLimits(lim, 0.5).clearanceM).toBe(lim.clearanceM);
        expect(shrunkLimits(lim, TINY_SCALE).clearanceM).toBe(lim.clearanceM);
    });
    it('shrinks it by scale / TINY_SCALE under it (continuous at TINY_SCALE); turns and climbs stay', () => {
        const s = TINY_SCALE / 2;
        const t = shrunkLimits(lim, s);
        expect(t.clearanceM).toBeCloseTo(lim.clearanceM / 2, 9);
        expect(shrunkLimits(lim, TINY_SCALE * 0.999999).clearanceM).toBeCloseTo(lim.clearanceM, 4);
        expect(t.maxTurnDeg).toBe(lim.maxTurnDeg);
        expect(t.maxClimbM).toBe(lim.maxClimbM);
        expect(t.minRadiusM).toBeCloseTo(lim.minRadiusM * s, 9);
    });
});

describe('the compact sizes reach a lap small enough for a 20 m room', () => {
    it('go on under TINY_SCALE to 0.85^17 (a 116 m beginner lap down to about 7 m)', () => {
        const s = routeSizes(false, 21, 0).map((z) => (z.kind === 'scale' ? z.s : NaN));
        expect(s.length).toBe(SCALE_STEPS + 1);
        expect(Math.min(...s)).toBeLessThan(TINY_SCALE * SCALE_STEP * SCALE_STEP);
        expect(116 * Math.min(...s)).toBeLessThan(8);
    });
});

describe('routePasses', () => {
    const openings = [3.6, 2.7, 2.02, 1.52, 1.44];
    const sizes: RouteSize[] = routeSizes(false, 21, 0);
    const passes = routePasses(openings, sizes);
    const tiny = (z: RouteSize): boolean => z.kind === 'scale' && z.s < TINY_SCALE - 1e-9;
    it('first every opening, largest first, with the sizes down to TINY_SCALE only', () => {
        const first = passes.slice(0, openings.length);
        expect(first.map((p) => p.opening)).toEqual(openings);
        for (const p of first) {
            expect(p.ladder.some(tiny)).toBe(false);
            expect(p.ladder.length).toBe(11);
        }
    });
    it('then the laps under TINY_SCALE, the smallest opening first (no 3.6 m gate on a 6 m lap while a smaller one fits)', () => {
        const rest = passes.slice(openings.length);
        expect(rest.map((p) => p.opening)).toEqual([...openings].reverse());
        for (const p of rest) expect(p.ladder.every(tiny)).toBe(true);
    });
    it('a ladder without tiny sizes has one pass per opening', () => {
        expect(routePasses(openings, sizes.filter((z) => !tiny(z))).length).toBe(openings.length);
    });
});
