// Lane p-start (decision 1): the splat mass map's rule for the scan's start. A tile is poor where the course generator would
// forbid it (packages/tracks plan.ts allowedTiles: mass at the point, read in the walls' frame with the flight's transform undone,
// under FORBID_SHARE x the map's median). The session asks this once, when it places the start: a map not read yet (the course
// dialog starts the read, course/density.ts) gives null and the start stays as placeStart put it; it is never moved later.
// Only the light subpath of @gsfpv/tracks: its index reaches the sound package, which the page's main chunk must not hold
// (tools/bench/test/sonic-int-lazy.test.ts).
import { densityFootprint, massAt } from '@gsfpv/tracks/splat-density';
import type { DensityWalls, SplatDensity } from '@gsfpv/tracks/splat-density';
import type { PoorAt } from '@gsfpv/collision';
import type { PilotStart } from '@gsfpv/prefs';
import { densityNow } from '../course/density';
import type { SceneTransform } from './world';

/** packages/tracks plan.ts FORBID_SHARE (the generator's share of the median under which a tile is forbidden); the test
 *  p-start-good.test.ts keeps the two equal */
export const START_FORBID_SHARE = 1;

/** the poor tiles of map `d` in the flown world of `tr`; null when the map ranks nothing (no splat counted) */
export function poorAtOf(d: SplatDensity, tr: SceneTransform): PoorAt | null {
    if (!(d.median > 0)) return null;
    const min = START_FORBID_SHARE * d.median, s = tr.s;
    return (x, z) => massAt(d, (x - tr.t[0]) / s, (z - tr.t[2]) / s) < min;
}

/** the scan's poor tiles when its map is read already (course/density.ts densityNow over the same footprint the course asks with) */
export function startMapNow(contentUrl: string, walls: DensityWalls, tr: SceneTransform): PoorAt | null {
    const m = densityNow(contentUrl, densityFootprint(walls));
    return m ? poorAtOf(m.density, tr) : null;
}

/**
 * Lane p-start, decision 2: the craft's pose `here` (the flown world: x, y, z metres, heading degrees) as a pilot's own
 * start: the place in the scan's own coordinates (the transform `tr` undone, so a later Scene size keeps the spot), the
 * heading, the scan version `version`.
 */
export function pilotStartOf(here: readonly number[], tr: SceneTransform, version: number): PilotStart {
    const s = tr.s;
    return { p: [(here[0]! - tr.t[0]) / s, (here[1]! - tr.t[1]) / s, (here[2]! - tr.t[2]) / s], yawDeg: here[3]!, v: version };
}

/** A pilot's own start in the flown world of `tr`: x, y, z (metres), heading (degrees). */
export function flownOfPilotStart(start: PilotStart, tr: SceneTransform): [number, number, number, number] {
    const s = tr.s;
    return [s * start.p[0] + tr.t[0], s * start.p[1] + tr.t[1], s * start.p[2] + tr.t[2], start.yawDeg];
}
