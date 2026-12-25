// Lane gen4b, B1 (design C:/dev/.gsfpv-lanes/designs/gen4.md section 3, complaints G7-G9 and the end of G3): the 'Generate a
// course' dialog. Shift+G, the pause menu's item and the editor's G open it (app/builtin/course.ts openGenerateDialog): the
// pilot picks the level (Beginner, Intermediate, Pro) and the spread (Compact, Whole scene), reads what is replaced, and presses
// the main button (or Enter). Nothing is built and nothing is deleted before that press; the cross, Cancel and Esc build
// nothing. The model (dialogModel) is pure so the test reads every text and button without a page; GenerateDialog is its DOM.
// Lane w1-dialog (train 5, R2 of designs/w1-diag.md; the owner's brief line 667): the spread row became WHERE. Here (the
// default, every time the dialog opens) lays a compact course round the drone; Whole scan begins at the drone and spreads
// over the scan. One line says the course is laid where the drone is (fly there, pause, Shift+G: the owner's idea d).
// S2 (idea c): Add here, offered only over a course: it keeps the course's gates and adds more round the drone
// (packages/tracks extend.ts); the line beside it says that Here and Whole scan replace the course.
import { GAPS_MAX_M, LEVELS, LEVEL_TABLE, VOXEL_VIEW_GATES, courseAsk, craftScaleOf, fitGaps, gapsFloorM, gapsValid, levelGaps } from '@gsfpv/tracks';
import type { CourseAsk, CourseGaps, CourseLevel, GapsFix, LevelRules, LevelTarget } from '@gsfpv/tracks';
import { keysFor } from '@gsfpv/prefs';
import { h } from '../ui/dom';
import { levelName, levelSwitch } from './level-switch';

export type GenerateFrom = 'flight' | 'menu' | 'editor';
export const COURSE_LEVELS: readonly CourseLevel[] = ['beginner', 'medium', 'pro'];
/** Where a new course goes: 'here' a compact course round the drone, 'scan' from the drone over the whole scan, 'add' more
 *  gates round the drone joined to the course shown (only when one is shown) */
export type CourseWhere = 'here' | 'scan' | 'add';
export const COURSE_WHERES: readonly CourseWhere[] = ['here', 'scan', 'add'];
/** the dialog's choice every time it opens: no thought needed */
export const DEFAULT_WHERE: CourseWhere = 'here';

/** What the dialog is opened over. */
export interface DialogState {
    readonly level: CourseLevel;
    readonly where: CourseWhere;
    /** the voxels-only view is on (store 'voxels.show' is 'only'): the whole scene, any scan quality */
    readonly voxelsOnly: boolean;
    /** gates of the course shown now; 0 without one */
    readonly shownGates: number;
    /** the editor holds changes that were not saved */
    readonly unsaved: boolean;
    /** lane m90-gen: the key of 'course.generate' as the keymap shows it (KeyRouter.caps); absent: the keymap's default */
    readonly pressKey?: string;
    /** lane m90-gen S3: the pilot's own distance between gates (prefs course.gaps); null: the level's own distances */
    readonly gaps?: CourseGaps | null;
    /** the flown craft's bound radius (m): the level's distances and the least distance scale with it; absent: the 5 inch */
    readonly craftRadiusM?: number | null;
    /** what the last typed distances had corrected (fitGaps); absent or empty: nothing */
    readonly gapsFix?: readonly GapsFix[];
}

export interface ChoiceButton<T> {
    readonly id: T;
    readonly label: string;
    readonly pressed: boolean;
}

export interface DialogModel {
    readonly title: string;
    readonly levels: readonly ChoiceButton<CourseLevel>[];
    /** the chosen level in numbers: gates, opening, turns */
    readonly levelLine: string;
    /** empty in the voxels-only view: the whole scene is set there and `whereLine` says so */
    readonly wheres: readonly ChoiceButton<CourseWhere>[];
    readonly whereLine: string;
    /** lane m90-gen: the course is laid where the drone was at the press of the key (or the window's open) and the drone
     *  waits there; for another place, fly there and press the key (the owner's message 90) */
    readonly hint: string;
    /** 'Replaces the current course (N gates)' when a course is shown, else null */
    readonly replaces: string | null;
    /** 'Your unsaved changes are lost' when the editor holds unsaved changes, else null */
    readonly lost: string | null;
    readonly main: string;
    readonly cancel: string;
    /** what the main button asks the generator for (the seed is added by the page) */
    readonly request: CourseAsk;
    /** Add here: the course shown keeps its gates and the request's course is joined to it */
    readonly add: boolean;
    /** lane m90-gen S3: the row 'Distance between gates: from [ ] m to [ ] m'; null in the voxels-only view (the whole scene) */
    readonly gapsRow: GapsRow | null;
}

