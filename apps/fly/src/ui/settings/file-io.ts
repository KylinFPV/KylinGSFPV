// The settings file on the pilot's own computer: one mechanism for Settings, Data (the file of all settings) and the
// Drones page (the file of one drone, lane p-drone): writing a file (the browser's save dialog where it has one, else
// a download), reading a chosen file, and the preview of what an import changes (Replace or Merge) before anything
// is written. The texts are the prefs.* keys; a caller adds its own lines and buttons around the preview.
import type { ImportMode, ImportReport } from '@gsfpv/prefs';
import { h } from '../dom';
import { t } from '../../i18n';
import { importSummary } from './model';

/** How a file was written: in the folder the pilot chose (its name), as a download (the browser's downloads folder), or not at all. */
export type SaveResult = { how: 'picker'; name: string } | { how: 'download'; name: string } | { how: 'cancelled' } | { how: 'failed' };

interface SaveHandle { name: string; createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }> }
type SavePicker = (o: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<SaveHandle>;

/** The file as a download (the way the browser keeps downloads): an `<a download>` of a blob. */
export function downloadJson(json: unknown, name: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/**
 * Writes `json` as a file named `name`. With `picker`, where the browser has the save dialog (showSaveFilePicker), the
 * pilot chooses the folder and the result names the file written; elsewhere (and when the dialog fails) a download.
 */
export async function saveJsonFile(json: unknown, name: string, o: { picker?: boolean } = {}): Promise<SaveResult> {
    const pick = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    if (o.picker && typeof pick === 'function') {
        let handle: SaveHandle;
        try {
            handle = await pick({ suggestedName: name, types: [{ description: 'KylinGSFPV', accept: { 'application/json': ['.json'] } }] });
        } catch (e) {
            // the pilot closed the dialog: nothing written, nothing to say but that
            if ((e as { name?: string }).name === 'AbortError') return { how: 'cancelled' };
            downloadJson(json, name);
            return { how: 'download', name };
        }
        try {
            const w = await handle.createWritable();
            await w.write(JSON.stringify(json, null, 2));
            await w.close();
            return { how: 'picker', name: handle.name };
        } catch {
            return { how: 'failed' };
        }
    }
    downloadJson(json, name);
    return { how: 'download', name };
}

/** A chosen file's JSON, or 'corrupt' when it is not JSON at all. */
export async function readJsonFile(f: Blob): Promise<{ ok: true; json: unknown } | { ok: false }> {
    const text = await f.text();
    try {
        return { ok: true, json: JSON.parse(text) as unknown };
    } catch {
        return { ok: false };
    }
}

/** The setting names of an import preview, by id (the screen's texts are not needed for the counts). */
function list(ids: readonly string[]): string {
    return ids.slice(0, 8).join(', ') + (ids.length > 8 ? ` +${ids.length - 8}` : '');
}

function fmt(v: unknown): string {
    if (v === undefined || v === null) return '—';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

export interface ImportPreviewOptions {
    /** the store's preview of the import in `mode` */
    report: ImportReport;
    /** the file's name, in the title */
    file: string;
    mode: ImportMode;
    /** the radio group's name and ids (two previews on one page must not share them) */
    idBase: string;
    /** lines under the title (the Drones page's question when the pilot's own values would change) */
    lead?: HTMLElement[];
    /** the apply button's text (default: prefs.import.apply) */
    applyLabel?: string;
    /** the line under Replace / Merge (default: prefs.import.modeHint, the file of all settings; a drone file touches its drone only) */
    modeHint?: string;
    /** buttons beside apply and cancel */
    actions?: HTMLElement[];
    onMode(mode: ImportMode): void;
    onApply(mode: ImportMode): void;
    onCancel(): void;
}

/** The preview of an import (what changes, Replace or Merge, apply, cancel): the parts to put in a box, and its title to focus. */
export function importPreviewParts(o: ImportPreviewOptions): { parts: HTMLElement[]; title: HTMLElement } {
    const r = o.report;
    const s = importSummary(r);
    const title = h('h4', { id: `${o.idBase}-preview-title`, tabindex: -1 }, t('prefs.import.title', { file: o.file }));
    const body: (HTMLElement | null)[] = [...(o.lead ?? [])];
    if (!s.ok) body.push(h('p', { class: 'warn', 'data-testid': 'import-error' }, t(`prefs.import.error.${s.error ?? 'corrupt'}`)));
    else if (s.empty) body.push(h('p', {}, t('prefs.import.nothing')));
    else {
        body.push(h('ul', { class: 'data-counts' },
            h('li', { 'data-testid': 'import-settings' }, t('prefs.import.settings', { n: String(s.settings) })),
            h('li', {}, t('prefs.import.radios', { added: String(s.radios.added), changed: String(s.radios.changed) })),
            h('li', {}, t('prefs.import.scenes', { added: String(s.scenes.added), changed: String(s.scenes.changed) })),
            s.other ? h('li', {}, t('prefs.import.other', { n: String(s.other) })) : null));
        if (r.changes.length) {
            body.push(h('ul', { class: 'data-changes', 'data-testid': 'import-changes' }, ...r.changes.slice(0, 40).map((c) => h('li', {},
                h('code', {}, c.key ? `${c.id} · ${c.key}` : c.id), `: ${fmt(c.from)} → ${fmt(c.to)}`))));
        }
        if (s.clamped.length) body.push(h('p', { class: 'small' }, t('prefs.import.clamped', { list: list(s.clamped) })));
        if (s.dropped.length) body.push(h('p', { class: 'small warn' }, t('prefs.import.dropped', { list: list(s.dropped) })));
        if (s.unknown.length) body.push(h('p', { class: 'small muted' }, t('prefs.import.unknown', { list: list(s.unknown) })));
    }
    const modes = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': t('prefs.import.mode') },
        ...(['replace', 'merge'] as const).flatMap((m) => {
            const id = `${o.idBase}-mode-${m}`;
            const r2 = h('input', { type: 'radio', name: `${o.idBase}-mode`, id, value: m }) as HTMLInputElement;
            r2.checked = m === o.mode;
            r2.addEventListener('change', () => { if (r2.checked) o.onMode(m); });
            return [r2, h('label', { for: id }, t(`prefs.import.${m}`))];
        }));
    const apply = h('button', { type: 'button', class: 'btn primary', 'data-action': 'settings-import-apply', disabled: !s.ok || s.empty, onclick: () => o.onApply(o.mode) }, o.applyLabel ?? t('prefs.import.apply'));
    const cancel = h('button', { type: 'button', class: 'btn', 'data-action': 'settings-import-cancel', onclick: () => o.onCancel() }, t('common.cancel'));
    const parts: HTMLElement[] = [title, ...body.filter((x): x is HTMLElement => x !== null)];
    if (s.ok && !s.empty) parts.push(modes, h('p', { class: 'muted small', 'data-testid': 'import-mode-hint' }, o.modeHint ?? t('prefs.import.modeHint')));
    parts.push(h('div', { class: 'data-actions' }, apply, ...(o.actions ?? []), cancel));
    return { parts, title };
}
