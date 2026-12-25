// Lane n-route S3 (t7 plan Part C 1): route() for real. Through each gate centre along its normal with a straight piece,
// joins never tighter than the level's radius where the gates allow it (else the tightest join, the leg feasible: false),
// closed for laps, pushed off the scan when the walls are given; pure and deterministic.
import { describe, expect, it } from 'vitest';
import { analyticCollision } from '@gsfpv/collision';
import { ROUTE_STEP_M, levelLimits, route } from '../src';
import type { Route, RouteGate, RouteLimits, Vec3 } from '../src';
import { IDENTITY } from './worlds';

const gate = (pos: Vec3, normal: Vec3, openingM = 1.5): RouteGate => ({ pos, normal, openingM });
const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const LIM: RouteLimits = { minRadiusM: 4, straightM: 2, clearanceM: 1, maxTurnDeg: 180, maxClimbM: 5, closed: false };

/** A square lap 40 m a side, a gate in the middle of each side crossed along it (counter-clockwise from above). */
const SQUARE: RouteGate[] = [gate([20, 2, 0], [0, 0, -1]), gate([0, 2, -20], [-1, 0, 0]), gate([-20, 2, 0], [0, 0, 1]), gate([0, 2, 20], [1, 0, 0])];

function spacingOk(r: Route): void {
    expect(r.points[0]!.s).toBe(0);
    for (let i = 1; i < r.points.length; i++) {
        const d = dist(r.points[i - 1]!.pos, r.points[i]!.pos);
        expect(d).toBeLessThanOrEqual(ROUTE_STEP_M + 1e-9);
        expect(r.points[i]!.s - r.points[i - 1]!.s).toBeCloseTo(d, 9);
        expect(Math.hypot(...r.points[i]!.tangent)).toBeCloseTo(1, 9);
    }
    expect(r.lengthM).toBeCloseTo(r.points[r.points.length - 1]!.s, 9);
}

/** A deterministic scatter of gates (LCG) for the radius property. */
function scatter(seed: number, count: number): RouteGate[] {
    let x = seed;
    const rnd = (): number => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    const out: RouteGate[] = [];
    for (let i = 0; i < count; i++) {
        const a = rnd() * 6.283;
        out.push(gate([rnd() * 60 - 30, 1 + rnd() * 3, rnd() * 60 - 30], [Math.cos(a), 0, Math.sin(a)]));
    }
    return out;
}

