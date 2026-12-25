// Train 1, lane tracks (docs/wip/train1-plan.md): the settings of the course (the generated obstacles, the arrows, the lap
// timer). Owner: lane tracks. The file is registered in defs/index.ts on the train base, so the lane adds its defs here and
// never edits index.ts. Ids start with `course.`.
import type { SettingDef } from '../schema';

/** lane course4 (lead decision S4): 'Lap time on screen'; the same list as apps/fly/src/course/finish.ts LAP_SPLASH_MODES */
export const LAP_SPLASH_OPTIONS = ['large', 'small', 'off'] as const;

/** lane gen4b: the generator's level and spread (packages/tracks request.ts; prefs does not depend on tracks) */
export const COURSE_LEVEL_OPTIONS = ['beginner', 'medium', 'pro'] as const;
export const COURSE_SPREAD_OPTIONS = ['compact', 'wide'] as const;
/** lane n-route: the light path of the route; off, the next leg only, the whole lap */
export const COURSE_LIGHT_PATH_OPTIONS = ['off', 'next', 'lap'] as const;

/** lane m90-gen S3 (the owner's message 90): the pilot's least and greatest distance between gates, whole flown metres, the
 *  same bounds as packages/tracks request.ts gapsValid (1 <= min, min + 1 <= max <= 60); null: the level's own distances */
export interface CourseGapsValue { readonly minM: number; readonly maxM: number }
export function validateCourseGaps(v: unknown): CourseGapsValue | null {
    if (!v || typeof v !== 'object') return null;
    const { minM, maxM } = v as { minM?: unknown; maxM?: unknown };
    if (typeof minM !== 'number' || typeof maxM !== 'number' || !Number.isInteger(minM) || !Number.isInteger(maxM)) return null;
    return minM >= 1 && maxM <= 60 && maxM >= minM + 1 ? { minM, maxM } : null;
}

export const COURSE_DEFS: readonly SettingDef[] = [
    // there is no course group in schema.ts GROUPS: the setting sits with the other things drawn over the view (Display)
    { id: 'course.lapSplash', group: 'display', scope: 'global', type: 'enum', options: LAP_SPLASH_OPTIONS, default: 'large', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // lane gen4b (gen4 design G7, G8): the level and the spread picked last in the 'Generate a course' dialog
    // (apps/fly/src/course/generate-dialog.ts), the same lists as packages/tracks request.ts CourseLevel, CourseSpread.
    // 'planned': stored and validated, chosen in that dialog only (no settings row, so no catalogue change in this lane)
    // lane n-route (t7 plan Part C 2): a pilot who never chose flies Beginner courses (the owner's wish 3, brief Decision 3)
    { id: 'course.level', group: 'display', scope: 'global', type: 'enum', options: COURSE_LEVEL_OPTIONS, default: 'beginner', apply: 'live', shown: ['settings'], status: 'planned', since: 2 },
    // lane m90-gen S3: the distance between gates the pilot set in the Generate dialog (its Reset sets null again: the level's)
    { id: 'course.gaps', group: 'display', scope: 'global', type: 'json', kind: 'gaps', validate: validateCourseGaps, default: null, apply: 'live', shown: ['settings'], status: 'planned', since: 2 },
    { id: 'course.spread', group: 'display', scope: 'global', type: 'enum', options: COURSE_SPREAD_OPTIONS, default: 'compact', apply: 'live', shown: ['settings'], status: 'planned', since: 2 },
    // lane n-route (t7 plan Part C 2, brief Decision 4): the light path along the route (lane n-path draws it) and the
    // chevrons, which draw when `course.arrows` is on or the light path is off
    { id: 'course.lightPath', group: 'display', scope: 'global', type: 'enum', options: COURSE_LIGHT_PATH_OPTIONS, default: 'lap', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    { id: 'course.arrows', group: 'display', scope: 'global', type: 'bool', default: false, apply: 'live', shown: ['settings'], status: 'shipped', since: 2 }
];
