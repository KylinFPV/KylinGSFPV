// The number row's control (a range and a number field), one function for every place a number setting is
// changed: the settings screen's rows and the Drones page's "This drone's settings" (lane p-drone). Both write
// through the caller's `set` (pilotSet on the store) and read back through `get`, so a change in one place
// shows in the other as soon as the store's onChange refreshes it: one value, one control, no copy.
import { boundsOf } from '@gsfpv/prefs';
import type { NumDef } from '@gsfpv/prefs';
import { PRESETS } from '../../presets';
import { presetResolver } from '../../app/prefs';
import { h } from '../dom';
import type { Editor } from './editors';
import { formatNumber, fromSlider, snap, toSlider, unitSymbol } from './model';

/** Drone preset fields for the per-drone bounds of a number row. */
const RESOLVER = presetResolver(PRESETS, []);

/** What a number control needs from its row. */
export interface NumberControlIo {
    def: NumDef;
    /** the element id of the number field (the row's label points at it) */
    uid: string;
    label: string;
    enabled: boolean;
    get(): unknown;
    set(v: unknown): void;
    /** the drone whose preset gives the bounds (a per-drone row: the drone it edits; else the drone flown) */
    drone(): string | undefined;
}

/** The bounds a number row snaps to, for that drone. */
export function numberBounds(def: NumDef, drone: string | undefined): { min: number; max: number } {
    const b = boundsOf(def, RESOLVER, drone);
    return { min: Number.isFinite(b.min) ? b.min : 0, max: Number.isFinite(b.max) ? b.max : 100 };
}

export function numberControl(io: NumberControlIo): Editor {
    const { def, uid, label, enabled, get, set } = io;
    const bounds = () => numberBounds(def, io.drone());
    const log = def.curve === 'log';
    const slider = h('input', { type: 'range', class: 'sr-range', 'aria-hidden': 'true', tabindex: -1, disabled: !enabled }) as HTMLInputElement;
    const field = h('input', { type: 'number', class: 'num', id: uid, inputmode: 'decimal', step: def.step, 'aria-label': label, disabled: !enabled }) as HTMLInputElement;
    const unit = unitSymbol(def.unit);
    const write = (v: number): void => {
        const b = bounds();
        set(snap(v, b.min, b.max, def.step));
    };
    // the slider drags live (FOV shows behind the panel); the field writes when it is left or Enter is pressed
    slider.addEventListener('input', () => { const b = bounds(); write(fromSlider(Number(slider.value), b.min, b.max, log)); });
    field.addEventListener('change', () => {
        const n = Number(field.value.replace(',', '.'));
        if (field.value.trim() === '' || !Number.isFinite(n)) { refresh(); return; }
        write(n);
    });
    const el = h('div', { class: 'sr-num' }, slider, h('span', { class: 'sr-field' }, field, unit ? h('span', { class: 'sr-unit' }, unit) : null));
    const refresh = (): void => {
        const b = bounds();
        const v = Number(get());
        if (log && b.min > 0) {
            slider.min = '0';
            slider.max = '1000';
            slider.step = 'any';
        } else {
            slider.min = String(b.min);
            slider.max = String(b.max);
            slider.step = String(def.step);
        }
        field.min = String(b.min);
        field.max = String(b.max);
        if (document.activeElement !== slider) slider.value = String(toSlider(v, b.min, b.max, log));
        if (document.activeElement !== field) field.value = formatNumber(v, def.step);
    };
    return { el, focus: () => field.focus({ preventScroll: true }), labelFor: uid, refresh };
}
