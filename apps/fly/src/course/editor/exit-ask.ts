// Lane m87-exit S2 (the owner's message 87: "I press Exit and it does not exit"): Exit (the top bar's button or key Esc)
// closes the editor on the FIRST press. With changes that are not saved a small dialog asks first: Save / Leave without
// saving / Stay. Before, the first press only wrote a line in the bar and a second press was needed, which the pilot
// read as "Exit does nothing". The dialog reuses the look of the editor's other question (parts/life.css).
// This file is the model (no DOM, no i18n: a Node test holds it); exit-dialog.ts draws the dialog.

/** the pilot's answer to the question before leaving the editor with unsaved changes */
export type ExitChoice = 'save' | 'leave' | 'stay';

/** what one Exit press did */
export type ExitOutcome = 'closed' | 'saved' | 'left' | 'stayed' | 'kept';

/** the texts of the dialog (packages/i18n/locales/fly/course) */
export const EXIT_KEYS = {
    title: 'course.edit.exit.title',
    body: 'course.edit.exit.body',
    save: 'course.edit.exit.save',
    leave: 'course.edit.exit.leave',
    stay: 'course.edit.exit.stay',
    close: 'course.edit.exit.close',
} as const;

/** the buttons from left to right; the focus starts on Save */
export const EXIT_BUTTONS: readonly ExitChoice[] = ['stay', 'leave', 'save'];

/** what the editor gives the Exit step */
export interface ExitDeps {
    /** the gates changed since the editor opened or the course was saved */
    readonly changed: () => boolean;
    /** shows the dialog (askExit) and gives the answer */
    readonly ask: () => Promise<ExitChoice>;
    /** saves as the Save button does; true when the course is saved now (no name or a refused save: false, it said why) */
    readonly save: () => Promise<boolean>;
    /** closes the editor (closeEdit) */
    readonly close: () => void;
    /** car 15 (seam m87-exit x edit4s): Leave without saving is a loss the pilot confirmed; the draft keeper keeps the course
     *  marked dropped (still in Versions), so the next open does not bring the left changes back and ask at Exit again */
    readonly drop?: () => void;
}

/**
 * One Exit press: without changes the editor closes at once; with changes the dialog's answer decides. Save closes only
 * when the save went through, otherwise the editor stays with the line that says what is missing (the name, a refusal).
 */
export async function exitEditor(d: ExitDeps): Promise<ExitOutcome> {
    if (!d.changed()) {
        d.close();
        return 'closed';
    }
    const choice = await d.ask();
    if (choice === 'stay') return 'stayed';
    if (choice === 'leave') {
        d.drop?.();
        d.close();
        return 'left';
    }
    if (!(await d.save())) return 'kept';
    d.close();
    return 'saved';
}

/** what a key does in the open dialog */
export type ExitKeyStep =
    | { readonly kind: 'answer'; readonly choice: ExitChoice }
    | { readonly kind: 'focus'; readonly index: number }
    | { readonly kind: 'press' }
    | { readonly kind: 'block' };

/** a key in the open dialog, `focused`: the index in EXIT_BUTTONS of the button with the focus (-1: none, the cross) */
export function exitAskKey(code: string, shift: boolean, focused: number): ExitKeyStep {
    const n = EXIT_BUTTONS.length;
    if (code === 'Escape') return { kind: 'answer', choice: 'stay' };
    if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') return { kind: 'press' };
    const back = (code === 'Tab' && shift) || code === 'ArrowLeft';
    const on = (code === 'Tab' && !shift) || code === 'ArrowRight';
    if (back) return { kind: 'focus', index: focused <= 0 ? n - 1 : focused - 1 };
    if (on) return { kind: 'focus', index: focused < 0 || focused >= n - 1 ? 0 : focused + 1 };
    return { kind: 'block' };
}