/** lane m90-gen S3 (the owner's message 90): the pilot's least and greatest distance between gates, under the level row */
export interface GapsRow {
    readonly title: string;
    readonly from: string;
    readonly to: string;
    readonly unit: string;
    /** the values in the two fields: the pilot's own, else the chosen level's */
    readonly gaps: CourseGaps;
    /** the level's own distances (what Reset returns to) */
    readonly level: CourseGaps;
    /** the least value the 'from' field takes: the gate's own size plus a margin (gapsFloorM) */
    readonly floorM: number;
    readonly topM: number;
    /** the pilot set his own values: Reset is shown */
    readonly own: boolean;
    readonly reset: string;
    readonly resetTip: string;
    /** the line saying what was corrected in the typed values, else null */
    readonly fixed: string | null;
}

type Words = (key: string, vars?: Record<string, string | number>) => string;

/** degrees of the largest turn a level allows, from its cosine (rounded to 5 deg for the line) */
export function turnDeg(cosMin: number): number {
    return Math.round((Math.acos(Math.max(-1, Math.min(1, cosMin))) * 180) / Math.PI / 5) * 5;
}

/** int4 car 10: every course the dialog asks is the level's route (courseAsk, generation 3), so the line names the route's
 *  gates and largest turn (`table`, route.ts LEVEL_TABLE: beginner 11 to 13 gates, turns up to 35 degrees), not the walk's
 *  (LEVELS: 5 to 8, 60 degrees, only plan.ts's fallback); the openings are the level's in both (`rules`, the route's
 *  opening ladder is rules.openings) */
export function levelLine(level: CourseLevel, t: Words, rules: Readonly<Record<CourseLevel, LevelRules>> = LEVELS, table: Readonly<Record<CourseLevel, LevelTarget>> = LEVEL_TABLE): string {
    const r = table[level];
    return t('course.gen.levelLine', { min: r.gatesMin, max: r.gatesMax, d: rules[level].openingD, deg: r.maxTurnDeg });
}

/** The dialog's texts, buttons and the request of its main button. */
export function dialogModel(s: DialogState, t: Words, rules: Readonly<Record<CourseLevel, LevelRules>> = LEVELS): DialogModel {
    const wide = s.voxelsOnly || s.where === 'scan';
    // Add here exists only over a course (and not in the voxels-only view, which always lays the whole scene)
    const add = s.where === 'add' && s.shownGates > 0 && !s.voxelsOnly;
    const where: CourseWhere = s.where === 'add' && !add ? 'here' : s.where;
    return {
        title: t('course.gen.title'),
        levels: COURSE_LEVELS.map((id) => ({ id, label: levelName(id, t), pressed: id === s.level })),
        levelLine: levelLine(s.level, t, rules),
        wheres: s.voxelsOnly ? [] : COURSE_WHERES.filter((id) => id !== 'add' || s.shownGates > 0).map((id) => ({ id, label: t(`course.gen.where.${id}`), pressed: id === where })),
        whereLine: s.voxelsOnly ? t('course.gen.whereVoxels', { n: VOXEL_VIEW_GATES }) : t(`course.gen.whereLine.${where}`),
        hint: t('course.gen.whereHint', { key: s.pressKey ?? keysFor('course.generate')[0]?.cap ?? '' }),
        replaces: s.shownGates > 0 ? t(add ? 'course.gen.keeps' : s.voxelsOnly ? 'course.gen.replacesVoxels' : 'course.gen.replaces', { n: s.shownGates }) : null,
        lost: s.unsaved ? t('course.gen.lost') : null,
        main: t(add ? 'course.gen.add' : s.shownGates > 0 ? 'course.gen.replace' : 'course.gen.build'),
        cancel: t('course.gen.cancel'),
        request: withGaps(courseAsk(s.level, wide ? 'wide' : 'compact', s.voxelsOnly), s.voxelsOnly ? null : s.gaps ?? null),
        add,
        gapsRow: s.voxelsOnly ? null : gapsRow(s, t)
    };
}

/** the ask with the pilot's distances; without them the ask stays exactly the level's (the course every link laid before) */
function withGaps(ask: CourseAsk, gaps: CourseGaps | null): CourseAsk {
    return gapsValid(gaps) ? { ...ask, gaps: { minM: gaps.minM, maxM: gaps.maxM } } : ask;
}

