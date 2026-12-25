// Lane w1-dialog (train 5, R2 of designs/w1-diag.md; the owner's brief line 667, idea c): Add here. A course laid at the
// author's camera (Here), the drone flown 28 m to the far street of the village, Add here: the old gates stay gate for gate,
// new gates stand round the drone, the ring is closed and proven, and the link lays the very same course again.
// Negative control: on w1-anchor (the base) PlanInput.keep is ignored and the course from the drone replaces the old one.
import { describe, expect, it } from 'vitest';
import { ADD_SEP, MAX_ADDS, SERVER_MAX_GATES, addedLinkId, checkTrack, courseAnchor, courseLinkId, joinCourses, legsWithinServer, marginOf, parseCourseLink, planCourse } from '../src';
import type { CourseRequest, PlanInput, TrackFile, VoxelCollision } from '../src';
import { IDENTITY } from './worlds';
import { FRINGE_MOVED, FRINGE_SPAWN, fringeField } from './scan-worlds';

const WHOOP_R = 0.0425;
const input = (walls: VoxelCollision, request: CourseRequest, keep: TrackFile | null = null): PlanInput => ({
    walls, transform: IDENTITY, spawn: [FRINGE_SPAWN[0], FRINGE_SPAWN[1], FRINGE_SPAWN[2]], scene: { id: 'abcdef12', version: 1 }, created: '2026-11-19T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, keep
});
const at = (seed: number, anchor: readonly [number, number, number]): CourseRequest => ({ seed, level: 'medium', spread: 'compact', anyQuality: false, anchor: courseAnchor(anchor) });
const flat = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!);

describe('w1-dialog Add here: the kept course stays, more gates round the drone, the ring closed again', () => {
    const field = fringeField();
    const here = planCourse(input(field, at(2, FRINGE_SPAWN)));
    const base = here.ok ? here.track : null;
    const add = at(5, FRINGE_MOVED);
    const added = base ? planCourse(input(field, add, base)) : null;
    const joined = added?.ok ? added.track : null;

    it('the base course (Here at the camera) and the added one are laid', () => {
        expect(base).not.toBeNull();
        expect(added?.ok).toBe(true);
    });

    it('the old gates stay where they were, gate for gate (position, turn, shape), in their order', () => {
        if (!base || !joined) throw new Error('no course');
        expect(joined.gates.length).toBeGreaterThan(base.gates.length);
        const key = (g: TrackFile['gates'][number]): string => JSON.stringify([g.pos, g.quat, g.shape, g.direction]);
        const keys = joined.gates.map(key);
        let from = 0;
        for (const g of base.gates) {
            const i = keys.indexOf(key(g), from);
            expect(i).toBeGreaterThanOrEqual(from);
            from = i + 1;
        }
        expect(joined.start).toEqual(base.start);
    });

    it('the new gates stand round the drone: one within 10 m of it', () => {
        if (!base || !joined) throw new Error('no course');
        const old = new Set(base.gates.map((g) => JSON.stringify(g.pos)));
        const fresh = joined.gates.filter((g) => !old.has(JSON.stringify(g.pos)));
        expect(fresh.length).toBeGreaterThan(0);
        expect(Math.min(...fresh.map((g) => flat(g.pos, FRINGE_MOVED)))).toBeLessThanOrEqual(10);
    });

    it('no gate or leg inside a wall, the ring closed, every leg within the server\'s 60 m', () => {
        if (!joined) throw new Error('no course');
        expect(joined.laps).toBeGreaterThan(1);
        expect(checkTrack(joined, field, IDENTITY, marginOf(joined), false, true).ok).toBe(true);
        expect(legsWithinServer(joined)).toBe(true);
        expect(joined.gates.length).toBeLessThanOrEqual(SERVER_MAX_GATES);
    });

    it('the link names both parts and lays the very same course again (another browser)', () => {
        if (!base || !joined) throw new Error('no course');
        expect(joined.id).toBe(`${courseLinkId(at(2, FRINGE_SPAWN))}${ADD_SEP}${courseLinkId(add).slice(3)}`);
        const link = parseCourseLink(joined.id);
        if (!link || link.kind !== 'request') throw new Error('not a request link');
        expect(link.request).toEqual(at(2, FRINGE_SPAWN));
        expect(link.adds).toEqual([add]);
        const again = planCourse(input(field, link.request));
        if (!again.ok) throw new Error('first part not laid');
        const second = planCourse(input(field, link.adds[0]!, again.track));
        if (!second.ok) throw new Error('second part not laid');
        expect(second.track.gates).toEqual(joined.gates);
        expect(second.track.id).toBe(joined.id);
    });

    it('a kept course with the server\'s most gates: Add here answers no-join (the page says what to do), never a course over 60', () => {
        if (!base) throw new Error('no course');
        const full: TrackFile = { ...base, gates: Array.from({ length: SERVER_MAX_GATES }, (_, i) => ({ ...base.gates[i % base.gates.length]!, id: `g${i + 1}` })) };
        const r = planCourse(input(field, add, full));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('no-join');
    });

    it('joinCourses: two rings with no free join within 60 m give null, not a course with a leg through a wall', () => {
        if (!base) throw new Error('no course');
        const far: TrackFile = { ...base, gates: base.gates.map((g) => ({ ...g, pos: [g.pos[0] + 500, g.pos[1], g.pos[2]] as [number, number, number] })) };
        expect(joinCourses(base, far, field, IDENTITY)).toBeNull();
    });
});

