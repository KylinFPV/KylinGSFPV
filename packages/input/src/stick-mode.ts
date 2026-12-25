// Stick modes 1 to 4 (lane w6-mode3): which physical stick carries which function. The same on every RC
// radio: Mode 1 left pitch + yaw, right throttle + roll; Mode 2 left throttle + yaw, right pitch + roll;
// Mode 3 left pitch + roll, right throttle + yaw; Mode 4 left throttle + roll, right pitch + yaw. In every
// mode the throttle and the pitch are a stick's up/down and the yaw and the roll its left/right, so a stick
// up reads +1 for whichever of the two it carries and a stick to the right +1 too.
//
// Who maps by it (the prefs setting input.stickMode, default 2):
//  - the on-screen sticks (apps/fly play/touch-map.ts TouchPads) map each pad by `STICK_LAYOUT`;
//  - a game controller's profile (`sticksFollowMode`) is flown through `profileInMode`: its axes were
//    found by the wizard with the drawings of `Profile.mode`, so a later mode moves each function to the
//    physical stick that mode gives it;
//  - a radio sends its channels by function (its own mode is set on the radio), so its profile is never
//    remapped: the setting only decides how the simulator draws its sticks (`sideOf`, `knobsFrom`).
// Pure: no DOM, no clock.

import type { AxisMap, Fn, Profile } from './calib';

export type StickMode = 1 | 2 | 3 | 4;
export const STICK_MODES: readonly StickMode[] = [1, 2, 3, 4];
/** Today's behaviour for everybody who never chose: throttle and yaw on the left. */
export const DEFAULT_STICK_MODE: StickMode = 2;

export type StickSide = 'L' | 'R';
/** What one stick carries: a left/right function and an up/down function. */
export interface StickPair { x: 'yaw' | 'roll'; y: 'throttle' | 'pitch' }

export const STICK_LAYOUT: Readonly<Record<StickMode, Readonly<Record<StickSide, StickPair>>>> = {
    1: { L: { x: 'yaw', y: 'pitch' }, R: { x: 'roll', y: 'throttle' } },
    2: { L: { x: 'yaw', y: 'throttle' }, R: { x: 'roll', y: 'pitch' } },
    3: { L: { x: 'roll', y: 'pitch' }, R: { x: 'yaw', y: 'throttle' } },
    4: { L: { x: 'roll', y: 'throttle' }, R: { x: 'yaw', y: 'pitch' } }
};

/** A stored or typed mode: '1'..'4' or 1..4; anything else is the default (2). */
export function parseStickMode(v: unknown): StickMode {
    const n = typeof v === 'string' ? Number(v) : v;
    return n === 1 || n === 2 || n === 3 || n === 4 ? n : DEFAULT_STICK_MODE;
}

/** The stick that carries `fn` in `mode`. */
export function sideOf(fn: Fn, mode: StickMode): StickSide {
    const l = STICK_LAYOUT[mode].L;
    return l.x === fn || l.y === fn ? 'L' : 'R';
}

/** Where a function sits: its stick and its axis on it. */
function placeOf(fn: Fn, mode: StickMode): { side: StickSide; axis: 'x' | 'y' } {
    const side = sideOf(fn, mode);
    return { side, axis: STICK_LAYOUT[mode][side].x === fn ? 'x' : 'y' };
}

/** Knob positions [x, y] of both sticks from channels by function (-1..1; throttle -1 = down). Unknown (NaN) sits at 0. */
export function knobsFrom(m: Record<Fn, number>, mode: StickMode): { L: [number, number]; R: [number, number] } {
    const z = (v: number): number => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
    const { L, R } = STICK_LAYOUT[mode];
    return { L: [z(m[L.x]), z(m[L.y])], R: [z(m[R.x]), z(m[R.y])] };
}

/** Channels by function from both sticks' positions [x, y] (-1..1; up and right +1): the inverse of knobsFrom. */
export function fnsFromSticks(l: readonly [number, number], r: readonly [number, number], mode: StickMode): Record<Fn, number> {
    const { L, R } = STICK_LAYOUT[mode];
    const out = { roll: 0, pitch: 0, throttle: 0, yaw: 0 } as Record<Fn, number>;
    out[L.x] = l[0];
    out[L.y] = l[1];
    out[R.x] = r[0];
    out[R.y] = r[1];
    return out;
}

/**
 * Does the simulator map this profile's sticks by the stick mode? Only a game controller's: a pad on the Gamepad API
 * that the browser lays out as a standard gamepad (gamepadKey ends with its `mapping`, 'standard') and that no known
 * controller table names. A radio, on WebHID or as a USB joystick (no standard mapping), sends by function.
 */
export function sticksFollowMode(p: Pick<Profile, 'deviceKey' | 'known'>): boolean {
    return p.deviceKey.startsWith('gp:') && p.deviceKey.endsWith(':standard') && p.known === undefined;
}

/**
 * The profile to fly with in `mode`. A game controller's (sticksFollowMode) whose axes were found in another mode
 * (Profile.mode, absent = 2) gets each function from the physical axis that function has in `mode`, and says so in
 * its mode; any other profile, and one already in `mode`, is returned as it is (the same object).
 */
export function profileInMode(p: Profile, mode: StickMode): Profile {
    const from = parseStickMode(p.mode);
    if (from === mode || !sticksFollowMode(p)) return p;
    const axes = {} as Record<Fn, AxisMap>;
    for (const fn of ['roll', 'pitch', 'throttle', 'yaw'] as Fn[]) {
        const at = placeOf(fn, mode);
        const was = STICK_LAYOUT[from][at.side][at.axis];
        axes[fn] = { ...p.axes[was] };
    }
    return { ...p, axes, mode };
}

/**
 * The profile the wizard saves (Fly, Export): its axes were found with the drawings of `foundIn`, the pilot now flies
 * `mode` (picked later, e.g. with the wizard's header button on the check screen). A game controller's sticks move to
 * `mode` (profileInMode); any other profile keeps its axes. Always says `mode`. A new object; `p` is not changed.
 */
export function profileToSave(p: Profile, foundIn: StickMode, mode: StickMode): Profile {
    return { ...profileInMode({ ...p, mode: foundIn }, mode), mode };
}
