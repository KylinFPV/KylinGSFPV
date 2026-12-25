// Lane n-route S1: the route contract (t7 plan Part C 1, 7): the level table, the limits, the gates of a track, the
// route's sampling and the start pose. The later stages add their own route*.test.ts files.
import { describe, expect, it } from 'vitest';
import { LEVEL_TABLE, ROUTE_STEP_M, START_MIN_M, angleDeg, levelLimits, route, routeAtan2, routeGates, startPose, yawOfDir } from '../src';
import type { RouteGate, TrackFile } from '../src';

const gate = (pos: [number, number, number], normal: [number, number, number], openingM = 1.5): RouteGate => ({ pos, normal, openingM });

describe('n-route contract', () => {
    it('the level table is the brief\'s table at the 5 inch scale', () => {
        expect(LEVEL_TABLE.beginner).toMatchObject({ gatesMin: 11, gatesMax: 13, maxTurnDeg: 35, minRadiusM: 8, straightM: 6, maxClimbM: 0.5, clearanceM: 2, lapMinM: 200, lapMaxM: 320, openingScale: 1.5 });
        expect(LEVEL_TABLE.medium).toMatchObject({ gatesMin: 8, gatesMax: 12, maxTurnDeg: 90, minRadiusM: 4, straightM: 3, maxClimbM: 2, clearanceM: 1.2, lapMinM: 120, lapMaxM: 250, openingScale: 1 });
        expect(LEVEL_TABLE.pro).toMatchObject({ gatesMin: 12, gatesMax: 20, maxTurnDeg: 180, minRadiusM: 2, straightM: 0, clearanceM: 0.6, lapMinM: 200, lapMaxM: 500, openingScale: 0.8, hardTurnsMin: 2, dives: true });
    });

    it('levelLimits scales lengths by the craft, never turns', () => {
        expect(levelLimits('beginner', 1, true)).toEqual({ minRadiusM: 8, straightM: 6, clearanceM: 2, maxTurnDeg: 35, maxClimbM: 0.5, closed: true });
        const big = levelLimits('medium', 2, false);
        expect(big).toEqual({ minRadiusM: 8, straightM: 6, clearanceM: 2.4, maxTurnDeg: 90, maxClimbM: 4, closed: false });
        expect(levelLimits('pro', Number.NaN, true).minRadiusM).toBe(2);
    });

    it('deterministic angles match the library within 1e-9', () => {
        for (const [y, x] of [[0, 1], [1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1], [0.3, -2], [5, 0.01], [-0.2, -0.0001]] as const) {
            expect(Math.abs(routeAtan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-9);
        }
        expect(angleDeg([1, 0, 0], [0, 0, 1])).toBeCloseTo(90, 9);
        expect(angleDeg([1, 0, 0], [-1, 0, 0])).toBeCloseTo(180, 9);
        expect(yawOfDir([0, 0, -1])).toBeCloseTo(0, 9);
        expect(yawOfDir([1, 0, 0])).toBeCloseTo(90, 9);
    });

    it('routeGates: flown centres, the crossing direction, openings; obstacles without an opening left out', () => {
        const h = Math.SQRT1_2;
        const track = {
            transform: [2, 10, 0, -5],
            gates: [
                { id: 'a', shape: { kind: 'ring', diameter: 1, tube: 0.05 }, pos: [1, 2, 3], quat: [1, 0, 0, 0], direction: 'forward' },
                { id: 'p', shape: { kind: 'pillar', radius: 0.2, height: 3 }, pos: [0, 0, 0], quat: [1, 0, 0, 0], direction: 'any' },
                { id: 'b', shape: { kind: 'square', side: 1.2, bar: 0.05 }, pos: [0, 1, 0], quat: [h, 0, h, 0], direction: 'forward' }
            ]
        } as unknown as TrackFile;
        const g = routeGates(track);
        expect(g.length).toBe(2);
        expect(g[0]!.pos).toEqual([12, 4, 1]);
        expect(g[0]!.normal.map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([0, 0, -1]);
        expect(g[0]!.openingM).toBe(2);
        expect(g[1]!.normal[0]).toBeCloseTo(-1, 9);
        expect(g[1]!.openingM).toBeCloseTo(2.4, 9);
        expect(routeGates(track, [1, 0, 0, 0])[0]!.pos).toEqual([1, 2, 3]);
    });

    it('route: points every 0.5 m at most, s from gate 0, closed back to gate 0, unit tangents', () => {
        const gates = [gate([0, 1, 0], [0, 0, -1]), gate([0, 1, -10], [1, 0, 0]), gate([10, 1.3, -10], [0, 0, 1])];
        const lim = levelLimits('beginner', 1, true);
        const r = route(gates, lim);
        expect(r.legs.map((l) => [l.from, l.to])).toEqual([[0, 1], [1, 2], [2, 0]]);
        expect(r.lengthM).toBeGreaterThanOrEqual(10 + 10 + Math.sqrt(200));
        expect(r.points[0]!.s).toBe(0);
        for (let i = 1; i < r.points.length; i++) {
            const a = r.points[i - 1]!.pos;
            const b = r.points[i]!.pos;
            expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeLessThanOrEqual(ROUTE_STEP_M + 1e-9);
            expect(r.points[i]!.s).toBeGreaterThanOrEqual(r.points[i - 1]!.s);
            expect(Math.hypot(...r.points[i]!.tangent)).toBeCloseTo(1, 9);
        }
        expect(r.points[r.points.length - 1]!.pos).toEqual([0, 1, 0]);
        expect(r.legs[0]!.climbM).toBe(0);
        expect(r.legs[1]!.climbM).toBeCloseTo(0.3, 9);
        const open = route(gates, { ...lim, closed: false });
        expect(open.legs.length).toBe(2);
        expect(route([], lim)).toEqual({ points: [], legs: [], lengthM: 0 });
        expect(route(gates, lim)).toEqual(r);
    });

    it('startPose: the level\'s straight before gate 0, facing it; null without gates', () => {
        const gates = [gate([4, 2, 0], [1, 0, 0])];
        const p = startPose(gates, levelLimits('beginner', 1, true))!;
        expect(p.pos[0]).toBeCloseTo(-2, 9);
        expect(p.pos[1]).toBe(2);
        expect(p.yawDeg).toBeCloseTo(90, 9);
        const pro = startPose(gates, levelLimits('pro', 1, true))!;
        expect(pro.pos[0]).toBeCloseTo(4 - START_MIN_M, 9);
        expect(startPose([], levelLimits('pro', 1, true))).toBeNull();
    });
});