describe('n-route S3: route()', () => {
    it('passes every gate centre along its normal, with the straight piece out of it', () => {
        const lim = levelLimits('medium', 1, true);
        const r = route(SQUARE, lim);
        for (const g of SQUARE) {
            const at = r.points.filter((p) => dist(p.pos, g.pos) < 1e-9);
            expect(at.length).toBeGreaterThanOrEqual(1);
            for (const p of at) expect(dot(p.tangent, g.normal)).toBeCloseTo(1, 9);
            const out: Vec3 = [g.pos[0] + g.normal[0] * lim.straightM, g.pos[1], g.pos[2] + g.normal[2] * lim.straightM];
            const p = r.points.find((q) => dist(q.pos, out) < 1e-9);
            expect(p, 'the straight piece ends on the route').toBeDefined();
            expect(dot(p!.tangent, g.normal)).toBeCloseTo(1, 9);
        }
        spacingOk(r);
        expect(r.legs.map((l) => [l.from, l.to])).toEqual([[0, 1], [1, 2], [2, 3], [3, 0]]);
        expect(r.points[r.points.length - 1]!.pos).toEqual(SQUARE[0]!.pos);
    });

    it('joins as wide as the gates allow: the square lap turns at 8 m or more, every leg feasible at medium', () => {
        const r = route(SQUARE, levelLimits('medium', 1, true));
        for (const l of r.legs) {
            expect(l.turnDeg).toBeCloseTo(90, 6);
            expect(l.minRadiusM).toBeGreaterThanOrEqual(8 - 1e-6);
            expect(l.feasible).toBe(true);
        }
        // beginner's 35 deg turn limit marks the same corners infeasible
        expect(route(SQUARE, levelLimits('beginner', 1, true)).legs.every((l) => !l.feasible)).toBe(true);
    });

    it('the radius is never under the limit on a feasible leg (scattered gates, three levels)', () => {
        let feasible = 0;
        let infeasible = 0;
        for (const level of ['beginner', 'medium', 'pro'] as const) {
            for (let seed = 1; seed <= 6; seed++) {
                const lim = levelLimits(level, 1, true);
                const r = route(scatter(seed * 7919, 6), lim);
                spacingOk(r);
                for (const [i, l] of r.legs.entries()) {
                    const kMax = Math.max(...r.points.filter((p) => p.leg === i).map((p) => p.curvature));
                    expect(kMax).toBeLessThanOrEqual(1 / l.minRadiusM + 1e-9);
                    if (l.feasible) {
                        feasible++;
                        expect(l.minRadiusM).toBeGreaterThanOrEqual(lim.minRadiusM * (1 - 1e-6));
                        expect(l.turnDeg).toBeLessThanOrEqual(lim.maxTurnDeg + 1e-6);
                    } else infeasible++;
                }
            }
        }
        expect(feasible).toBeGreaterThan(0);
        expect(infeasible).toBeGreaterThan(0);
    });

    it('a hairpin pair too close is infeasible (its tightest join reported); the same hairpin wide enough is feasible', () => {
        const tight = route([gate([0, 2, 0], [0, 0, -1]), gate([2, 2, 0], [0, 0, 1])], LIM);
        expect(tight.legs[0]!.feasible).toBe(false);
        expect(tight.legs[0]!.minRadiusM).toBeLessThan(LIM.minRadiusM);
        expect(tight.legs[0]!.minRadiusM).toBeGreaterThan(0.5);
        expect(tight.legs[0]!.turnDeg).toBeCloseTo(180, 6);
        const wide = route([gate([0, 2, 0], [0, 0, -1]), gate([12, 2, 0], [0, 0, 1])], LIM);
        expect(wide.legs[0]!.feasible).toBe(true);
        expect(wide.legs[0]!.minRadiusM).toBeGreaterThanOrEqual(LIM.minRadiusM);
    });

    it('a climb over the limit makes a leg infeasible', () => {
        const r = route([gate([0, 1, 0], [0, 0, -1]), gate([0, 4, -30], [0, 0, -1])], { ...LIM, maxClimbM: 2 });
        expect(r.legs[0]!.climbM).toBeCloseTo(3, 9);
        expect(r.legs[0]!.feasible).toBe(false);
    });

    it('is pure: the same gates give the same points; open courses end at the last gate', () => {
        const g = scatter(424242, 7);
        expect(route(g, levelLimits('pro', 1, true))).toEqual(route(g, levelLimits('pro', 1, true)));
        const open = route(g, levelLimits('pro', 1, false));
        expect(open.legs.length).toBe(6);
        expect(open.points[open.points.length - 1]!.pos).toEqual(g[6]!.pos);
    });

    it('is pushed off the scan to the clearance when the walls are given', () => {
        // a pillar 1 m square standing 0.3 m beside the straight line between two gates 40 m apart
        const lo: Vec3 = [-0.8, 0, -20.5];
        const hi: Vec3 = [0.2, 6, -19.5];
        const col = analyticCollision([-10, -1, -45], [10, 8, 5], 0.1, (x, y, z) => x >= lo[0] && x < hi[0] && y >= lo[1] && y < hi[1] && z >= lo[2] && z < hi[2]);
        const gates = [gate([0.5, 2, 0], [0, 0, -1]), gate([0.5, 2, -40], [0, 0, -1])];
        const lim: RouteLimits = { ...LIM, clearanceM: 1.2 };
        const o = { x: 0, y: 0, z: 0 };
        const touches = (r: Route): number => r.points.filter((p) => col.querySphere(p.pos[0], p.pos[1], p.pos[2], lim.clearanceM * 0.95, o)).length;
        const bare = route(gates, lim);
        expect(touches(bare)).toBeGreaterThan(0);
        const off = route(gates, lim, { col, transform: IDENTITY });
        expect(touches(off)).toBe(0);
        expect(off.legs[0]!.feasible).toBe(true);
        expect(off.legs[0]!.minRadiusM).toBeGreaterThanOrEqual(lim.minRadiusM);
        spacingOk(off);
        expect(off).toEqual(route(gates, lim, { col, transform: IDENTITY }));
        // the gates themselves never move
        expect(off.points[0]!.pos).toEqual(gates[0]!.pos);
        expect(off.points.some((p) => dist(p.pos, gates[1]!.pos) < 1e-9)).toBe(true);
    });
});
