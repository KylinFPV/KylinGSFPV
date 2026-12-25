// The Drones page's "Save this drone to a file" and "Load a drone from a file" (lane p-drone; the owner's comment of
// 2026-11-16: a drone's settings must not get lost, must go to the pilot's own computer as a file and come back, on
// another computer too). The file is the settings file with one drone inside (packages/prefs io.ts droneFileOf), so
// Settings, Data reads it as well; writing, reading and the preview are Settings, Data's own (ui/settings/file-io.ts).
// Loading never deletes the pilot's own values silently: when the file would change them, the preview says so first
// and offers to save his first (droneConflicts).
import { droneConflicts, droneFileName, droneFileOf, fileKindOf } from '@gsfpv/prefs';
import type { ImportMode, PrefsStore } from '@gsfpv/prefs';
import { PRESETS } from '../presets';
import { h } from './dom';
import { t } from '../i18n';
import { importPreviewParts, readJsonFile, saveJsonFile } from './settings/file-io';
import type { SaveResult } from './settings/file-io';

export interface DroneFileHooks {
    /** fly the drone a file brought (the page's own "Fly" of that drone's card) */
    fly?(drone: string): void;
}

const nameOf = (drone: string): string => PRESETS[drone]?.name ?? drone;

/** The file of one drone with all its own settings, as it is in the store now. */
export function droneFile(store: PrefsStore, drone: string): { json: unknown; name: string } {
    store.flush();
    return { json: droneFileOf(store.exportFile({ include: [] }), drone, nameOf(drone)), name: droneFileName(nameOf(drone), Date.now()) };
}

/** The line that says where a saved file went (or that nothing was written). */
export function savedLine(r: SaveResult): string {
    switch (r.how) {
        case 'picker': return t('drone.file.saved', { file: r.name });
        case 'download': return t('drone.file.downloaded', { file: r.name });
        case 'cancelled': return t('drone.file.notSaved');
        case 'failed': return t('drone.file.saveFailed');
    }
}

/** The two buttons, the line that says what happened, and the preview of a load. */
export function droneFilePart(store: PrefsStore, current: string, hooks: DroneFileHooks = {}): HTMLElement {
    const msg = h('p', { class: 'small dset-file-msg', role: 'status', 'data-testid': 'drone-file-msg' });
    const preview = h('div', { class: 'data-preview dset-file-preview', hidden: true, 'data-testid': 'drone-file-preview' });
    const say = (text: string, ...more: HTMLElement[]): void => { msg.replaceChildren(text, ...more); };

    const save = async (drone: string): Promise<void> => {
        const f = droneFile(store, drone);
        say(savedLine(await saveJsonFile(f.json, f.name, { picker: true })));
    };
    const saveBtn = h('button', { type: 'button', class: 'btn', 'data-action': 'drone-file-save', onclick: () => { void save(current); } }, t('drone.file.save'));

    const input = h('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: -1, 'aria-hidden': 'true', 'data-testid': 'drone-file-input' }) as HTMLInputElement;
    const loadBtn = h('button', { type: 'button', class: 'btn', 'data-action': 'drone-file-load', onclick: () => input.click() }, t('drone.file.load'));

    const closePreview = (): void => {
        preview.hidden = true;
        preview.replaceChildren();
        loadBtn.focus();
    };
    const flyBtn = (drone: string): HTMLElement | null => (drone !== current && hooks.fly
        ? h('button', { type: 'button', class: 'btn primary', 'data-action': 'drone-file-fly', onclick: () => hooks.fly?.(drone) }, t('drone.file.fly', { drone: nameOf(drone) }))
        : null);

    const showPreview = (json: unknown, file: string, drone: string, mode: ImportMode): void => {
        const report = store.previewImport(json, mode);
        const mine = droneConflicts(report, drone);
        // the owner's rule: anything that deletes the pilot's work asks first; his own values are named, and a copy is one press away
        const lead = mine.length ? [h('p', { class: 'warn', 'data-testid': 'drone-file-ask' }, t('drone.file.ask', { drone: nameOf(drone), n: String(mine.length) }))] : [];
        const actions: HTMLElement[] = [];
        if (mine.length) actions.push(h('button', { type: 'button', class: 'btn', 'data-action': 'drone-file-save-mine', onclick: () => { void save(drone); } }, t('drone.file.saveMine')));
        const fly = report.ok && !report.changes.length ? flyBtn(drone) : null;
        if (fly) actions.push(fly);
        const { parts, title } = importPreviewParts({
            report, file, mode, idBase: 'dfile', lead, actions,
            applyLabel: mine.length ? t('drone.file.replaceMine') : undefined,
            modeHint: t('drone.file.modeHint', { drone: nameOf(drone) }),
            onMode: (m) => showPreview(json, file, drone, m),
            onApply: (m) => {
                const done = store.importFile(json, m);
                closePreview();
                if (!done.ok) { say(t(`prefs.import.error.${done.error ?? 'corrupt'}`)); return; }
                const fly2 = flyBtn(drone);
                say(t('drone.file.loaded', { drone: nameOf(drone), n: String(done.changes.length) }), ...(fly2 ? [fly2] : []));
            },
            onCancel: closePreview
        });
        preview.replaceChildren(...parts);
        preview.hidden = false;
        title.focus();
    };

    /** A chosen file: a drone file goes to the preview; anything else says what it is and what to do. */
    const opened = (json: unknown, file: string): void => {
        const k = fileKindOf(json);
        if (k.kind === 'settings') { closePreview(); say(t('drone.file.isSettings')); return; }
        if (k.kind === 'other') { closePreview(); say(t(k.error === 'newer-version' ? 'prefs.import.error.newer-version' : 'drone.file.notDrone')); return; }
        if (!PRESETS[k.drone]) { closePreview(); say(t('drone.file.unknownDrone', { drone: k.droneName })); return; }
        say('');
        showPreview(json, file, k.drone, 'replace');
    };
    input.addEventListener('change', () => {
        const f = input.files?.[0];
        input.value = '';
        if (!f) return;
        void readJsonFile(f).then((got) => { if (got.ok) opened(got.json, f.name); else { closePreview(); say(t('drone.file.notDrone')); } });
    });

    return h('div', { class: 'dset-file', 'data-testid': 'drone-file' },
        h('div', { class: 'data-row dset-file-row' }, saveBtn, loadBtn, input),
        msg,
        preview);
}
