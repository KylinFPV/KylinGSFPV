// Integration car 9 (train 5): the generator's three inputs in one job, the anchor (w1-anchor, car 6), the dialog's choice
// Here / Whole scan / Add here (w1-dialog, car 7; fix-live7's near rule for Add here) and the splat mass map (w1-forbid):
// - from a poorly scanned place (the fringe, FAR) Here and Whole scan lay no gate on a forbidden tile and begin at the
//   nearest allowed tile (the anchor moved by the map), the link says '.m2';
// - Add here by the drone in the village with the map over a map-laid course keeps every old gate, lays a new one within
//   ADD_NEAR_M (fix-live7) and none on a forbidden tile (w1-forbid), and its link names the map for the added part;
// - the link of the whole thing (base + add) parsed in a fresh call lays the very same gates (the page's replay:
//   course.ts lays the base, then each add with the course so far as `keep`);
// - an old link (no marker: the roughness filter) with an Add here part still lays its near gate (fix-live7 on the old path).
// Negative control: on car 8's head (no map, no near rule) the file does not run (no FORBID_SHARE, splatDensity).
import { describe, expect, it } from 'vitest';
import { FORBID_SHARE, addedLinkId, allowedTiles, analyzeScan, courseAnchor, courseLinkId, densityFootprint, parseCourseLink, planCourse, scanTile, splatDensity } from '../src';
import type { CourseRequest, PlanInput, SplatColumns, SplatDensity, TrackFile, Vec3 } from '../src';
import { IDENTITY } from './worlds';
import { FRINGE_SPAWN, fringeField, gatesHash } from './scan-worlds';

const WHOOP_R = 0.0425;
const NEAR_M = 10;
const field = fringeField();
const scan = analyzeScan(field, IDENTITY);

/** as forbid.test.ts: opaque splats every 0.5 m over the village (x, z 0-60), thin and faint ones every 4 m elsewhere */
function fringeSplats(): SplatColumns {
    const x: number[] = [], z: number[] = [], opacity: number[] = [];
    for (let i = 0; i < 200; i++)
        for (let j = 0; j < 200; j++) {
            const px = 0.25 + i * 0.5, pz = 0.25 + j * 0.5;
            const dense = px < 60 && pz < 60;
            if (!dense && (i % 8 !== 0 || j % 8 !== 0)) continue;
            x.push(-px);
            z.push(pz);
            opacity.push(dense ? 2 : -1);
        }
    return { x, z, opacity };
}

const map: SplatDensity = splatDensity(fringeSplats(), densityFootprint(field));
const allowed = allowedTiles(scan, map, IDENTITY, FORBID_SHARE);
const forbidden = (p: readonly number[]): boolean => allowed[scanTile(scan, p as Vec3)] !== 1;
const flat = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!);
const input = (request: CourseRequest, keep: TrackFile | null, density: SplatDensity | null = map): PlanInput => ({
    walls: field, transform: IDENTITY, spawn: [FRINGE_SPAWN[0], FRINGE_SPAWN[1], FRINGE_SPAWN[2]], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, keep, density
});
const ask = (seed: number, spread: CourseRequest['spread'], at: Vec3, forbid?: CourseRequest['forbid']): CourseRequest => ({ seed, level: 'medium', spread, anyQuality: false, anchor: courseAnchor(at), ...(forbid ? { forbid } : {}) });
const FAR: Vec3 = [85, 3, 85];
const EDGE: Vec3 = [44, 2.5, 35];

describe('car 9 seam: anchor x choice x forbid map in one job', () => {
    it('the world bites: the pilot\'s far place is forbidden, the village edge is allowed', () => {
        expect(forbidden(FAR)).toBe(true);
        expect(forbidden(EDGE)).toBe(false);
    });

    for (const spread of ['compact', 'wide'] as const)
        it(`${spread === 'compact' ? 'Here' : 'Whole scan'} from the fringe: no gate forbidden, gate 1 on the good part, the link says m2`, () => {
            const r = planCourse(input(ask(3, spread, FAR, 'mass'), null));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
            expect(forbidden(r.track.gates[0]!.pos)).toBe(false);
            expect(courseLinkId(ask(3, spread, FAR, 'mass')).endsWith('.m2')).toBe(true);
        }, 120000);

    it('Add here with the map over a map-laid course: old gates kept, a new gate within 10 m, none forbidden; the link replays gate for gate', () => {
        const baseReq = ask(2, 'compact', FRINGE_SPAWN, 'mass');
        const base = planCourse(input(baseReq, null));
        expect(base.ok).toBe(true);
        if (!base.ok) return;
        const addReq = ask(1, 'compact', EDGE, 'mass');
        const added = planCourse(input(addReq, base.track));
        expect(added.ok).toBe(true);
        if (!added.ok) return;
        const old = new Set(base.track.gates.map((g) => g.pos.join(',')));
        const fresh = added.track.gates.filter((g) => !old.has(g.pos.join(',')));
        expect(added.track.gates.length - fresh.length).toBe(base.track.gates.length);
        expect(fresh.length).toBeGreaterThan(0);
        expect(Math.min(...fresh.map((g) => flat(g.pos, EDGE)))).toBeLessThanOrEqual(NEAR_M);
        expect(added.track.gates.filter((g) => forbidden(g.pos)).length).toBe(0);
        // the link, then the page's replay in a fresh call: the base, then the add with the course so far
        const id = addedLinkId(courseLinkId(baseReq), addReq)!;
        expect(id.split('_').every((part) => part.endsWith('.m2'))).toBe(true);
        const link = parseCourseLink(id);
        expect(link?.kind).toBe('request');
        if (link?.kind !== 'request') return;
        const b2 = planCourse(input(link.request, null));
        expect(b2.ok).toBe(true);
        if (!b2.ok) return;
        const a2 = planCourse(input(link.adds[0]!, b2.track));
        expect(a2.ok).toBe(true);
        if (a2.ok) expect(gatesHash(a2.track.gates)).toBe(gatesHash(added.track.gates));
    }, 240000);

    it('an old link (no marker, the roughness path) with an Add here part: the add still lays its near gate, no map read', () => {
        const baseReq = ask(2, 'compact', FRINGE_SPAWN);
        const base = planCourse(input(baseReq, null, null));
        expect(base.ok).toBe(true);
        if (!base.ok) return;
        const link = parseCourseLink(addedLinkId(courseLinkId(baseReq), ask(1, 'compact', EDGE))!);
        expect(link?.kind === 'request' && link.request.forbid === undefined && link.adds[0]!.forbid === undefined).toBe(true);
        if (link?.kind !== 'request') return;
        const a = planCourse(input(link.adds[0]!, base.track, null));
        expect(a.ok).toBe(true);
        if (!a.ok) return;
        const old = new Set(base.track.gates.map((g) => g.pos.join(',')));
        const fresh = a.track.gates.filter((g) => !old.has(g.pos.join(',')));
        expect(Math.min(...fresh.map((g) => flat(g.pos, EDGE)))).toBeLessThanOrEqual(NEAR_M);
    }, 240000);
});
