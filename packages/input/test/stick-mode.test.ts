// Stick modes 1 to 4 (lane w6-mode3): the table, the drawings and a game controller's sticks. For each mode a
// push of the left stick up and of the right stick up gives the function that mode puts there, with + sign;
// Mode 2 gives exactly what the simulator gave before (the old two-mode formula, the profile untouched).
import { describe, expect, it } from 'vitest';
import { DEFAULT_STICK_MODE, STICK_LAYOUT, STICK_MODES, fnsFromSticks, knobsFrom, mapFrame, parseStickMode, profileInMode, profileToSave, sideOf, sticksFollowMode } from '../src';
import type { AxisMap, Fn, Profile, StickMode } from '../src';

/** The modes as every RC radio defines them: left stick (up/down, left/right), right stick (up/down, left/right). */
const DEFINITION: Record<StickMode, { L: [Fn, Fn]; R: [Fn, Fn] }> = {
    1: { L: ['pitch', 'yaw'], R: ['throttle', 'roll'] },
    2: { L: ['throttle', 'yaw'], R: ['pitch', 'roll'] },
    3: { L: ['pitch', 'roll'], R: ['throttle', 'yaw'] },
    4: { L: ['throttle', 'roll'], R: ['pitch', 'yaw'] }
};

const ax = (index: number, invert: boolean): AxisMap => ({ index, invert, center: 0, min: -1, max: 1 });
/** A standard gamepad (axes LX, LY, RX, RY; up reads -1) as the wizard found it with Mode 2 drawings. */
function pad(mode?: StickMode, key = 'gp:Xbox Wireless Controller:4:17:standard'): Profile {
    return {
        version: 1, deviceKey: key, deviceName: 'pad', deadband: 0, created: '2026-11-28', arm: { kind: 'key' }, angleMode: null,
        axes: { yaw: ax(0, false), throttle: ax(1, true), roll: ax(2, false), pitch: ax(3, true) }, ...(mode ? { mode } : {})
    };
}
const NAMES: Fn[] = ['roll', 'pitch', 'throttle', 'yaw'];
/** The channels (roll, pitch, throttle, yaw) of one frame of the pad: `axes` LX, LY, RX, RY. */
function fly(p: Profile, axes: [number, number, number, number]): Record<Fn, number> {
    const out = mapFrame(p, { t: 0, axes: new Float32Array([...axes, 0, 0, 0, 0]), buttons: 0 }, new Float32Array(8));
    return { roll: out[0], pitch: out[1], throttle: out[2], yaw: out[3] };
}
const REST: [number, number, number, number] = [0, 1, 0, 0]; // sticks centred, the throttle stick (Mode 2 left) down
/** The function a push changed, and its value: the one channel that differs from the rest frame. */
function moved(p: Profile, axes: [number, number, number, number], rest = REST): [Fn, number][] {
    const a = fly(p, rest);
    const b = fly(p, axes);
    return NAMES.filter((fn) => Math.abs(b[fn] - a[fn]) > 1e-6).map((fn) => [fn, b[fn]]);
}

describe('stick modes: the table', () => {
    it('every mode puts on each stick what the definition says; the default is 2', () => {
        expect(STICK_MODES).toEqual([1, 2, 3, 4]);
        expect(DEFAULT_STICK_MODE).toBe(2);
        for (const m of STICK_MODES) {
            const l = STICK_LAYOUT[m];
            expect([l.L.y, l.L.x, l.R.y, l.R.x]).toEqual([...DEFINITION[m].L, ...DEFINITION[m].R]);
            for (const fn of DEFINITION[m].L) expect(sideOf(fn, m)).toBe('L');
            for (const fn of DEFINITION[m].R) expect(sideOf(fn, m)).toBe('R');
        }
    });

    it('a stored value reads as its mode; anything else is Mode 2', () => {
        expect(['1', '2', '3', '4', 3].map(parseStickMode)).toEqual([1, 2, 3, 4, 3]);
        expect([undefined, null, '', '5', '0', 'x', 2.5].map(parseStickMode)).toEqual([2, 2, 2, 2, 2, 2, 2]);
    });

    it('the drawings: knobs from channels and channels from knobs are inverse; Modes 1 and 2 as the old formula', () => {
        // the formula of ui/radio-art.ts before this lane (two modes only)
        const old = (c: Record<Fn, number>, mode: 1 | 2): { L: [number, number]; R: [number, number] } => {
            const thrLeft = mode === 2;
            return { L: [c.yaw, thrLeft ? c.throttle : c.pitch], R: [c.roll, thrLeft ? c.pitch : c.throttle] };
        };
        const c = { roll: 0.1, pitch: 0.2, throttle: -0.3, yaw: 0.4 };
        expect(knobsFrom(c, 2)).toEqual(old(c, 2));
        expect(knobsFrom(c, 1)).toEqual(old(c, 1));
        expect(knobsFrom(c, 3)).toEqual({ L: [0.1, 0.2], R: [0.4, -0.3] });
        expect(knobsFrom(c, 4)).toEqual({ L: [0.1, -0.3], R: [0.4, 0.2] });
        expect(knobsFrom({ ...c, yaw: NaN, roll: 7 }, 2)).toEqual({ L: [0, -0.3], R: [1, 0.2] });
        for (const m of STICK_MODES) {
            const k = knobsFrom(c, m);
            expect(fnsFromSticks(k.L, k.R, m)).toEqual(c);
        }
    });
});

