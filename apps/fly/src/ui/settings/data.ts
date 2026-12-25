// Settings -> Data (docs/architecture-v03.md A.4, A.5, A.9; owner's items 13 and 20): export the
// settings to a file, import one (a preview of what changes first, then replace or merge), reset
// every setting, erase everything (with a second press), and the storage's state: saved or not,
// kept or not when the disk fills up, with navigator.storage.persist() only on the pilot's click.
import { exportFileName, fileKindOf } from '@gsfpv/prefs';
import type { ImportMode, PrefsStore } from '@gsfpv/prefs';
import { askPersistence, eraseEverything, forgetAllLinks, readPersisted, storageStatus } from '../../app/prefs';
import { h } from '../dom';
import { t } from '../../i18n';
import { downloadJson, importPreviewParts, readJsonFile } from './file-io';

export interface DataHost {
    store: PrefsStore;
    /** a short line in the screen's status (read out by screen readers) */
    say(s: string): void;
    /** after Erase everything: the page starts again */
    reload(): void;
}

export function dataSection(host: DataHost): { el: HTMLElement; refresh(): void } {
    const store = host.store;
    const status = h('div', { class: 'data-status', 'data-testid': 'storage-status' });
    const persistBtn = h('button', { type: 'button', class: 'btn', 'data-action': 'storage-persist' }, t('prefs.storage.persist')) as HTMLButtonElement;
    persistBtn.addEventListener('click', () => { void askPersistence(store).then(() => drawStatus()); });

    const drawStatus = (): void => {
        const s = storageStatus(store);
        const lines: HTMLElement[] = [h('p', { class: s.writable ? 'ok' : 'warn', 'data-writable': String(s.writable) }, t(s.writable ? 'prefs.storage.ok' : 'prefs.storage.blocked'))];
        if (s.writable) {
            lines.push(h('p', { class: 'muted small' }, t('prefs.storage.size', { kb: (s.bytes / 1024).toFixed(1) })));
            lines.push(h('p', { class: 'muted small', 'data-persisted': s.persisted }, t(`prefs.storage.persisted.${s.persisted}`)));
        }
        persistBtn.hidden = !s.writable || s.persisted === 'yes';
        status.replaceChildren(...lines, persistBtn);
    };

    // ---------------------------------------------------------------- export
    const exportBtn = h('button', { type: 'button', class: 'btn primary', 'data-action': 'settings-export' }, t('prefs.export'));
    exportBtn.addEventListener('click', () => {
        store.flush();
        const name = exportFileName(Date.now());
        downloadJson(store.exportFile(), name);
        host.say(t('prefs.exported', { file: name }));
    });

    // ---------------------------------------------------------------- import: file, preview, apply
    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: -1, 'aria-hidden': 'true', 'data-testid': 'settings-import-file' }) as HTMLInputElement;
    const importBtn = h('button', { type: 'button', class: 'btn', 'data-action': 'settings-import', onclick: () => fileInput.click() }, t('prefs.import'));
    const preview = h('div', { class: 'data-preview', hidden: true });
    let pending: { json: unknown; name: string } | null = null;

    const closePreview = (): void => {
        pending = null;
        preview.hidden = true;
        preview.replaceChildren();
        importBtn.focus();
    };

    const showPreview = (mode: ImportMode): void => {
        if (!pending) return;
        // integration car 13 (the seam with p-drone): a file of one drone says so here too, and the line under Replace /
        // Merge is the drone file's (planImport keeps such a file to its drone)
        const kind = fileKindOf(pending.json);
        const one = kind.kind === 'drone' ? kind.droneName : null;
        const { parts, title } = importPreviewParts({
            ...(one !== null ? { lead: [h('p', { 'data-testid': 'import-one-drone' }, t('drone.file.isDrone', { drone: one }))], modeHint: t('drone.file.modeHint', { drone: one }) } : {}),
            report: store.previewImport(pending.json, mode), file: pending.name, mode, idBase: 'data',
            onMode: showPreview,
            onApply: (m) => {
                if (!pending) return;
                const done = store.importFile(pending.json, m);
                closePreview();
                drawStatus();
                host.say(done.ok ? t('prefs.import.done', { n: String(done.changes.length) }) : t(`prefs.import.error.${done.error ?? 'corrupt'}`));
            },
            onCancel: closePreview
        });
        preview.replaceChildren(...parts);
        preview.hidden = false;
        title.focus();
    };

    fileInput.addEventListener('change', () => {
        const f = fileInput.files?.[0];
        fileInput.value = '';
        if (!f) return;
        void readJsonFile(f).then((got) => {
            if (!got.ok) {
                // not JSON at all: the store's preview would say "corrupt" too, without the file
                pending = null;
                preview.replaceChildren(h('p', { class: 'warn', 'data-testid': 'import-error' }, t('prefs.import.error.corrupt')), h('div', { class: 'data-actions' }, h('button', { type: 'button', class: 'btn', onclick: closePreview }, t('common.close'))));
                preview.hidden = false;
                return;
            }
            pending = { json: got.json, name: f.name };
            showPreview('replace');
        });
    });

    // ---------------------------------------------------------------- reset all, erase everything
    const twoStep = (action: string, label: string, question: string, yesLabel: string, run: () => void): HTMLElement => {
        const box = h('div', { class: 'data-row' });
        const draw = (): void => {
            box.replaceChildren(h('button', { type: 'button', class: 'btn', 'data-action': action, onclick: ask }, label));
        };
        const ask = (): void => {
            const yes = h('button', { type: 'button', class: 'btn danger', 'data-action': `${action}-yes`, onclick: () => { run(); draw(); } }, yesLabel);
            box.replaceChildren(h('p', { class: 'small' }, question), yes, h('button', { type: 'button', class: 'btn', onclick: draw }, t('common.cancel')));
            yes.focus();
        };
        draw();
        return box;
    };
    const resetAll = twoStep('settings-reset-all', t('prefs.resetAll'), t('prefs.resetAll.confirm'), t('prefs.confirm.reset'), () => {
        forgetAllLinks(store);
        store.resetAll({ settings: true });
        host.say(t('prefs.resetAll.done'));
    });
    const erase = twoStep('settings-erase', t('prefs.eraseAll'), t('prefs.eraseAll.confirm'), t('prefs.eraseAll'), () => {
        host.say(t('prefs.erased'));
        void eraseEverything(store).then(() => host.reload());
    });

    const el = h('div', { class: 'data', 'data-testid': 'settings-data' },
        h('p', { class: 'muted small' }, t('prefs.data.help')),
        status,
        h('div', { class: 'data-row' }, exportBtn, importBtn, fileInput),
        preview,
        resetAll,
        erase);
    drawStatus();
    void readPersisted(store).then(() => drawStatus());
    return { el, refresh: drawStatus };
}
