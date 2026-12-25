// Lane w1-forbid (design w1-diag R3, points 4 and 5): the two paths that lay what the generator laid before the splat mass map.
//   rough  an OLD link (no map marker): the base generator gate for gate, the voxel roughness filter (GOOD_Q tiers) included.
//   none   a job without the map: the base generator without the roughness filter, gate for gate (the base's courses with
//          GOOD_Q set to 0, which makes the quality rule a no-op; captured on the base w1-gentest + w1-dialog, 16567592).
// The hashes were written by `SNAP=1 npx vitest run packages/tracks/test/forbid-old.test.ts` on that base (and once more with
// GOOD_Q = 0 for 'none'); a change of either path changes a hash.
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planCourse } from '../src';
import type { CourseLevel, CourseRequest, CourseSpread, PlanInput, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FRINGE_SPAWN, cityFromAbove, fringeField, gatesHash, scannedRoom } from './scan-worlds';

const WHOOP_R = 0.0425;
const input = (walls: VoxelCollision, request: CourseRequest): PlanInput => ({
    walls, transform: IDENTITY, spawn: [0, 1, 0], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true
});

interface Case { readonly name: string; readonly walls: () => VoxelCollision; readonly level: CourseLevel; readonly spread: CourseSpread; readonly seed: number; readonly anchor: readonly [number, number, number] | null }
const CASES: readonly Case[] = [
    { name: 'room beginner compact 1', walls: scannedRoom, level: 'beginner', spread: 'compact', seed: 1, anchor: null },
    { name: 'room pro wide 2', walls: scannedRoom, level: 'pro', spread: 'wide', seed: 2, anchor: null },
    { name: 'city medium compact 3', walls: cityFromAbove, level: 'medium', spread: 'compact', seed: 3, anchor: null },
    { name: 'city pro wide 2', walls: cityFromAbove, level: 'pro', spread: 'wide', seed: 2, anchor: null },
    { name: 'fringe medium compact 1 at the camera', walls: fringeField, level: 'medium', spread: 'compact', seed: 1, anchor: FRINGE_SPAWN },
    { name: 'fringe beginner wide 2 at the camera', walls: fringeField, level: 'beginner', spread: 'wide', seed: 2, anchor: FRINGE_SPAWN },
    { name: 'fringe pro compact 3, an old link without anchor', walls: fringeField, level: 'pro', spread: 'compact', seed: 3, anchor: null }
];

/** the base's courses: [rough, none] per case */
const BASE: Readonly<Record<string, readonly [string, string]>> = {
    'room beginner compact 1': ['5:ab15478e', '5:ab15478e'],
    'room pro wide 2': ['15:ed33efbb', '14:f80eafa2'],
    'city medium compact 3': ['8:d55554e9', '8:d55554e9'],
    'city pro wide 2': ['15:2f1b14a7', '15:8a15ce4f'],
    'fringe medium compact 1 at the camera': ['14:8d256766', '14:aded7525'],
    'fringe beginner wide 2 at the camera': ['8:f4a96105', '8:2facbcfb'],
    'fringe pro compact 3, an old link without anchor': ['8:5e63c40e', '8:5e63c40e']
};

const SNAP = typeof process !== 'undefined' && process.env.SNAP === '1';
const walled = new Map<() => VoxelCollision, VoxelCollision>();
const wallsOf = (f: () => VoxelCollision): VoxelCollision => walled.get(f) ?? (walled.set(f, f()), walled.get(f)!);

describe('w1-forbid: an old link and a job without the map lay the base\'s courses gate for gate', () => {
    for (const c of CASES)
        it(c.name, () => {
            const req: CourseRequest = { seed: c.seed, level: c.level, spread: c.spread, anyQuality: false, anchor: c.anchor };
            const rough = planCourse(input(wallsOf(c.walls), req));
            const none = planCourse(input(wallsOf(c.walls), { ...req, forbid: 'none' }));
            const got: [string, string] = [rough.ok ? gatesHash(rough.track.gates) : 'refused', none.ok ? gatesHash(none.track.gates) : 'refused'];
            if (SNAP) {
                appendFileSync(process.env.SNAP_FILE!, `    ${JSON.stringify(c.name)}: ${JSON.stringify(got)},\n`);
                return;
            }
            expect(got).toEqual(BASE[c.name]);
            // the old link keeps its own id: no map marker
            if (rough.ok) expect(/\.(m\d+|n)$/.test(rough.track.id)).toBe(false);
        });
});
