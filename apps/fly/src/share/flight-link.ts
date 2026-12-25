// The one place that writes a flight's address (lane n-share, the owner's wish 2 of 2026-11-20: "I flew by sound in a scene
// with gates, copied the Share address and sent it to a friend; the friend got the sound lessons, not the scene to fly").
// Every Share of a flight calls flightLink: the pause menu's and the top bar's Share of a normal flight (share/links.ts
// shareLink, when the place has a course or no scene page fits), the mode's Share in a flight by sound (sonic/feature.ts
// ctx.sonicShare through sonic/mode-keys.ts soundPlace), and the course chip (lane n-level). readFlightLink is how a browser
// that has never opened the site reads such an address: the table of tools/bench/test/share-links-table.test.ts holds both.
//
// An address says three things, each by a parameter the page already reads:
//   scene=<id>       the scan (and sz=<size> in a flight by sound; a normal flight carries its size in its shared settings)
//   course=<link>    the course (course/link.ts): a saved course `<id>.v<n>` (servedOfLink), a generated one `g1.`/`g2.`/`g3.`
//                    as the course feature wrote it (an opaque token here: never rebuilt, so the level inside it rides along),
//                    or (lane m87-share) `s.<share id>`, a course built or changed by hand that a share record carries (/s/<id>.json)
//   tf=<s>,<x>,<y>,<z> (lane m87-share) the scene placement the course was flown in: scale and offset (sceneTransformText)
//   sonic=<what>     the way of flying: absent, a normal flight; `fly`, a free flight by sound in that scene; a lesson id, that
//                    lesson (the scan lesson names its scan); `start`, the mode's start screen
// A course the pilot built by hand and never saved ('unsaved') travels inside the share record (lane m87-share: the owner's
// message 87, "he must share everything at once, the course too"): POST /api/share keeps the track and the address names it
// as `s.<share id>`; only when that record could not be made does the address carry the scene alone, and the Share says so.
// Pure: no DOM, no clock.
import { appendShared, flyDeepLink, parseSharedSettings, SCENE_ID_RE } from '@gsfpv/scenes';
import type { SceneRender, SharedSettings } from '@gsfpv/scenes';
import { COURSE_TOKEN, parseSonicLink, sonicLinkPath } from '@gsfpv/scenes/sonic-link';
import type { SonicLinkSound } from '@gsfpv/scenes/sonic-link';
import { servedOfLink } from '../course/link';
import type { PagePlace } from './links';

/**
 * The course of a place: a saved one (version 0: the link names none, the newest is flown), a generated one's link, one a share
 * record carries (`s.<share id>`), one never saved (with its track when the flight can give it: a share record then carries it),
 * none.
 */
export type LinkCourse =
    | { kind: 'served'; id: string; version: number }
    | { kind: 'generated'; link: string }
    | { kind: 'shared'; id: string }
    | { kind: 'unsaved'; track?: unknown }
    | null;

/** Where a pilot flies: the scene, its size, the course, the way of flying, the lesson (a flight by sound). */
export interface FlightPlace {
    sceneId: string;
    /** the Scene size a flight by sound names (sz=); a normal flight carries it in `shared` */
    size?: number;
    course: LinkCourse;
    /** 'test': a test flight from the editor, shared as the normal flight of that course */
    mode: 'normal' | 'sound' | 'test';
    /** a flight by sound: the lesson flown (absent: the free flight in the scene; 'start': the mode's start screen) */
    lesson?: string;
    /** a normal flight: how the scene's link asked it to be drawn (lane R; never the owner's entry) */
    render?: SceneRender;
    /** a normal flight: the sharer's scene settings that differ from the scene's (share/shared.ts) */
    shared?: SharedSettings;
    /** a flight by sound: the sound settings the pilot changed from the defaults (linkSound) */
    sound?: SonicLinkSound;
    /** a normal flight (lane m87-share): the scene placement [scale, tx, ty, tz] the course was flown in */
    transform?: readonly number[];
}

/** The `sonic=` value of a free flight by sound in the linked scene (start-model.ts parseSonicParam reads it as a scan request). */
export const SOUND_FREE = 'fly';

/** The `sonic=` values that name no lesson: the free flight (the template's own id and the older `scan` included) and the start screen. */
const NO_LESSON: ReadonlySet<string> = new Set([SOUND_FREE, 'scan', 'scan-free', 'start']);