/** lane m90-gen S3: the distance row of the dialog: the pilot's values or the level's, Reset, the corrected line */
export function gapsRow(s: DialogState, t: Words): GapsRow {
    const level = levelGaps(s.level, craftScaleOf(s.craftRadiusM));
    const floorM = gapsFloorM(s.level, s.craftRadiusM ?? undefined);
    const own = gapsValid(s.gaps);
    const gaps = own ? s.gaps! : level;
    const fix = s.gapsFix ?? [];
    return {
        title: t('course.gen.gapsTitle'), from: t('course.gen.gapsFrom'), to: t('course.gen.gapsTo'), unit: t('course.gen.gapsUnit'),
        gaps, level, floorM, topM: GAPS_MAX_M, own,
        reset: t('course.gen.gapsReset'), resetTip: t('course.gen.gapsResetTip', { min: level.minM, max: level.maxM }),
        fixed: fix.length ? t('course.gen.gapsFixed', { min: gaps.minM, max: gaps.maxM, floor: floorM, top: GAPS_MAX_M }) : null
    };
}

/** lane m90-gen S3: the pilot's typed distances for the dialog's state: corrected to the bounds, with what was corrected */
export function typedGaps(s: DialogState, asked: { readonly minM: number; readonly maxM: number }): { gaps: CourseGaps; gapsFix: GapsFix[] } {
    const r = fitGaps(asked, gapsFloorM(s.level, s.craftRadiusM ?? undefined));
    return { gaps: r.gaps, gapsFix: r.fixed };
}

/** lane fix-gen3: the answer to Here when no course of the level fits round the drone (planCourse 'not-here'), shown in the
 *  course box of 'no room' (progress-box.ts NoRoomModel): what is wrong, what to do, and the one press on (`to` null: the
 *  page builds the same ask over the whole scan) */
export function notHereModel(t: Words): { kind: 'noRoom'; text: string; action: string; to: null; close: string } {
    return { kind: 'noRoom', text: t('course.gen.notHere'), action: t('course.gen.notHereWide'), to: null, close: t('course.gen.close') };
}

/** lane m90-gen: the answer when no course with the pilot's distances between gates fits where asked (planCourse 'gaps'),
 *  in the same box: the distances named, and the one press on builds the same ask with the level's own distances */
export function gapsModel(t: Words, gaps: CourseGaps, level: CourseGaps): { kind: 'noRoom'; text: string; action: string; to: null; close: string } {
    return { kind: 'noRoom', text: t('course.gen.gapsNone', { min: gaps.minM, max: gaps.maxM }), action: t('course.gen.gapsLevel', { min: level.minM, max: level.maxM }), to: null, close: t('course.gen.close') };
}

/** lane m90-gen: the ask the gaps box's press builds: the same ask with the level's own distances */
export function levelGapsOf(ask: CourseAsk): CourseAsk {
    const { gaps: _drop, ...rest } = ask;
    return rest;
}

/** lane fix-gen3: the ask the not-here box's press builds: the same level, over the whole scan */
export function wideOf(ask: CourseAsk): CourseAsk {
    return { ...ask, spread: 'wide' };
}

export type PressAction = 'dialog' | 'direct' | 'wait';
/**
 * What Shift+G, the pause menu's item and the editor's G do: open the dialog (G9: no course is replaced before a yes). A press
 * while a course is being built is answered by its progress ('wait'); Fly by Sound builds at once ('direct': the ear pilot has
 * no visual dialog; its course ask is its own, sound-mode lines say what was built).
 */
export function pressAction(p: { readonly busy: boolean; readonly sonic: boolean }): PressAction {
    if (p.busy) return 'wait';
    return p.sonic ? 'direct' : 'dialog';
}

/** The dialog's keys by e.code, so every keyboard layout gives the same: Enter builds, Esc cancels (as the cross). */
export function dialogKey(code: string): 'build' | 'cancel' | null {
    if (code === 'Enter' || code === 'NumpadEnter') return 'build';
    return code === 'Escape' ? 'cancel' : null;
}

/** a pick in the dialog: the level, where, or the pilot's distances (null: Reset, the level's own again) */
export interface DialogPick {
    readonly level?: CourseLevel;
    readonly where?: CourseWhere;
    readonly gaps?: CourseGaps | null;
}

export interface DialogHandlers {
    /** the level was picked (the page remembers it); where is not remembered: the dialog opens on Here */
    readonly pick: (p: DialogPick) => void;
    /** `add`: Add here (keep the course shown and join the new gates to it) */
    readonly build: (request: CourseAsk, add: boolean) => void;
    readonly cancel: () => void;
}

