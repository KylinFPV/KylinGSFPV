// Lane n-route S5b run 4: a placed path-first course must hold its level once its route is pushed off the scan
// (routeHolds: route() with the walls, every leg feasible by courseRouteLimits). The 12-scene audit found ba7aa29d
// beginner compact at x0.197 with one leg bent to R0.3 m by a wall beside its join: placement tested the free space per
// cell, never the route the page draws. The real-scan proof is the audit (gen4-place-audit --levels --scenes ba7aa29d).
import { describe, expect, it } from 'vitest';
import { analyticCollision } from '@gsfpv/collision';
import { routeHolds } from '../src';
import type { TrackFile, Vec3 } from '../src';
import { IDENTITY } from './worlds';

const ring = { kind: 'ring', diameter: 1.5, tube: 0.1 };
/** two gates 40 m apart, both crossed toward -z (identity quat) */
const track = {
    transform: IDENTITY,
    laps: 1,
    gates: ([[0.5, 2, 0], [0.5, 2, -40]] as Vec3[]).map((pos) => ({ pos, quat: [0, 0, 0, 1], shape: ring })),
} as unknown as TrackFile;
const box = (lo: Vec3, hi: Vec3) => analyticCollision([-10, -1, -45], [10, 8, 5], 0.1, (x, y, z) => x >= lo[0] && x < hi[0] && y >= lo[1] && y < hi[1] && z >= lo[2] && z < hi[2]);

describe('routeHolds', () => {
    it('a straight leg in open air holds every level', () => {
        const open = box([100, 100, 100], [101, 101, 101]);
        for (const level of ['beginner', 'medium', 'pro'] as const) expect(routeHolds(track, open, IDENTITY, level, 1)).toBe(true);
    });
    it('a wall across the leg (no way round inside the clearance) does not hold', () => {
        const wall = box([-10, -1, -20.5], [10, 8, -19.5]);
        for (const level of ['beginner', 'medium', 'pro'] as const) expect(routeHolds(track, wall, IDENTITY, level, 1)).toBe(false);
    });
    it('is deterministic', () => {
        const wall = box([-0.8, 0, -20.5], [0.2, 6, -19.5]);
        expect(routeHolds(track, wall, IDENTITY, 'medium', 1)).toBe(routeHolds(track, wall, IDENTITY, 'medium', 1));
    });
});