/** A generated course's link token: `g<n>.` and the rest as the course feature wrote it (lane w1-anchor: a 'g2.' link's
 *  anchor may be negative, `g2.7.mc.12.-3.-540`, so '-' is part of the token; lane w1-dialog: a course with Add here parts
 *  joins them with '_', `g2.7.mc.12.-3.-540_zz.pc.40.2.-500`, at most MAX_ADDS of them) */
const GENERATED = /^g[0-9]\.[0-9a-z._-]{1,240}$/;

/** A course a share record carries (lane m87-share): `s.` and the share's id (apps/api/server.py _SHARE_ID_RE). */
const SHARED = /^s\.([A-Za-z0-9_-]{11})$/;

/** The share id of a `course=s.<id>` value, or null. */
export function sharedCourseId(v: string | null): string | null {
    return v === null ? null : SHARED.exec(v)?.[1] ?? null;
}

/** A `course=` value an address may carry: a generated course's link, a saved course's `<id>[.v<n>]`, a share record's `s.<id>`. */
export function isCourseToken(v: string): boolean {
    return GENERATED.test(v) || COURSE_TOKEN.test(v) || SHARED.test(v);
}

/** The scene transform's places in a link (apps/api/server.py _SHARE_TF_SCALE_PLACES, _SHARE_TF_MOVE_PLACES). */
const TF_SCALE_PLACES = 5;
const TF_MOVE_PLACES = 3;

/** A number as server.py _shared_text prints it: toFixed (the exact double, a tie away from zero), no trailing zeros, no '-0'. */
function fixedText(n: number, places: number): string {
    const s = n.toFixed(places);
    const r = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
    return r === '-0' || r === '' ? '0' : r;
}

/** The session's scene placement as [scale, tx, ty, tz]; undefined when it is the scan as published (scale 1, no offset). */
export function sceneTransformOf(tr: { s: number; t: readonly number[] } | null | undefined): number[] | undefined {
    if (!tr) return undefined;
    const v = [tr.s, tr.t[0] ?? 0, tr.t[1] ?? 0, tr.t[2] ?? 0];
    return v[0] === 1 && v[1] === 0 && v[2] === 0 && v[3] === 0 ? undefined : v;
}

/** The `tf=` value of a scene transform [scale, tx, ty, tz], or null when it is not four finite numbers in range (server.py share_transform). */
export function sceneTransformText(tf: readonly number[] | undefined): string | null {
    if (!tf || tf.length !== 4 || !tf.every((x) => Number.isFinite(x))) return null;
    const s = Number(tf[0]!.toFixed(TF_SCALE_PLACES));
    const t = tf.slice(1).map((x) => Number(x.toFixed(TF_MOVE_PLACES)));
    if (!(s >= 0.25 && s <= 100) || t.some((x) => Math.abs(x) > 10000)) return null;
    return [fixedText(s, TF_SCALE_PLACES), ...t.map((x) => fixedText(x, TF_MOVE_PLACES))].join(',');
}

/** The scene transform a `tf=` value names, or null (absent, malformed, out of range). */
export function parseSceneTransform(v: string | null): [number, number, number, number] | null {
    if (v === null || !/^-?[0-9.]+(,-?[0-9.]+){3}$/.test(v)) return null;
    const n = v.split(',').map(Number);
    if (!n.every((x) => Number.isFinite(x)) || sceneTransformText(n) === null) return null;
    return [n[0]!, n[1]!, n[2]!, n[3]!];
}

/**
 * What the Share of a place says besides "the link is ready": a course built by hand and never saved cannot travel, so the link
 * opens the scene alone and the pilot is told so in one line, with the way on (save it, share again). Null when nothing is lost.
 */
export function shareNoteKey(c: LinkCourse): 'share.unsaved' | null {
    return c !== null && c.kind === 'unsaved' ? 'share.unsaved' : null;
}

/** The `course=` value of a course that travels, or null (none, or never saved). */
export function courseToken(c: LinkCourse): string | null {
    if (c === null || c.kind === 'unsaved') return null;
    if (c.kind === 'generated') return GENERATED.test(c.link) ? c.link : null;
    if (c.kind === 'shared') return SHARED.test(`s.${c.id}`) ? `s.${c.id}` : null;
    const token = c.version > 0 ? `${c.id}.v${c.version}` : c.id;
    return COURSE_TOKEN.test(token) ? token : null;
}