/** The dialog on the page: a .panel with its own 44 px cross, over the paused flight. */
export class GenerateDialog {
    private root: HTMLDivElement | null = null;
    private state: DialogState | null = null;
    private onKey: ((e: KeyboardEvent) => void) | null = null;
    /** the distance row's fields, Reset and corrected line (null without the row) */
    private gapEls: { min: HTMLInputElement; max: HTMLInputElement; reset: HTMLButtonElement; fixed: HTMLElement } | null = null;

    constructor(private readonly parent: HTMLElement, private readonly t: Words, private readonly on: DialogHandlers) {}

    get isOpen(): boolean {
        return this.root !== null;
    }

    /** the model shown now (the page hook reads it); null when closed */
    model(): DialogModel | null {
        return this.state ? dialogModel(this.state, this.t) : null;
    }

    open(state: DialogState): void {
        this.state = state;
        this.paint();
        if (!this.onKey) {
            this.onKey = (e: KeyboardEvent) => {
                const k = dialogKey(e.code);
                if (e.repeat || k === null || !this.root) return;
                // review gen4b: Enter on another button the pilot focused (Cancel, the cross, a level) presses that button, as
                // a keyboard does everywhere; it never builds over the course the pilot chose to keep. The flight does not see it.
                if (k === 'build' && this.focusedOther(e.target)) return void e.stopImmediatePropagation();
                // the dialog is on top: the key is its own, the pause menu (Esc) and the editor's keys do not see it
                e.preventDefault();
                e.stopImmediatePropagation();
                if (k === 'build') this.build();
                else this.cancel();
            };
            addEventListener('keydown', this.onKey, true);
        }
    }

    /** closes without building (the page's own close: a new scene, the editor gone) */
    close(): void {
        if (this.onKey) removeEventListener('keydown', this.onKey, true);
        this.onKey = null;
        this.root?.remove();
        this.root = null;
        this.state = null;
        this.gapEls = null;
    }

    /** the key's target is a button of this dialog other than the main one */
    private focusedOther(target: EventTarget | null): boolean {
        const el = target as { tagName?: unknown; getAttribute?: (n: string) => string | null } | null;
        if (!el || !this.root || typeof el.tagName !== 'string' || el.tagName.toUpperCase() !== 'BUTTON') return false;
        return this.root.contains(target as Node) && el.getAttribute?.('data-action') !== 'gen-build';
    }

    private cancel(): void {
        this.close();
        this.on.cancel();
    }

    private build(): void {
        this.typed();
        const m = this.model();
        if (!m) return;
        this.close();
        this.on.build(m.request, m.add);
    }

    private pick(p: DialogPick): void {
        if (!this.state) return;
        this.state = { ...this.state, ...p, gapsFix: [] };
        this.on.pick(p);
        this.paint();
    }

    /** lane m90-gen S3: the two distance fields were changed (or Enter builds with what they hold): the values are corrected
     *  to the bounds and remembered; the fields, Reset and the corrected line change in place, so the focus stays in them */
    private typed(): void {
        if (!this.state || !this.gapEls) return;
        const { min, max } = this.gapEls;
        const asked = { minM: min.value.trim() === '' ? NaN : Number(min.value), maxM: max.value.trim() === '' ? NaN : Number(max.value) };
        const before = gapsRow(this.state, this.t).gaps;
        if (asked.minM === before.minM && asked.maxM === before.maxM) return;
        const { gaps, gapsFix } = typedGaps(this.state, asked);
        this.state = { ...this.state, gaps, gapsFix };
        this.on.pick({ gaps });
        this.fillGaps();
    }

    /** the distance fields, Reset and the corrected line from the state */
    private fillGaps(): void {
        const row = this.state ? dialogModel(this.state, this.t).gapsRow : null;
        if (!row || !this.gapEls) return;
        const { min, max, reset, fixed } = this.gapEls;
        min.value = String(row.gaps.minM);
        max.value = String(row.gaps.maxM);
        reset.hidden = !row.own;
        fixed.hidden = !row.fixed;
        fixed.textContent = row.fixed ?? '';
    }

