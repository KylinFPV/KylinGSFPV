// Every feature of the flight page, one line each, append-only (docs/architecture-v03.md 1.1).
// They install in this order, which is also the order of their parts on the page (paint and focus
// order: the credit line, the walls box, the gravity note, the OSD, the voxel legend, the top
// buttons, the cinema bar) and of their event listeners. The pause menu sorts its items by each
// item's `order`, not by this list.
import type { Feature } from './context';
import { scene } from './builtin/scene';
import { walls } from './builtin/walls';
import { detail } from './builtin/detail';
import { still } from './builtin/still';
import { gravityNote } from './builtin/gravity';
import { hud } from './builtin/hud';
import { voxels } from './builtin/voxels';
import { topActions } from './builtin/top';
import { cinema } from './builtin/cinema';
import { crash } from './builtin/crash';
import { pause } from './builtin/pause';
import { respawn } from './builtin/respawn';
import { drone } from './builtin/drone';
import { controlsItem } from './builtin/controls';
import { settings } from './builtin/settings';
import { replays } from './builtin/replays';
import { measure } from './builtin/measure';
import { betaflightImport } from './builtin/import';
import { summary } from './builtin/summary';
import { modes } from './builtin/modes';
import { rotation } from './builtin/rotation';
import { scale } from './builtin/scale';
import { floaters } from './builtin/floaters';
import { videoExport } from './builtin/video-export';
import { feedback } from './builtin/feedback';
import { share } from './builtin/share';
import { drawing } from './builtin/drawing';
import { wind } from './builtin/wind';
import { ceiling } from './builtin/ceiling';
import { sceneDefault } from './builtin/scene-default';
import { switches } from './builtin/switches';
import { crosshair } from './builtin/crosshair';
import { headLook } from './builtin/head-look';
import { sound } from './builtin/sound';
import { play } from './builtin/play';
import { throttleStyle } from './builtin/throttle-style';
import { howToFly } from './builtin/how-to-fly';
import { nextHint } from './builtin/next-hint';
import { sharedSettings } from './builtin/shared-settings';
// v0.12 Fly by Sound: three features, each in a file its lane owns (docs/wip/v12-plan.md section 3 step 5)
import { sonicFlight } from './builtin/sonic-flight';
import { sonicSession } from './builtin/sonic-session';
import { gpuHint } from './builtin/gpu-hint';
// train 1 (docs/wip/train1-plan.md): one feature file per lane, registered here on the train base so no lane edits this file
import { course } from './builtin/course-lazy';
import { rooms } from './builtin/rooms';
import { skybox } from './builtin/skybox';
import { framing } from './builtin/framing';

export const FEATURES: readonly Feature[] = [
    scene,
    walls,
    detail,
    still,
    gravityNote,
    hud,
    voxels,
    topActions,
    cinema,
    crash,
    pause,
    respawn,
    drone,
    controlsItem,
    settings,
    replays,
    measure,
    betaflightImport,
    summary,
    modes,
    rotation,
    scale,
    floaters,
    videoExport,
    feedback,
    share,
    drawing,
    wind,
    ceiling,
    sceneDefault,
    switches,
    crosshair,
    headLook,
    sound,
    play,
    throttleStyle,
    howToFly,
    nextHint,
    sharedSettings,
    sonicFlight,
    sonicSession,
    gpuHint,
    course,
    rooms,
    skybox,
    framing
];
