// lane fix-gen3 S3: the start pose never looks at another gate's frame nearer than gate 1 (lane n-route2's review DOUBT).
import { describe, expect, it } from 'vitest';
import { courseStartPose, craftScaleOf, frameRadiusOf, levelLimits, routeGates, startPose } from '../src/route';
import type { RouteGate } from '../src/route';
import type { SceneTransform, TrackFile } from '../src/types';

type V3 = [number, number, number];

/** the measure written out here on purpose (route.ts gatesInStartCone is the generator's copy): another gate counts when its
 *  centre is within 6 m of the start, nearer than gate 1, and at most 45 deg plus atan(frame radius / distance) off the heading */
function before(gates: readonly RouteGate[], pose: { pos: V3; yawDeg: number }): number[] {
    const r = (pose.yawDeg * Math.PI) / 180;
    const f = [Math.sin(r), 0, -Math.cos(r)];
    const dist = (p: readonly number[]): number => Math.hypot(p[0]! - pose.pos[0], p[1]! - pose.pos[1], p[2]! - pose.pos[2]);
    const L1 = dist(gates[0]!.pos);
    const out: number[] = [];
    gates.forEach((g, i) => {
        if (i === 0) return;
        const L = dist(g.pos);
        if (L > 6 || L >= L1) return;
        const cos = ((g.pos[0] - pose.pos[0]) * f[0]! + (g.pos[1] - pose.pos[1]) * f[1]! + (g.pos[2] - pose.pos[2]) * f[2]!) / L;
        if ((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI <= 45 + (Math.atan(g.openingM / 2 / L) * 180) / Math.PI) out.push(i);
    });
    return out;
}

// the S2 sweep's course here-spawn-medium-1141340654 (887f27aa, Here at the spawn [0, 2, 0], medium, generation 4): a
// shrunk lap of 12 gates in 1.5 m; its start [-1.475, 2.004, 0.612] yaw 67.5 had gate 12 at 1.17 m and gate 11 at 1.09 m
// before the START gate (1.50 m)
const POS: V3[] = [[-0.089, 2.004, 0.037], [0.2, 2, -0.2], [0.689, 1.995, -0.297], [1.073, 2, 0.171], [1.073, 1.998, 0.808], [0.663, 2.01, 1.218], [0.26, 2.017, 1.385], [-0.197, 2.006, 1.294], [-0.343, 1.993, 1.021], [-0.383, 1.994, 0.821], [-0.383, 2.002, 0.552], [-0.341, 2.008, 0.344]];
const RADII = [0.6, 0.307, 0.307, 0.307, 0.307, 0.6, 0.6, 0.307, 0.307, 0.307, 0.307, 0.6];
const START: V3 = [-1.475, 2.004, 0.612];
const toG1 = POS[0]!.map((v, k) => v - START[k]!) as V3;
const L = Math.hypot(...toG1);
const N = toG1.map((v) => v / L) as V3;
const gates: RouteGate[] = POS.map((pos, i) => ({ pos, normal: i === 0 ? N : [0, 0, -1], openingM: 2 * RADII[i]! }));
const limits = { ...levelLimits('medium', 1, true), straightM: 0 };

// the square-frame case: gate 1 a ring at [0, 2, 0] crossed toward -z, the level's start WANT m behind it facing -z; gate 2
// a square 1 m from that start at 66 deg off the heading
const IDENTITY: SceneTransform = [1, 0, 0, 0];
const WANT = Math.max(levelLimits('beginner', craftScaleOf(0.1), false).straightM, 1.5);
const A = (66 * Math.PI) / 180;
function squareTrack(): TrackFile {
    return {
        id: 'fix-gen3-square', laps: 1, transform: IDENTITY,
        gates: [
            { id: 'g0', shape: { kind: 'ring', diameter: 0.614, tube: 0.05 }, pos: [0, 2, 0], quat: [1, 0, 0, 0], direction: 'forward' },
            { id: 'g1', shape: { kind: 'square', side: 0.614, bar: 0.04 }, pos: [Math.sin(A), 2, WANT - Math.cos(A)], quat: [1, 0, 0, 0], direction: 'forward' }
        ]
    } as unknown as TrackFile;
}
/** the measure of before() over a track's frames: the frame radius written out (outer half side times sqrt 2, ring outer edge) */
function beforeFrames(track: TrackFile, pose: { pos: V3; yawDeg: number }): number[] {
    const gs: RouteGate[] = track.gates.map((g) => {
        const s = g.shape as { kind: string; side?: number; bar?: number; diameter?: number; tube?: number };
        const r = s.kind === 'ring' ? s.diameter! / 2 + s.tube! / 2 : (s.side! / 2 + s.bar!) * Math.SQRT2;
        return { pos: g.pos as V3, normal: [0, 0, -1], openingM: 2 * r };
    });
    return before(gs, pose);
}

describe('start pose and the camera cone (fix-gen3 S3)', () => {
    it('the recorded course had gates before START at the old pose (the case is real)', () => {
        expect(L).toBeCloseTo(1.5, 2);
        expect(before(gates, { pos: START, yawDeg: 67.5 }).length).toBeGreaterThan(0);
    });

    it('a shrunk lap: the start moves nearer gate 1 on its approach until no other gate stands before it', () => {
        for (const clear of [null, () => true]) {
            const p = startPose(gates, limits, clear)!;
            expect(before(gates, p as { pos: V3; yawDeg: number })).toEqual([]);
            const d = p.pos.map((v, k) => POS[0]![k]! - v);
            const back = Math.hypot(...d);
            expect(back).toBeGreaterThanOrEqual(0.25 - 1e-9);
            expect(back).toBeLessThan(1.5);
            // on gate 1's approach line, facing it
            expect(d[0]! / back).toBeCloseTo(N[0], 6);
            expect(d[2]! / back).toBeCloseTo(N[2], 6);
            expect(p.yawDeg).toBeCloseTo((Math.atan2(N[0], -N[2]) * 180) / Math.PI, 6);
        }
    });

    it('a shorter place the walls block is not taken', () => {
        // the walls let only the old 1.5 m straight and anything under 0.6 m through
        const clear = (a: readonly number[]): boolean => {
            const b = Math.hypot(a[0]! - POS[0]![0], a[1]! - POS[0]![1], a[2]! - POS[0]![2]);
            return b > 1.4 || b < 0.6;
        };
        const p = startPose(gates, limits, clear)!;
        const back = Math.hypot(...p.pos.map((v, k) => POS[0]![k]! - v));
        expect(back).toBeLessThan(0.6);
        expect(before(gates, p as { pos: V3; yawDeg: number })).toEqual([]);
    });

    // lane fix-gen3 S3 run 3: the camera sees a gate's FRAME, not its opening. A square of side 0.614 m and bar 0.04 m 1 m
    // before the start at 66 deg off the heading: its opening (0.307 m, 45 + 17.1 deg) is out of the cone, its outer corner
    // ((0.307 + 0.04) * sqrt 2 = 0.491 m, 45 + 26.1 deg) is in it. The page's own call (courseStartPose) must move the start.
    it('the frame radius is the outer edge a camera sees', () => {
        expect(frameRadiusOf({ kind: 'ring', diameter: 0.614, tube: 0.05 })).toBeCloseTo(0.332, 9);
        expect(frameRadiusOf({ kind: 'square', side: 0.614, bar: 0.04 })).toBeCloseTo(0.347 * Math.SQRT2, 9);
        expect(frameRadiusOf({ kind: 'cube-frame', side: 0.614, bar: 0.04 })).toBeCloseTo(0.347 * Math.SQRT2, 9);
        expect(routeGates(squareTrack(), IDENTITY)[1]!.frameM).toBeCloseTo(0.347 * Math.SQRT2, 9);
    });

    it("a square frame's corner before START moves the page's start (courseStartPose)", () => {
        const track = squareTrack();
        const old = { pos: [0, 2, WANT] as V3, yawDeg: 0 };
        expect(beforeFrames(track, old)).toEqual([1]);
        const p = courseStartPose(track, IDENTITY, 'beginner', 0.1)!;
        expect(beforeFrames(track, p as { pos: V3; yawDeg: number })).toEqual([]);
        expect(p.pos[2]).toBeLessThan(WANT);
        expect(p.pos[2]).toBeGreaterThanOrEqual(0.25 - 1e-9);
        expect(p.pos[0]).toBeCloseTo(0, 9);
        expect(p.yawDeg).toBeCloseTo(0, 9);
    });

    it('a course with nothing before START keeps the level straight it had', () => {
        const line: RouteGate[] = [0, 1, 2, 3].map((k) => ({ pos: [0, 2, -6 * k] as V3, normal: [0, 0, -1] as V3, openingM: 1.2 }));
        const want = Math.max(levelLimits('beginner', 1, true).straightM, 1.5);
        const p = startPose(line, levelLimits('beginner', 1, true), () => true)!;
        expect(p.pos[2]).toBeCloseTo(want, 9);
        expect(p.yawDeg).toBeCloseTo(0, 9);
    });
});
