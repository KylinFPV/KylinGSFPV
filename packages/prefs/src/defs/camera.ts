// Camera (A.8). Owner: W2-1. Render-only from v0.3 (D-h): changing them never rebuilds the model.
import type { SettingDef } from '../schema';

/**
 * The FPV link presets (lane w6-latency): each sets the video and the control delay from the latency
 * table in apps/fly/src/session/latency.ts (LINK_PRESETS, every number with its source). 'custom' uses
 * camera.linkVideoMs and camera.linkControlMs; 'off' adds nothing.
 */
export const FPV_LINKS = ['off', 'analog', 'hdzero', 'walksnail', 'djiO3', 'djiO4', 'custom'] as const;

export const CAMERA_DEFS: readonly SettingDef[] = [
    { id: 'camera.fovDeg', group: 'camera', scope: 'drone', type: 'number', min: 30, max: 360, step: 1, unit: 'deg', default: { preset: 'camera_fov_deg', fallback: 115 }, apply: 'live', shown: ['settings'], status: 'shipped', since: 1, items: [20] },
    { id: 'camera.uptiltDeg', group: 'camera', scope: 'drone', type: 'number', min: 0, max: 50, step: 1, unit: 'deg', default: { preset: 'camera_uptilt_deg', fallback: 20 }, apply: 'live', shown: ['settings'], status: 'shipped', since: 1, items: [20] },
    // lane w6-latency: the FPV link's delays. Off by default: nobody's flight or view changes until a pilot picks one.
    { id: 'camera.fpvLink', group: 'camera', scope: 'global', type: 'enum', options: FPV_LINKS, default: 'off', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // the two numbers show what the link adds; a pilot who changes one gets 'custom' (app/prefs.ts syncLinkLatency)
    { id: 'camera.linkVideoMs', group: 'camera', scope: 'global', type: 'number', min: 0, max: 250, step: 1, unit: 'ms', default: 0, apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    { id: 'camera.linkControlMs', group: 'camera', scope: 'global', type: 'number', min: 0, max: 250, step: 1, unit: 'ms', default: 0, apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // the owner's message 86 (2026-12-06): the goggles' head tracking turns the view (Shramko Goggles Link sends the head
    // pose, app/builtin/head-look.ts). On by default; without the goggles nothing sends it and nothing changes.
    { id: 'camera.headLook', group: 'camera', scope: 'global', type: 'bool', default: true, apply: 'live', shown: ['settings'], status: 'shipped', since: 2 }
];
