// Lane n-level2 (train 5, car 11; the owner: "Beginner, intermediate or professional ... where and how to build it in as
// conveniently as possible"): the ONE three-way level switch, Beginner / Intermediate / Pro, wherever a pilot chooses the
// level of a generated course: the pause menu's Course row (app/builtin/course.ts) and the Generate dialog
// (course/generate-dialog.ts). It shows and sets one value, the setting course.level (packages/prefs; default beginner);
// the code key of Intermediate stays `medium` (packages/tracks CourseLevel). Ids: `data-testid="course-level"`, buttons
// `data-level="beginner|medium|pro"`, the same in every place. The model and the press rule are pure (tools/bench/test/
// level-switch.test.ts); levelSwitch is the DOM.
import { isRouteCourse, parseCourseLink } from '@gsfpv/tracks';
import type { CourseLevel, TrackFile } from '@gsfpv/tracks';
import { h } from '../ui/dom';

/** the three levels in the switch's order */
export const SWITCH_LEVELS: readonly CourseLevel[] = ['beginner', 'medium', 'pro'];
/** a stored value that is no level (an old profile, a test page without the setting) reads as this */
export const SWITCH_DEFAULT: CourseLevel = 'beginner';

type Words = (key: string, vars?: Record<string, string | number>) => string;

/** course.level as stored (any value) read as a level */
export function levelOf(v: unknown): CourseLevel {
    return SWITCH_LEVELS.includes(v as CourseLevel) ? (v as CourseLevel) : SWITCH_DEFAULT;
}

/** a level's short name for people (Beginner, Intermediate, Pro). S2: ONE locale key per level in every place (Settings, the
 *  switch, the dialog, the chip): the setting's own option `set.course.level.opt.<level>` */
export function levelName(level: CourseLevel, t: Words): string {
    return t(`set.course.level.opt.${level}`);
}

/**
 * S2: the level the course chip shows beside the course's name: a generated course's own level (its link `g2.`/`g3.` names
 * it, or a route course saved under its own id names it in its version, as tracks courseLevelOf reads them); null for a course
 * built by hand or laid by an old generator (the legacy `g1.` link names no level: the chip then names none).
 */
export function chipLevel(track: Pick<TrackFile, 'id'> & Partial<Pick<TrackFile, 'generator'>>): CourseLevel | null {
    const link = parseCourseLink(track.id);
    if (link && link.kind === 'request') return link.request.level;
    if (!isRouteCourse(track)) return null;
    const code = String(track.generator!.version).split('.')[1]?.[0];
    return SWITCH_LEVELS.find((l) => l[0] === code) ?? null;
}

/** the chip's words: the course's name, and its level beside it when it has one */
export function chipText(title: string, level: CourseLevel | null, t: Words): string {
    return level ? t('course.chip', { name: title, level: levelName(level, t) }) : title;
}

export interface SwitchButton {
    readonly id: CourseLevel;
    readonly label: string;
    readonly pressed: boolean;
}

/** the switch's three buttons, the pilot's level pressed */
export function switchModel(level: unknown, t: Words): readonly SwitchButton[] {
    const now = levelOf(level);
    return SWITCH_LEVELS.map((id) => ({ id, label: levelName(id, t), pressed: id === now }));
}

/**
 * What a press on `picked` in the pause menu's Course row does: 'build' lays a new course at that level from the pilot's
 * place at once; 'confirm' first shows the one confirm line, because the course shown has a lap time that a new course drops
 * (`timed`). `confirming`: the level the confirm line is open for; a second press on that same level builds.
 */
export function rowPress(picked: CourseLevel, timed: boolean, confirming: CourseLevel | null): 'build' | 'confirm' {
    return !timed || confirming === picked ? 'build' : 'confirm';
}

export interface LevelSwitchOptions {
    readonly level: unknown;
    readonly t: Words;
    readonly pick: (level: CourseLevel) => void;
    /** each button's data-action is `${action}-${level}` (the dialog keeps its gen-level-* actions) */
    readonly action?: string;
    /** extra class names of the group (its place's layout) */
    readonly className?: string;
}

export interface LevelRowOptions {
    /** the pilot's level now (course.level) */
    readonly level: unknown;
    readonly t: Words;
    /** the course shown has a lap time that a new course drops */
    readonly timed: () => boolean;
    /** lays a new course at `level` from the pilot's place (the owner of the row sets course.level and closes the menu) */
    readonly build: (level: CourseLevel) => void;
    /** the level in numbers (generate-dialog.ts levelLine) */
    readonly line: (level: CourseLevel) => string;
}

/**
 * The pause menu's Course row (a whole-width row at the menu's top, app/menu.ts addRow): its title, the switch, the pilot's
 * level in numbers and, when the course shown has a time, the one confirm line (build at that level, or keep the course).
 */
export function levelRow(o: LevelRowOptions): HTMLElement {
    const row = h('section', { class: 'sum-row course-level-row', 'data-testid': 'course-level-row', 'aria-label': o.t('course.level.title') });
    let confirming: CourseLevel | null = null;
    const press = (level: CourseLevel): void => {
        if (rowPress(level, o.timed(), confirming) === 'build') return o.build(level);
        confirming = level;
        paint();
    };
    const paint = (): void => {
        const shown = confirming ?? levelOf(o.level);
        const ask = confirming
            ? h('div', { class: 'course-level-ask', 'data-testid': 'course-level-confirm' },
                h('p', { class: 'gen-warn', role: 'status' }, o.t('course.level.confirm', { level: levelName(confirming, o.t) })),
                h('div', { class: 'gen-actions' },
                    h('button', { type: 'button', class: 'btn', 'data-action': 'course-level-keep', onclick: () => { confirming = null; paint(); } }, o.t('course.level.keep')),
                    h('button', { type: 'button', class: 'btn primary', 'data-action': 'course-level-build', onclick: () => press(confirming ?? shown) }, o.t('course.level.build', { level: levelName(confirming, o.t) }))))
            : null;
        const parts: HTMLElement[] = [
            h('h3', { class: 'course-level-title' }, o.t('course.level.title')),
            levelSwitch({ level: shown, t: o.t, pick: press }),
            h('p', { class: 'gen-line', 'data-testid': 'course-level-line' }, o.line(shown))
        ];
        if (ask) parts.push(ask);
        row.replaceChildren(...parts);
    };
    paint();
    return row;
}

/** The switch on the page: a group of three toggle buttons, aria-pressed on the pilot's level. */
export function levelSwitch(o: LevelSwitchOptions): HTMLElement {
    const act = o.action ?? 'course-level';
    const buttons = switchModel(o.level, o.t).map((b) =>
        h('button', { type: 'button', class: `btn gen-choice${b.pressed ? ' primary' : ''}`, 'data-level': b.id, 'data-action': `${act}-${b.id}`, 'aria-pressed': b.pressed ? 'true' : 'false', onclick: () => o.pick(b.id) }, b.label));
    return h('div', { class: `gen-row course-level${o.className ? ` ${o.className}` : ''}`, role: 'group', 'aria-label': o.t('course.gen.levelTitle'), 'data-testid': 'course-level' }, ...buttons);
}
