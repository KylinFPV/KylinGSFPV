// Lane m87-default-page S2 (the owner's message 87 of 2026-12-20: "The person must be able to switch the course on or off
// easily"). Two things the flight screen gives the pilot:
// - the on-screen Course on/off (the top row's button; its key is course.toggle, Shift+T, the same action: one action, one key);
// - the pause menu's 'Courses of this scene': a short list of the scene's saved courses from the server, one press flies one.
// Pure rules first (tested in tools/bench/test/course-switch.test.ts), then the two small DOM pieces builtin/course.ts uses.
import { h, panel } from '../ui/dom';
import type { CourseRow } from './store';
import './course-switch.css';

/** What the on-screen switch shows. */
export interface SwitchState {
    /** the button is on the screen */
    shown: boolean;
    /** the course is on (shown in the scene) */
    on: boolean;
}

export interface SwitchAsk {
    /** a Fly by Sound page: Shift+T does nothing there, so no button either (no control that does nothing) */
    sound: boolean;
    /** the course editor is open: it has its own bar */
    editing: boolean;
    /** a course is laid in this scene (shown or hidden) */
    laid: boolean;
    /** the laid course is shown */
    on: boolean;
    /** a course is being made or loaded */
    busy: boolean;
    /** the scene's saved courses on the server */
    saved: number;
}

/** The button is there whenever the scene has a course to show; it says on only while a course is shown. */
export function switchState(a: SwitchAsk): SwitchState {
    const shown = !a.sound && !a.editing && (a.laid || a.busy || a.saved > 0);
    return { shown, on: shown && a.laid && a.on };
}

/** Which saved course the switch turns on when none is laid: the scene's default course, else the first of the list. */
export function switchOnIndex(rows: readonly { id: string }[], defaultId: string | null): number {
    const i = defaultId === null ? -1 : rows.findIndex((r) => r.id === defaultId);
    return i >= 0 ? i : 0;
}

/** One row of 'Courses of this scene'. */
export interface ListEntry {
    /** the row's place in the server's list (builtin/course.ts loadServer's index) */
    index: number;
    id: string;
    title: string;
    /** who made it first: the admin, or a pilot (a saved generated course is a pilot's too) */
    author: 'admin' | 'pilot';
    gates: number;
    /** the admin chose it as the scene's default course */
    isDefault: boolean;
}

/** The longest list the window shows (the server's first page holds 20; the window stays short). */
export const LIST_MAX = 12;

/** The list as the window shows it: the default course first, then the server's order (sort=top); at most LIST_MAX rows. */
export function listEntries(rows: readonly CourseRow[], defaultId: string | null): ListEntry[] {
    const all = rows.map((r, index): ListEntry => ({
        index, id: r.id, title: r.title, author: r.creator?.kind === 'admin' ? 'admin' : 'pilot', gates: r.gates, isDefault: r.id === defaultId
    }));
    const first = all.filter((e) => e.isDefault);
    return [...first, ...all.filter((e) => !e.isDefault)].slice(0, LIST_MAX);
}

/** The words the two pieces show (texts live in packages/i18n/locales/fly/course). */
export interface SwitchWords {
    /** the button's label: 'Course: on' or 'Course: off' */
    label(on: boolean): string;
    /** the button's tooltip and accessible name, with its key */
    name(on: boolean): string;
}

/** The on-screen Course on/off: a button of the top row. `paint` sets its state (cheap: it writes only on a change). */
export function switchButton(words: SwitchWords, press: () => void): { el: HTMLButtonElement; paint(s: SwitchState): void } {
    const text = h('span', { class: 'course-switch-label' });
    const el = h('button', { type: 'button', class: 'btn course-switch', 'data-action': 'course-switch', 'data-testid': 'course-switch' }, gateIcon(), text);
    el.hidden = true;
    el.addEventListener('click', () => {
        press();
        // the key Space arms the drone: the focus must not stay on this button
        el.blur();
    });
    let last = '';
    return {
        el,
        paint(s) {
            const key = `${s.shown}:${s.on}`;
            if (key === last) return;
            last = key;
            el.hidden = !s.shown;
            el.classList.toggle('on', s.on);
            el.setAttribute('aria-pressed', String(s.on));
            text.textContent = words.label(s.on);
            el.title = words.name(s.on);
            el.setAttribute('aria-label', words.name(s.on));
        }
    };
}

/** The words of 'Courses of this scene'. */
export interface ListWords {
    title: string;
    author(kind: ListEntry['author']): string;
    gates(n: number): string;
    isDefault: string;
}

/** The window 'Courses of this scene' (its own 44 px cross, ui/dom.ts panel): one press on a row flies that course. */
export function courseListPanel(parent: HTMLElement, entries: readonly ListEntry[], words: ListWords, pick: (e: ListEntry) => void, onClose: () => void): () => void {
    const p = panel(words.title, () => { p.close(); onClose(); });
    p.root.classList.add('course-list');
    p.root.setAttribute('data-testid', 'course-list');
    const list = h('div', { class: 'course-list-rows' });
    for (const e of entries) {
        const facts = [words.author(e.author), words.gates(e.gates)];
        const row = h('button', { type: 'button', class: `course-list-row${e.isDefault ? ' default' : ''}`, 'data-action': 'course-list-pick', 'data-course': e.id },
            h('span', { class: 'course-list-name' }, e.title || e.id),
            h('span', { class: 'course-list-facts' }, facts.join(' · ')),
            e.isDefault ? h('span', { class: 'course-list-default' }, words.isDefault) : null);
        row.addEventListener('click', () => { p.close(); pick(e); });
        list.append(row);
    }
    p.body.append(list);
    parent.append(p.root);
    list.querySelector<HTMLButtonElement>('button')?.focus();
    return () => p.close();
}

/** A gate frame: the course's own sign (the button keeps it when a narrow screen hides the label). */
function gateIcon(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    const r = document.createElementNS(ns, 'path');
    r.setAttribute('d', 'M4 17V4h12v13M7 17V7h6v10');
    r.setAttribute('fill', 'none');
    r.setAttribute('stroke', 'currentColor');
    r.setAttribute('stroke-width', '2');
    svg.append(r);
    return svg;
}
