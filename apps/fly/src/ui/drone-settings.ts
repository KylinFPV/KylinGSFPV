// The Drones page's "This drone's settings" (lane p-drone, item R-20261115-0001: a pilot looked for the camera
// angle on the Drones page and did not find it). The rows are the SAME settings the settings screen shows, with
// the same control (ui/settings/number-control.ts) and the same write (pilotSet), for the drone in use; both
// places refresh from the store's onChange, so a change in either shows in the other at once. No setting is
// defined here. Under the rows: "All settings of this drone" (the settings screen, rows of scope 'drone' only)
// and the plain lines that say where the pilot's drones are kept.
import type { NumDef, PrefsStore } from '@gsfpv/prefs';
import { pilotSet } from '../app/prefs';
import { PRESETS } from '../presets';
import { h } from './dom';
import { t } from '../i18n';
import { numberControl } from './settings/number-control';
import { texts } from './settings/screen';
import type { Editor } from './settings/editors';
import { droneFilePart } from './drone-file';
import type { DroneFileHooks } from './drone-file';

/**
 * The settings of scope 'drone' a pilot asks for most, in this order (docs/wip/p-drone.md, S1): the camera angle
 * (the pilot's own question), the field of view (the other half of how the picture looks), the crash threshold
 * (the most common physics wish). Every other drone setting is behind "All settings of this drone".
 */
export const DRONE_PAGE_SETTINGS: readonly string[] = ['camera.uptiltDeg', 'camera.fovDeg', 'physics.vCrash'];

export interface DroneSettingsPart {
    el: HTMLElement;
    /** the rows read the store again (the store's onChange calls it; a caller may too) */
    refresh(): void;
    /** stops listening to the store (the page closes) */
    dispose(): void;
}

let seq = 0;

/**
 * "This drone's settings" for `drone`; `allSettings`: opens the settings screen on the drone's rows (no link without
 * it); `file`: the hooks of "Save this drone to a file" / "Load a drone from a file" (ui/drone-file.ts).
 */
export function droneSettingsPart(store: PrefsStore, drone: string, allSettings: (() => void) | null, file: DroneFileHooks = {}): DroneSettingsPart {
    const ctx = { drone };
    const editors: Editor[] = [];
    const rows: HTMLElement[] = [];
    for (const id of DRONE_PAGE_SETTINGS) {
        const def = store.schema.byId.get(id);
        if (!def || def.type !== 'number' || def.scope !== 'drone') continue;
        const uid = `dset-${id.replace('.', '-')}-${++seq}`;
        const label = texts.label(def);
        const ed = numberControl({
            def: def as NumDef, uid, label, enabled: true, drone: () => drone,
            get: () => store.get(id, ctx),
            set: (v) => { pilotSet(store, id, v, ctx); }
        });
        editors.push(ed);
        rows.push(h('div', { class: 'dset-row', 'data-testid': `drone-setting-${id}`, 'data-id': id },
            h('label', { class: 'dset-name', for: uid }, label),
            ed.el,
            id === 'camera.uptiltDeg' ? h('p', { class: 'muted small dset-hint' }, t('drone.own.uptiltHint')) : null));
    }
    const refresh = (): void => { for (const e of editors) e.refresh(); };
    refresh();
    const off = store.onChange(() => refresh());
    const el = h('section', { class: 'dset', 'data-testid': 'drone-settings', 'aria-labelledby': `dset-title-${seq}` },
        h('h2', { class: 'dset-title', id: `dset-title-${seq}` }, t('drone.own.title', { drone: PRESETS[drone]?.name ?? drone })),
        h('div', { class: 'dset-rows' }, ...rows),
        allSettings ? h('button', { type: 'button', class: 'btn dset-all', 'data-action': 'drone-all-settings', onclick: () => allSettings() }, t('drone.own.all')) : null,
        // where the pilot's data is: always in sight, never behind a click (the owner's comment of 2026-11-16)
        h('p', { class: 'small dset-where', 'data-testid': 'drone-data-where' }, t('drone.data.where')),
        h('p', { class: 'small muted dset-where', 'data-testid': 'drone-data-all' }, t('drone.data.all')),
        droneFilePart(store, drone, file));
    return { el, refresh, dispose: off };
}
