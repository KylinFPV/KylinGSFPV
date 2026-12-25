// Lane n-route2 S3: the route block (generation 3) has its own slice of the plan's deadline (plan.ts ROUTE_SHARE), so a route
// that runs to it still leaves the walk, its fallback, its time: never a refusal for want of time.
// NEG: on 90cbc0c8 the route block ran to the plan's own deadline and the walk had none (a refusal).
import { describe, expect, it } from 'vitest';
import { planCourse } from '../src';
import type { CourseRequest, PlanInput, Vec3 } from '../src';
import { IDENTITY } from './worlds';
import { SKULL, tableAndSkull } from './scan-worlds';

const WHOOP_R = 0.0425;

describe('n-route2 S3: the route block leaves the walk its time', () => {
    it('the skull on the table at pro (no lap of the level fits: the route looks at the clock 237 times and lays none), each look 1 s of a 120 s deadline: a course, laid by the walk', () => {
        let t = 0, walking = false;
        // each look at the clock costs 1 s until the walk begins (its first 'free' step), then nothing
        const clock = { now: (): number => {
            const v = t;
            if (!walking) t += 1_000;
            return v;
        }, at: 120_000 };
        const at: Vec3 = [SKULL[0], 1.2, SKULL[2]];
        const request: CourseRequest = { seed: 1, level: 'pro', spread: 'compact', anyQuality: false, anchor: at, generation: 3, forbid: 'none' };
        const input: PlanInput = { walls: tableAndSkull(), transform: IDENTITY, spawn: at, scene: { id: 'abcdef12', version: 1 }, created: '2026-11-29T00:00:00.000Z', craftRadiusM: WHOOP_R, request, elements: true, density: null };
        const r = planCourse(input, { deadline: clock, onStep: (s) => { if (s === 'free') walking = true; } });
        expect(walking).toBe(true);
        expect(r.ok).toBe(true);
        expect(t).toBeLessThan(clock.at);
    }, 240_000);
});