describe('w1-dialog: the link of a course with Add here parts', () => {
    const first: CourseRequest = { seed: 7, level: 'medium', spread: 'compact', anyQuality: false, anchor: [12, -3, -540] };
    const part: CourseRequest = { seed: 1295, level: 'pro', spread: 'compact', anyQuality: false, anchor: [40, 2, -500] };

    it('round trip; a plain link has no parts', () => {
        const id = addedLinkId(courseLinkId(first), part)!;
        expect(id).toBe('g2.7.mc.12.-3.-540_zz.pc.40.2.-500');
        expect(parseCourseLink(id)).toEqual({ kind: 'request', request: first, adds: [part] });
        expect(parseCourseLink(courseLinkId(first))).toEqual({ kind: 'request', request: first, adds: [] });
    });

    it('no part without an anchor, none after a g1 link or another id, at most MAX_ADDS; a broken part breaks the link', () => {
        expect(addedLinkId(courseLinkId(first), { ...part, anchor: null })).toBeNull();
        expect(addedLinkId('g1.abc', part)).toBeNull();
        expect(addedLinkId('0123abcd-89abcdef', part)).toBeNull();
        let id = courseLinkId(first);
        for (let i = 0; i < MAX_ADDS; i++) id = addedLinkId(id, part)!;
        expect(parseCourseLink(id)?.kind).toBe('request');
        expect(addedLinkId(id, part)).toBeNull();
        expect(parseCourseLink(`${courseLinkId(first)}_zz.pc.40.2`)).toBeNull();
        expect(parseCourseLink('g1.abc_zz.pc.40.2.-500')).toBeNull();
    });
});

// Lane n-route2 S3: the page asks every course as the level's route (generation 3), so Add here keeps a route course. A route
// crosses each gate along its axis but its STRAIGHT leg into a gate may lie over 35 deg off it; the join held the whole
// joined ring to the walk's straight-leg rule, so every splice failed on a kept gate (eb5f51dc medium and pro: no-join,
// gen-quality --set quick). NEG: on 1808b439 the join refuses.
describe('n-route2 S3: Add here over a route course', () => {
    const field = fringeField();
    for (const level of ['beginner', 'medium', 'pro'] as const) {
        it(`${level}: the kept route course is joined (its gates stay, more round the drone), not refused`, () => {
            const here = planCourse(input(field, { ...at(2, FRINGE_SPAWN), level, generation: 3 }));
            expect(here.ok).toBe(true);
            if (!here.ok) return;
            const base = here.track;
            // the kept course really breaks the walk's straight-leg rule somewhere (else this test proves nothing)
            // (medium and pro; the beginner lap's wide turns keep every straight leg near its axis)
            if (level !== 'beginner') expect(checkTrack(base, field, IDENTITY, marginOf(base), false, true).gates.some((g) => !g.directionOk)).toBe(true);
            const added = planCourse(input(field, { ...at(5, FRINGE_MOVED), level, generation: 3 }, base));
            expect(added.ok).toBe(true);
            if (!added.ok) return;
            const key = (g: TrackFile['gates'][number]): string => JSON.stringify([g.pos, g.quat, g.shape]);
            const keys = new Set(added.track.gates.map(key));
            for (const g of base.gates) expect(keys.has(key(g))).toBe(true);
            expect(added.track.gates.length).toBeGreaterThan(base.gates.length);
            // the added gates stand where the pilot is: one within 10 m of the drone (gen-quality's gate1ToAnchorM for Add here)
            const old = new Set(base.gates.map((g) => JSON.stringify(g.pos)));
            const fresh = added.track.gates.filter((g) => !old.has(JSON.stringify(g.pos)));
            expect(Math.min(...fresh.map((g) => flat(g.pos, FRINGE_MOVED)))).toBeLessThanOrEqual(10);
        }, 240_000);
    }
});

// Lane n-route2 S3 run 3: the Add here ladder stopped at the first joined course with enough gates, whatever its distance from
// the pilot (eb5f51dc beginner: the nearest new gate 11.9 m out, gen-quality quick). A joined course with a new gate within
// ANCHOR_GATE_M of the drone now outranks one without. NEG: on 4155a56a some seed's new gates all stand farther.
describe('n-route2 S3: Add here lays its new gates where the pilot is', () => {
    const field = fringeField();
    for (const level of ['beginner', 'medium', 'pro'] as const) {
        it(`${level}: every seed's joined course has a new gate within 10 m of the drone`, () => {
            const here = planCourse(input(field, { ...at(2, FRINGE_SPAWN), level, generation: 3 }));
            if (!here.ok) throw new Error('no base course');
            const old = new Set(here.track.gates.map((g) => JSON.stringify(g.pos)));
            const far: string[] = [];
            for (const seed of [1, 3, 4, 6, 7, 9]) {
                const added = planCourse(input(field, { ...at(seed, FRINGE_MOVED), level, generation: 3 }, here.track));
                if (!added.ok) continue;
                const fresh = added.track.gates.filter((g) => !old.has(JSON.stringify(g.pos)));
                const d = Math.min(...fresh.map((g) => flat(g.pos, FRINGE_MOVED)));
                if (!(d <= 10)) far.push(`seed ${seed}: ${d.toFixed(1)} m`);
            }
            expect(far).toEqual([]);
        }, 240_000);
    }
});
