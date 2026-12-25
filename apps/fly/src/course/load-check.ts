// Lane m87-fit (the owner's message 87 of 2026-12-20): the load check of a saved course on the pilot's own walls and what
// the pilot is told after it. One rule with the editor (trackProblems of @gsfpv/tracks: a route course is held to its route,
// as the generator laid it), and one decision of the lead (2026-12-20): a saved course, the server's or the pilot's own, is
// never hidden by the wall check; where a gate or a leg still touches a wall it is shown with one warning line.
// Pure (no DOM, no worker scope): the course worker runs loadCheck, course.ts maps the verdict by fitShown, Node tests both.
import type { VoxelCollision } from '@gsfpv/collision';
import { marginOf, trackProblems } from '@gsfpv/tracks';
import type { CourseProblem } from '@gsfpv/tracks';
import type { TrackFile } from '@shramko/sonic-fpv';

/** What the load check says of a course on these walls: it fits, or it is shown with the problems that still stand. */
export type FitVerdict =
    | { readonly fit: 'fits' }
    | { readonly fit: 'touches'; readonly problems: readonly CourseProblem[] };

/**
 * The saved course on the pilot's walls, by the editor's own rule (trackProblems), at the margin it was laid with
 * (marginOf: a smaller course of fitCourse is proven at its own), for the craft flown now (a route course's limits).
 */
export function loadCheck(track: TrackFile, walls: VoxelCollision, transform: readonly [number, number, number, number], craftRadiusM: number | null): FitVerdict {
    const problems = trackProblems(track, walls, [transform[0], transform[1], transform[2], transform[3]], marginOf(track), craftRadiusM);
    return problems.length === 0 ? { fit: 'fits' } : { fit: 'touches', problems };
}

/** one problem in a few words, for the page's hook and the diagnostics (not shown to the pilot) */
export function problemText(p: CourseProblem): string {
    switch (p.code) {
        case 'outside': return `${p.gate}: outside the walls' grid`;
        case 'start-wall': return `start: ${p.freeM.toFixed(2)} m from a wall`;
        case 'gate-wall': return `${p.gate}: ${p.freeM.toFixed(2)} m from a wall`;
        case 'leg-wall': return `${p.from}-${p.to}: ${p.freeM.toFixed(2)} m from a wall`;
        case 'gate-direction': return `${p.gate}: ${p.deg.toFixed(1)} deg off the leg`;
        case 'no-start': return 'no start';
    }
}

/** why a course is checked: a saved course of the scene's list, one the pilot named (a link, a row's Open), or a course
 *  already shown that is re-proven after a rescale or new walls */
export type FitPurpose = 'saved' | 'named' | 'again';

/** The line after the check: a locale key of the fly/course texts and its kind, or null for no line. Never a refusal. */
export interface FitShown {
    readonly key: 'course.server.loaded' | 'course.server.loadedWarned' | 'course.edit.saveOpenedWarned';
    readonly kind: 'done' | 'info';
}

/** The verdict as the pilot sees it: the course is always shown; a warning line where a wall still touches it. */
export function fitShown(v: FitVerdict, purpose: FitPurpose): FitShown | null {
    if (v.fit === 'fits') return purpose === 'again' ? null : { key: 'course.server.loaded', kind: 'done' };
    // a course the pilot opened by name: the editor names the warnings and Save fixes them in one press (lane n-save)
    if (purpose === 'named') return { key: 'course.edit.saveOpenedWarned', kind: 'info' };
    return { key: 'course.server.loadedWarned', kind: 'info' };
}
