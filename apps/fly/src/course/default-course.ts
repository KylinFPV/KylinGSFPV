// Lane m87-default-page (train 6, the owner's message 87 of 2026-12-20; the contract 'the scene's default course' in
// docs/wip/t6-plan.md). The published catalogue may name one saved course of a scene, `defaultCourse` (the server's id,
// DATA_DIR/tracks/<scene>/<id>/). When the scene opens with no `course=` in the address, the page shows that course, on,
// unless the pilot turned the course off for this scene in this browser (remembered here, per scene). A link with
// `course=` always shows its own course. Pure rules; builtin/course.ts loads the course through its saved-course path.

/** the browser's list of scenes whose course the pilot turned off (newest last) */
export const COURSE_OFF_KEY = 'gsfpv.course.off';
/** how many scenes the off list keeps (estimate: more than the catalogue holds) */
const OFF_KEEP = 200;

/** A server course id of the scene: `<scene hex>-<8 hex>` (apps/api/tracks.py SERVER_ID). */
const SERVER_ID = /^([0-9a-f]{6,32})-[0-9a-f]{8}$/;

/** The default course a catalogue entry names for its own scene, or null (absent, malformed, or another scene's id). */
export function defaultCourseOf(meta: { id: string; defaultCourse?: unknown } | undefined): string | null {
    const v = meta?.defaultCourse;
    if (typeof v !== 'string') return null;
    const m = SERVER_ID.exec(v);
    return m && m[1] === meta!.id ? v : null;
}

/** Any `course=` in the address: the link's course wins over the scene's default. */
export function linkNamesCourse(search: string): boolean {
    return new URLSearchParams(search).has('course');
}

/** What the page does with the scene's default course when the scene's list of courses comes in. */
export type DefaultPlan =
    | { kind: 'load'; id: string; index: number }
    | { kind: 'skip'; why: 'none' | 'link' | 'sound' | 'off' | 'shown' | 'unlisted' };

export interface DefaultAsk {
    /** the address's query string */
    search: string;
    /** a Fly by Sound page: its course follows its own rules */
    sound: boolean;
    /** the catalogue's default course id for this scene (defaultCourseOf) */
    id: string | null;
    /** the pilot turned the course off for this scene (courseOff) */
    off: boolean;
    /** a course is shown or being made already */
    shown: boolean;
    /** the scene's saved courses as the server listed them */
    rows: readonly { id: string }[];
}

export function defaultPlan(a: DefaultAsk): DefaultPlan {
    if (a.id === null) return { kind: 'skip', why: 'none' };
    if (linkNamesCourse(a.search)) return { kind: 'skip', why: 'link' };
    if (a.sound) return { kind: 'skip', why: 'sound' };
    if (a.off) return { kind: 'skip', why: 'off' };
    if (a.shown) return { kind: 'skip', why: 'shown' };
    const index = a.rows.findIndex((r) => r.id === a.id);
    // the list holds the first page of sort=top: a default course not in it is ignored without a message (the contract)
    if (index < 0) return { kind: 'skip', why: 'unlisted' };
    return { kind: 'load', id: a.id, index };
}

type Store = Pick<Storage, 'getItem' | 'setItem'> | undefined;
const store = (): Store => {
    try {
        return globalThis.localStorage;
    } catch {
        return undefined;
    }
};

function offList(s: Store): string[] {
    try {
        const raw = s?.getItem(COURSE_OFF_KEY);
        const v: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

/** The pilot turned the course off for this scene in this browser. */
export function courseOff(scene: string, s: Store = store()): boolean {
    return offList(s).includes(scene);
}

/** Remember the pilot's on or off for this scene (blocked storage: nothing is kept, nothing breaks). */
export function rememberCourseOff(scene: string, off: boolean, s: Store = store()): void {
    const rest = offList(s).filter((x) => x !== scene);
    try {
        s?.setItem(COURSE_OFF_KEY, JSON.stringify((off ? [...rest, scene] : rest).slice(-OFF_KEEP)));
    } catch {
        // blocked storage
    }
}