describe('stick modes: a game controller', () => {
    it('Mode 2 flies the profile as it was (the same object): left up = throttle up, right up = pitch forward', () => {
        const p = pad();
        expect(profileInMode(p, 2)).toBe(p);
        expect(moved(p, [0, -1, 0, 0])).toEqual([['throttle', 1]]);
        expect(moved(p, [0, 1, 0, -1])).toEqual([['pitch', 1]]);
    });

    const UP: Record<StickMode, { left: Fn; right: Fn; leftX: Fn; rightX: Fn }> = {
        1: { left: 'pitch', right: 'throttle', leftX: 'yaw', rightX: 'roll' },
        2: { left: 'throttle', right: 'pitch', leftX: 'yaw', rightX: 'roll' },
        3: { left: 'pitch', right: 'throttle', leftX: 'roll', rightX: 'yaw' },
        4: { left: 'throttle', right: 'pitch', leftX: 'roll', rightX: 'yaw' }
    };
    for (const m of STICK_MODES) {
        it(`Mode ${m}: each stick up and right gives its function with + sign`, () => {
            const p = profileInMode(pad(), m);
            expect(parseStickMode(p.mode)).toBe(m); // a profile without a mode is Mode 2's
            // the throttle stick rests at the bottom, every other at the centre
            const rest: [number, number, number, number] = sideOf('throttle', m) === 'L' ? [0, 1, 0, 0] : [0, 0, 0, 1];
            const at = (i: number, v: number): [number, number, number, number] => { const a = [...rest] as [number, number, number, number]; a[i] = v; return a; };
            expect(moved(p, at(1, -1), rest)).toEqual([[UP[m].left, 1]]);
            expect(moved(p, at(3, -1), rest)).toEqual([[UP[m].right, 1]]);
            expect(moved(p, at(0, 1), rest)).toEqual([[UP[m].leftX, 1]]);
            expect(moved(p, at(2, 1), rest)).toEqual([[UP[m].rightX, 1]]);
        });
    }

    it('a profile found with Mode 3 drawings flies as it was in Mode 3 and moves back in Mode 2', () => {
        const in3 = profileInMode(pad(), 3);
        expect(profileInMode(in3, 3)).toBe(in3);
        expect(profileInMode(in3, 2).axes).toEqual(pad().axes);
        for (const a of STICK_MODES) for (const b of STICK_MODES) expect(profileInMode(profileInMode(profileInMode(pad(), a), b), 2).axes).toEqual(pad().axes);
    });

    it('review: Mode 3 picked on the wizard check screen of a pad found in Mode 2 flies Mode 3 after Fly', () => {
        const found = pad(); // axes found with Mode 2 drawings
        const saved = profileToSave(found, 2, 3);
        expect(saved.mode).toBe(3);
        expect(profileInMode(saved, 3).axes).toEqual(profileInMode(found, 3).axes);
        expect(profileInMode(saved, 2).axes).toEqual(found.axes);
        expect(found).toEqual(pad()); // not changed
        // found and saved in the same mode: the axes as found
        expect(profileToSave(found, 2, 2).axes).toEqual(found.axes);
        // a radio: the axes as found, only the drawings' mode
        const radio = pad(2, 'hid:1209:4f54:Radiomaster TX16S:');
        expect(profileToSave(radio, 2, 3)).toEqual({ ...radio, mode: 3 });
    });

    it('a radio is never remapped: its channels come by function (WebHID, a USB joystick, a known controller)', () => {
        for (const p of [pad(2, 'hid:1209:4f54:Radiomaster TX16S:'), pad(2, 'gp:OpenTX Radiomaster TX16S Joystick (Vendor: 1209 Product: 4f54):8:32:'), { ...pad(), known: 'dji-virtual-joystick' }]) {
            expect(sticksFollowMode(p)).toBe(false);
            expect(profileInMode(p, 3)).toBe(p);
        }
        expect(sticksFollowMode(pad())).toBe(true);
    });
});