    /** lane m90-gen S3: 'Distance between gates: from [ ] m to [ ] m  Reset' and the corrected line under it */
    private gapsNodes(row: GapsRow | null): HTMLElement[] {
        this.gapEls = null;
        if (!row) return [];
        const field = (id: 'min' | 'max', v: number, label: string): HTMLInputElement =>
            h('input', { type: 'number', class: 'gen-gap', inputmode: 'numeric', min: String(id === 'min' ? row.floorM : row.floorM + 1), max: String(row.topM), step: '1', value: String(v), 'aria-label': `${row.title}: ${label}`, 'data-testid': `gen-gap-${id}`, onchange: () => this.typed() });
        const min = field('min', row.gaps.minM, row.from);
        const max = field('max', row.gaps.maxM, row.to);
        const reset = h('button', { type: 'button', class: 'btn gen-gaps-reset', 'data-action': 'gen-gaps-reset', title: row.resetTip, 'aria-label': row.resetTip, onclick: () => this.pick({ gaps: null }) }, row.reset);
        reset.hidden = !row.own;
        const fixed = h('p', { class: 'gen-warn', 'data-testid': 'gen-gaps-fixed', role: 'status' }, row.fixed ?? '');
        fixed.hidden = !row.fixed;
        this.gapEls = { min, max, reset, fixed };
        return [h('div', { class: 'gen-gaps', role: 'group', 'aria-label': row.title, 'data-testid': 'gen-gaps' },
            h('span', { class: 'gen-gaps-title' }, `${row.title}:`), h('span', {}, row.from), min, h('span', {}, row.unit), h('span', {}, row.to), max, h('span', {}, row.unit), reset), fixed];
    }

    private paint(): void {
        const m = this.model();
        if (!m) return;
        const choice = <T extends string>(b: ChoiceButton<T>, act: string, go: () => void): HTMLButtonElement =>
            h('button', { type: 'button', class: `btn gen-choice${b.pressed ? ' primary' : ''}`, 'data-action': `${act}-${b.id}`, 'aria-pressed': b.pressed ? 'true' : 'false', onclick: go }, b.label);
        const x = h('button', { class: 'panel-x', type: 'button', 'aria-label': m.cancel, title: `${m.cancel} (Esc)`, 'aria-keyshortcuts': 'Escape', 'data-action': 'gen-x', onclick: () => this.cancel() }, '×');
        const root = h('div', { class: 'panel interactive gen-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': m.title, 'data-testid': 'gen-dialog' },
            h('div', { class: 'panel-head' }, h('h2', {}, m.title), x),
            // lane n-level2 S2: the level control IS the one switch (course/level-switch.ts, data-testid course-level), the same
            // as the pause menu's Course row; its buttons keep the dialog's gen-level-* actions
            levelSwitch({ level: this.state!.level, t: this.t, action: 'gen-level', pick: (level) => this.pick({ level }) }),
            h('p', { class: 'gen-line', 'data-testid': 'gen-level-line' }, m.levelLine),
            ...this.gapsNodes(m.gapsRow),
            m.wheres.length ? h('div', { class: 'gen-row', role: 'group', 'aria-label': this.t('course.gen.whereTitle') }, ...m.wheres.map((b) => choice(b, 'gen-where', () => this.pick({ where: b.id })))) : null,
            h('p', { class: 'gen-line', 'data-testid': 'gen-where-line' }, m.whereLine),
            h('p', { class: 'gen-line', 'data-testid': 'gen-where-hint' }, m.hint),
            m.replaces ? h('p', { class: 'gen-warn', 'data-testid': 'gen-replaces' }, m.replaces) : null,
            m.lost ? h('p', { class: 'gen-warn', 'data-testid': 'gen-lost' }, m.lost) : null,
            h('div', { class: 'gen-actions' },
                h('button', { type: 'button', class: 'btn gen-cancel', 'data-action': 'gen-cancel', onclick: () => this.cancel() }, m.cancel),
                h('button', { type: 'button', class: 'btn primary gen-main', 'data-action': 'gen-build', 'aria-keyshortcuts': 'Enter', title: `${m.main} (${this.t('course.gen.enter')})`, onclick: () => this.build() }, m.main)));
        // lane w1-dialog S3: a pick repaints the dialog; the focus stays on the button of the same action, so a pilot on keys
        // alone goes on with Tab from the choice made (the browser would else put the focus back at the page's start)
        const focused = this.root ? focusedAction(this.root) : null;
        this.root?.remove();
        this.parent.append(root);
        this.root = root;
        if (focused) Array.from(root.querySelectorAll('button')).find((b) => b.getAttribute('data-action') === focused)?.focus();
    }
}

/** the data-action of the dialog's button that holds the keyboard focus, null when the focus is elsewhere */
function focusedAction(root: HTMLElement): string | null {
    const el = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    return el && root.contains(el) ? el.getAttribute('data-action') : null;
}
