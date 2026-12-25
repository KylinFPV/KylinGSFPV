// Lane n-level2 S3 (the owner's eye, 2026-11-20: "Generate in the editor ... the old gates stayed"): the editor's Generate
// while the new course is built. On the dialog's Build the old gates go at once (the editor shows the same course with no
// gate, the progress box counts over it); with the dialog's Add here they stay (lane w1-dialog: the new gates join them).
// The new course replaces the empty one when it stands; Cancel or a failed build puts the old course back, as it was (the
// progress box's Cancel promises that nothing changes). Pure: no DOM, so a Node test holds it (tools/bench/test/level-regen.test.ts).
/** A course file as far as the wait reads it (the TrackFile of the page, any version): its gates. */
type Course = { readonly gates: readonly unknown[] };

/** The editor's course while a Generate builds: the one it showed before and where that came from. */
export interface RegenWait<T extends Course = Course> {
    readonly before: T;
    readonly source: string;
    readonly seed: number | null;
}

/** How a build that the editor waits on ended. */
export type RegenEnd = 'course' | 'cancel' | 'fail';

/** The wait a Build from the editor starts; null when nothing waits: Add here keeps the gates, or no build started. */
export function regenStart<T extends Course>(before: T | null, add: boolean, building: boolean, source: string, seed: number | null): RegenWait<T> | null {
    if (!before || add || !building) return null;
    return { before, source, seed };
}

/** The course the editor shows while it waits: the same course (scene, start, title) with no gate. */
export function waitingCourse<T extends Course>(w: RegenWait<T>): T {
    return { ...w.before, gates: [] };
}

/** The course the editor shows when the build ends: the old one back after Cancel or a failure; null: the new course. */
export function regenEnd<T extends Course>(w: RegenWait<T> | null, how: RegenEnd): RegenWait<T> | null {
    return w && how !== 'course' ? w : null;
}