/** The address of a place. A flight by sound has no language in it (the server sends the visitor to his own, deploy/nginx.conf). */
export function flightLink(p: FlightPlace, at: PagePlace): string {
    const course = courseToken(p.course) ?? undefined;
    if (p.mode === 'sound') {
        const scene = SCENE_ID_RE.test(p.sceneId) ? p.sceneId : undefined;
        return `${at.origin}${sonicLinkPath({ lesson: p.lesson ?? SOUND_FREE, scene, size: scene ? p.size : undefined, course: scene ? course : undefined, sound: p.sound ?? {} })}`;
    }
    const deep = appendShared(flyDeepLink(`/${at.locale}/fly/`, p.sceneId, p.render), p.shared ?? {});
    const tf = sceneTransformText(p.transform);
    return `${at.origin}${deep}${tf !== null ? `&tf=${tf}` : ''}${course !== undefined ? `&course=${course}` : ''}`;
}

/** The course an address names: a saved course by servedOfLink, a generated one as an opaque token, else null. */
function linkCourseOf(q: URLSearchParams, search: string): LinkCourse {
    const served = servedOfLink(search);
    if (served) return { kind: 'served', id: served.id, version: served.version ?? 0 };
    const v = q.get('course');
    const shared = sharedCourseId(v);
    if (shared !== null) return { kind: 'shared', id: shared };
    return v !== null && GENERATED.test(v) ? { kind: 'generated', link: v } : null;
}

/** What an address says, as a browser that never opened the site reads it; null without a scene (nothing to fly there). */
export function readFlightLink(search: string): FlightPlace | null {
    const q = new URLSearchParams(search);
    const scene = q.get('scene');
    if (scene === null || !SCENE_ID_RE.test(scene)) return null;
    const sonic = parseSonicLink(q);
    const size = parseSharedSettings(q).size;
    const place: FlightPlace = { sceneId: scene.toLowerCase(), course: linkCourseOf(q, search), mode: sonic ? 'sound' : 'normal' };
    if (size !== undefined) place.size = size;
    const tf = parseSceneTransform(q.get('tf'));
    if (tf !== null) place.transform = tf;
    if (sonic && !NO_LESSON.has(sonic.lesson)) place.lesson = sonic.lesson;
    return place;
}

/**
 * The course hook as the place needs it (course/hook.ts CourseHook): where the course came from, its track, the server id it was
 * saved under from the pause menu (`saved`), the editor's state, and the track itself as a share record would carry it.
 */
export interface FlownCourse {
    readonly source: 'none' | 'generated' | 'server' | 'new';
    readonly track: { readonly id: string; readonly version: number } | null;
    readonly saved?: string | null;
    readonly editor?: { readonly changed: boolean };
    readonly shareTrack?: () => unknown;
}

/**
 * The course of the flight now: a saved course unchanged in the editor travels by id and version; a generated course that was
 * then saved for everyone (pause menu, `saved`) by that id, version 1 (lane m87-share: stable, not the recipe laid again on
 * the recipient's walls); a generated one by the link the course feature wrote in the address (`search`); one built by hand
 * and never saved, or changed since its save, is 'unsaved' and carries its track when the flight gives it.
 */
export function courseOfFlight(c: FlownCourse | null | undefined, search: string): LinkCourse {
    if (!c || c.source === 'none' || !c.track) return null;
    const unsaved = (): LinkCourse => {
        const track = c.shareTrack?.();
        return track !== null && track !== undefined ? { kind: 'unsaved', track } : { kind: 'unsaved' };
    };
    if (c.source === 'new' || c.editor?.changed === true) return unsaved();
    if (c.source === 'server') return { kind: 'served', id: c.track.id, version: c.track.version };
    if (typeof c.saved === 'string' && c.saved.length > 0) return { kind: 'served', id: c.saved, version: 1 };
    const v = new URLSearchParams(search).get('course');
    return v !== null && GENERATED.test(v) ? { kind: 'generated', link: v } : unsaved();
}

/** The `course` part of POST /api/share (apps/api/server.py share_course): a saved course's id, a recipe, a hand-built track, or null. */
export function shareCourseBody(c: LinkCourse | undefined): Record<string, unknown> | null {
    if (!c) return null;
    if (c.kind === 'served') return courseToken(c) !== null ? { id: c.id, version: c.version } : null;
    if (c.kind === 'generated') return courseToken(c) !== null ? { link: c.link } : null;
    if (c.kind === 'unsaved' && c.track !== undefined) return { track: c.track };
    return null;
}

/** The course a share's plain address names once the share record `sid` was made: a hand-built track it carries becomes `s.<sid>`. */
export function courseAfterShare(c: LinkCourse | undefined, sid: string | null): LinkCourse {
    if (!c) return null;
    return c.kind === 'unsaved' && c.track !== undefined && sid !== null && SHARED.test(`s.${sid}`) ? { kind: 'shared', id: sid } : c;
}
