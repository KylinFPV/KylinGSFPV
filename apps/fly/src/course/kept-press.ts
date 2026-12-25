/**
 * Lane fix-early-keys (train 6): what a course press does when the page cannot do it at once. The owner's rule: what a pilot
 * presses is never dropped silently, and never answered with a random course in place of the asked one.
 *
 * The faults it repairs (73e3b096's page, docs/wip/fix-early-keys.md, table (2)):
 * - Shift+T, the pause menu's 'Fly the course saved for this scene' and 'Courses of this scene' pressed before the scene's
 *   course list came in: Shift+T laid a random course (no rows yet) and the link course was dropped; the two menu items were
 *   disabled and said nothing.
 * - Shift+G, Ctrl+Shift+G and the menu's 'Generate a course' pressed while the link course loaded: the page was busy, so the
 *   press went to generate()'s 'wait' answer, which has no line for a load: no dialog, no line.
 * - A room's course (adopt) handed over while the link course loaded was dropped (the load kept the page busy); one handed
 *   over before the list came in was laid, then the link course replaced it.
 *
 * Now: a press that needs the list is kept and done when the list comes (`listPress`, a short line meanwhile); a press that
 * asks for a course the pilot chose replaces a course that is only being LOADED (`overLoad`; a course being MADE keeps its
 * progress answer); and a course the page brings by itself (the link's, the scene's default) never replaces one the pilot
 * chose (`pageMayLay`). Pure: course.ts passes its state, nothing here reads the DOM.
 */

/** The presses that need the scene's course list: key Shift+T with no course shown, the menu's two list items. */
export type ListAction = 'toggle' | 'load' | 'list';

/** The page's state at a list press, as course.ts knows it. */
export interface ListPressState {
    /** the scene's course list is asked and not in yet */
    listPending: boolean;
    /** a course is laid now */
    laid: boolean;
    /** a course is on its way by itself (the link's, a share record's, the default one, a load or a making in progress) */
    courseComing: boolean;
}

/**
 * - `now`: do it now
 * - `keep`: keep the press, show `line`, do it when the list comes in (`KeptListPress.take`)
 * - `coming`: Shift+T with no course: the course on its way is what the press asks for; show `line`, nothing else
 */
export type ListPressPlan =
    | { kind: 'now' }
    | { kind: 'keep'; line: 'course.list.coming' }
    | { kind: 'coming'; line: 'course.coming' };

export function listPress(a: ListAction, s: ListPressState): ListPressPlan {
    if (a === 'toggle' && s.laid) return { kind: 'now' };
    if (a === 'toggle' && s.courseComing) return { kind: 'coming', line: 'course.coming' };
    if (s.listPending) return { kind: 'keep', line: 'course.list.coming' };
    return { kind: 'now' };
}

/** The last list press kept until the list comes in (one at a time: a newer press is the pilot's latest wish). */
export class KeptListPress {
    private kept: ListAction | null = null;

    keep(a: ListAction): void {
        this.kept = a;
    }

    get waiting(): ListAction | null {
        return this.kept;
    }

    /** the list came in (or the scene changed: `drop`): the kept press, once */
    take(): ListAction | null {
        const a = this.kept;
        this.kept = null;
        return a;
    }

    drop(): void {
        this.kept = null;
    }
}

/** What the page is busy with: nothing, loading a course (a served, shared or default course: fetched, then checked), or
 *  making one (the worker's generation). */
export type BusyWith = 'none' | 'load' | 'make';

/** Who asks for a course: the pilot (the dialog's build, Fly by Sound's direct press, a room's course, a list pick) */
export type CourseAsker = 'pilot' | 'room';

/**
 * A course the pilot (or the pilot's room) asks for while the page is busy:
 * - `go`: the page is free, lay it
 * - `replace`: end the job first (a load always; a making only for a room's course, which every racer must fly), then lay it
 * - `wait`: the pilot's own making goes on (its progress box answers the press)
 */
export function overLoad(busy: BusyWith, who: CourseAsker): 'go' | 'replace' | 'wait' {
    if (busy === 'none') return 'go';
    if (busy === 'load' || who === 'room') return 'replace';
    return 'wait';
}

/** The page's state when the scene's list first comes in with rows. */
export interface SavedOfferState {
    /** a course is laid */
    laid: boolean;
    /** the page is loading or making a course, or the link's course is loaded next */
    busy: boolean;
    /** the pilot or the pilot's room asked for a course (a room's adopt, a kept list press) */
    chose: boolean;
}

/**
 * Integration car 19 (review minor 2 of fix-early-keys): 'This scene has a course saved by pilots: Shift+T flies it' only
 * when no course is laid, none is coming, and nobody asked for one: it showed while a room's course was on its way.
 * course.ts asks link.ts firstOffer (which marks the scene offered) only after this says yes.
 */
export function savedOffer(s: SavedOfferState): boolean {
    return !s.laid && !s.busy && !s.chose;
}

/** The Generate press (Shift+G, Ctrl+Shift+G, the menu) while busy: a load does not stop the dialog (its build replaces
 *  the load); a making answers with its progress (`generate-dialog.ts pressAction` sees busy only then). */
export function busyForDialog(busy: BusyWith): boolean {
    return busy === 'make';
}
