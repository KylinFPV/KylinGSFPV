// The recipient's half of a share's scene placement (lane m87-share, the owner's message 87): `tf=<s>,<x>,<y>,<z>`, the scale
// and the offset the course was flown in (flight-link.ts sceneTransformText writes it, apps/api/server.py share_transform keeps
// it in the record). It goes into the store's VISIT layer for that one scene, as `sz=` does (app/shared-visit.ts), with the
// offset kept: a course laid "where the drone was" sits where the sender saw it. Reset or Keep on the shared-settings chip ends
// it with the rest; nothing is stored. Read by boot.ts before the flight starts; kept apart from shared-course.ts so the boot
// chunk does not take the course contract in.
import type { SharedSettings } from '@gsfpv/scenes';
import type { PrefsStore } from '@gsfpv/prefs';
import { parseSceneTransform } from './flight-link';

/** The link parameter of the scene placement (packages/scenes SHARED_OWN_PARAMS strips it on a scene switch). */
export const TF_PARAM = 'tf';

/**
 * Puts a link's `tf=` into the visit layer of `scene` (over the `sz=` size, which knows no offset) and returns `applied` with the
 * size the chip names; `applied` unchanged when the link has no valid `tf=` or the store refused it.
 */
export function applySharedTransform(prefs: Pick<PrefsStore, 'setVisit'>, scene: string, tf: string | null, applied: SharedSettings): SharedSettings {
    const v = parseSceneTransform(tf);
    if (v === null) return applied;
    // v 0: the placement holds for any version of the scan (session/index.ts keeps the offset for v 0 or its own version)
    if (!prefs.setVisit(scene, 'scene.transform', { s: v[0], t: [v[1], v[2], v[3]], v: 0 }).ok) return applied;
    return { ...applied, size: v[0] };
}
