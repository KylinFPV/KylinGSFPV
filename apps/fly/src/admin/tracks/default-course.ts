// A scene's default course (train 6, lane m87-default-admin; contract docs/wip/t6-plan.md "the scene's default course"): the
// catalogue entry's optional `defaultCourse`, the id of a saved course of THAT scene that pilots see (not hidden). The admin picks it
// in the Scenes tab (default-course-picker.ts) or with Make default / Remove default in the Tracks tab; both write the catalogue
// DRAFT, and Publish makes it live like any scene field. The server (apps/api/admin.py clean_scene) drops an id that is not a
// visible course of the scene. No DOM and no i18n here, so the list and the draft edit are tested in Node
// (tools/bench/test/admin-default-course.test.ts).
import type { AdminTrackRow } from './model';
import { isHidden, markParts } from './model';

/** Who made a course, as the list shows it (the creator's mark, tracks.py _mark). */
export type CourseAuthorKind = 'admin' | 'pilot' | 'generator' | 'other';

/** One entry of the 'Default course' drop-down. */
export interface DefaultCourseOption {
    readonly id: string;
    readonly title: string;
    readonly author: CourseAuthorKind;
    /** the pilot's typed name, null for the admin and the generator */
    readonly name: string | null;
    /** ISO time the course was created */
    readonly created: string;
    readonly gates: number;
}

/** The catalogue entry's field, read loosely (CatalogScene of @gsfpv/scenes does not name it; the server is the check). */
export interface WithDefaultCourse {
    defaultCourse?: string;
}

/** The courses that may be a scene's default: every course pilots see (the admin's own and pilots'), the admin's first, then
 *  the newest first. A hidden course is left out: the server would drop it (clean_scene). */
export function defaultCourseOptions(rows: readonly AdminTrackRow[]): DefaultCourseOption[] {
    const out = rows.filter((r) => !isHidden(r)).map((r): DefaultCourseOption => {
        const m = markParts(r.creator);
        return { id: r.id, title: r.title, author: m?.kind ?? 'other', name: m?.name ?? null, created: r.created, gates: r.gates };
    });
    const rank = (o: DefaultCourseOption): number => (o.author === 'admin' ? 0 : 1);
    return out.sort((a, b) => rank(a) - rank(b) || (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? -1 : 1));
}

/** The drop-down's chosen value: the entry's default when it is in the list, else '' (None). */
export function selectedDefault(options: readonly DefaultCourseOption[], current: string | undefined): string {
    return current && options.some((o) => o.id === current) ? current : '';
}

/** The default course of a scene in a catalogue (draft or published), or ''. */
export function defaultOf(scenes: readonly unknown[] | undefined, scene: string): string {
    const s = (scenes ?? []).find((x) => (x as { id?: unknown }).id === scene) as WithDefaultCourse | undefined;
    return typeof s?.defaultCourse === 'string' ? s.defaultCourse : '';
}

/** Writes the field into a catalogue entry: an id sets it, '' removes it (absent means no default). */
export function setDefault(entry: WithDefaultCourse, id: string): void {
    if (id) entry.defaultCourse = id;
    else delete entry.defaultCourse;
}

/** The simulator's page with the course loaded (course/link.ts serverOfLink), to look at it in a new tab. */
export function courseLink(locale: string, scene: string, id: string): string {
    return `/${locale}/fly/?${new URLSearchParams({ scene, course: id }).toString()}`;
}
