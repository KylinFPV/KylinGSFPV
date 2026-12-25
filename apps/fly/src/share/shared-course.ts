// The recipient's half of a share that carries a course built by hand (lane m87-share, the owner's message 87: "the course
// must open at that person so he can fly it at once"). The link names it `course=s.<share id>` (flight-link.ts
// sharedCourseId); the record keeps the track (apps/api/server.py share_course, served by share_track as /s/<id>.json). The
// page reads it here, holds it to the server's contract (validateServerTrack) and to the scene, and the course feature proves
// it on the walls and shows it (app/builtin/course.ts loadShared). A saved course or a generated recipe needs none of this:
// their tokens are the course feature's own (course/link.ts).
import { validateServerTrack } from '@gsfpv/tracks';
import type { TrackFile } from '@gsfpv/tracks';

/** A shared course as the page got it: the track, or what went wrong (for the problem line and the diagnostics). */
export type SharedCourse = { ok: true; track: TrackFile } | { ok: false; problem: string };

/** The address of a share record's course (apps/api/server.py share_track, nginx /s/ location). */
export function sharedCourseUrl(origin: string, sid: string): string {
    return `${origin}/s/${encodeURIComponent(sid)}.json`;
}

/** Fetches the course a share record carries and holds it to the contract and to `scene` (the server's check is not trusted alone). */
export async function loadSharedCourse(url: string, scene: string, fetchFn: typeof fetch = fetch): Promise<SharedCourse> {
    try {
        const r = await fetchFn(url);
        if (!r.ok) return { ok: false, problem: `http ${r.status}` };
        const v = validateServerTrack(await r.json());
        if (!v.ok) return { ok: false, problem: `invalid: ${v.issues.slice(0, 2).join('; ')}`.slice(0, 200) };
        if (v.track.scene.id !== scene) return { ok: false, problem: 'another scene' };
        return { ok: true, track: v.track };
    } catch (e) {
        return { ok: false, problem: e instanceof Error ? e.message.slice(0, 200) : 'network' };
    }
}
