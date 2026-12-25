// One flight: load the scan behind the loading screen, build the FlightContext, install FEATURES,
// then start the input (a test mode, or the pilot's own). docs/architecture-v03.md 1.1.
import type { ParamOverrides } from '@gsfpv/sim-core';
import type { PrefsStore } from '@gsfpv/prefs';
import { recordOpen } from '@gsfpv/scenes';
import type { CatalogCollection, SceneLink } from '@gsfpv/scenes';
import { parseImpl } from '@gsfpv/render-pc';
import type { SplatRenderer } from '@gsfpv/render-pc';
import { GSPLAT_RENDERER_RASTER_GPU_SORT } from 'playcanvas';
import { FlightSession, FlyNow } from '../session';
import type { BuiltinWorld } from '../session';
import { Controls } from '../controls';
import { CrashView } from '../crashview';
import { VoxelController } from '../voxels';
import { wallsWanted } from '../flightwalls';
import { sonicEntry } from '../sonic/entry-state';
import { storedTransform } from './builtin/scale';
import { storedDropFloaters } from './builtin/floaters';
import { storedCeiling } from '../session/ceiling-source';
import { windFor } from '../session/wind-source';
import { Hud } from '../ui/hud';
import { LoadingScreen } from '../ui/loading';
import type { ShowcaseScene } from '../ui/scenes';
import type { PreparedLocalScene } from '../local-scene';
import { t, locale } from '../i18n';
import { failureCode } from '../session/open-error';
import { Bus } from './context';
import type { AppEvents, FlightContext, PauseReason, SceneRef, SceneSwitcher, WallsHost } from './context';
import { SceneHost } from './scene-host';
import { PauseStack } from './pause-stack';
import { KeyRouter } from './keys';
import { PauseMenu } from './menu';
import { prefsLevels } from './menu-levels';
import { InputHost, expectResume, ownInput, resumeInput, release } from './input';
import { Quality } from './quality';
import { drawingFor } from './drawing';
import { wallsHost } from './walls';
import { FEATURES } from './features';
import { preloadCourse } from './builtin/course-lazy';
import { startTestMode, latencyHarness, voxelSwitches, logicOnly, logicOnlyTag } from './test-modes';
import { hook, keepEvent } from './test-hook';
import { saveLog, verifyLastLog, trajectoryText } from './logs';
import { lodReport } from './lod';
import { beacon, hasHid, isTouch, q } from './env';

/** The "radios over USB need Chrome or Edge" note stays this long into a flight. */
const HID_NOTE_FLIGHT_MS = 8000;

class Flight implements FlightContext {
    readonly ui: HTMLElement;
    readonly canvas: HTMLCanvasElement;
    readonly renderer: SplatRenderer;
    readonly prefs: PrefsStore;
    session: FlightSession;
    scene: SceneRef;
    readonly events = new Bus<AppEvents>();
    readonly keys: KeyRouter;
    readonly controls: Controls;
    readonly crash: CrashView;
    readonly hud = new Hud();
    readonly menu: PauseMenu;
    readonly input: InputHost;
    readonly quality: Quality;
    readonly walls: WallsHost;
    readonly voxels: VoxelController;
    readonly hook = hook;
    private introWaiting = false;
    /** set by fly() right after the context is built (the host needs the context) */
    scenes!: SceneSwitcher;
    /** every screen's pause; the session has one holder for all of them ('menu'), the reasons live here */
    private readonly stack = new PauseStack<PauseReason>((on, reasons) => {
        this.session.pause(on, 'menu');
        this.events.emit('pause', { on, reasons });
    });

    constructor(ui: HTMLElement, canvas: HTMLCanvasElement, session: FlightSession, scene: SceneRef, prefs: PrefsStore) {
        this.ui = ui;
        this.canvas = canvas;
        this.prefs = prefs;
        this.session = session;
        this.scene = scene;
        this.renderer = session.renderer;
        this.voxels = new VoxelController(session);
        this.walls = wallsHost({ session: () => this.session, scene: () => this.scene, events: this.events, clearCrash: () => this.clearCrash(), prefs });
        this.controls = new Controls(session);
        this.crash = new CrashView(session);
        this.quality = new Quality(session.renderer);
        // the Controls screen has its own keys (it stops Esc, P, R and Space itself)
        // Shift is the game scheme's descent: a shortcut with it is read as its chord, else as the key alone (app/keys.ts shiftIsFlying)
        // the sound mode's keys (T U I Z G) are on the page only when it was entered through ?sonic= (v12-optin)
        this.keys = new KeyRouter({ state: () => (this.crash.active ? 'crash' : 'flight'), shiftIsFlying: () => this.input.keyboard.shiftFlies(), sonic: () => sonicEntry() !== null });
        this.keys.block(() => !!document.querySelector('.screen.radio'));
        this.menu = new PauseMenu(ui, this.keys, this, prefsLevels(prefs));
        this.input = new InputHost(this);
    }

    pause(reason: PauseReason): void {
        this.stack.hold(reason);
    }

    /**
     * A new scene (E.4, app/scene-host.ts): the old session is disposed already. The input, the
     * crash view and the voxel grid follow the new session; it stays paused while any reason holds
     * the flight; then every feature hears 'session'.
     */
    swapSession(next: FlightSession, scene: SceneRef): void {
        const old = this.session;
        old.onEvent = null;
        old.onFrame = null;
        this.session = next;
        this.scene = scene;
        this.controls.setSession(next);
        this.crash.setSession(next);
        this.voxels.setSession(next);
        next.pause(this.stack.paused, 'menu');
        next.onEvent = (e) => this.events.emit('sim', e);
        next.onFrame = () => this.frame();
        this.hook.session = next;
        this.events.emit('session', next);
    }

    resume(reason: PauseReason): void {
        this.stack.release(reason);
    }

    clearCrash(): void {
        this.events.emit('crashCleared', null);
        this.crash.clear();
        this.session.cameraOverride = false;
        this.session.stopReplay();
    }

    /** A first-run Controls wizard may cover the viewport for arbitrarily long. Begin the
     * non-blocking visual intro only once the normal viewer/controls are actually available. */
    scheduleSceneIntro(): void {
        this.introWaiting = this.renderer.sceneIntroProgress !== null;
        this.maybePlaySceneIntro();
    }

    private maybePlaySceneIntro(): void {
        if (!this.introWaiting) return;
        if (this.renderer.sceneIntroProgress === null) { this.introWaiting = false; return; }
        if (this.stack.paused || document.querySelector('.screen.radio, [data-testid="loading"]')) return;
        this.introWaiting = false;
        this.renderer.playSceneIntro();
    }

    /** Every frame, in this order: quality, the input's tick, the voxel grid, the crash view, the OSD; then the features' frame work. */
    frame(): void {
        this.maybePlaySceneIntro();
        const now = performance.now();
        const s = this.session;
        this.quality.frame(now);
        this.controls.tick(now);
        this.voxels.frame(now);
        if (!this.crash.active) this.crash.trackCamera();
        this.crash.frame(now);
        this.hud.update(s, this.controls.block, s.frameStats(), this.controls.view(), this.stack.reasons.includes('panel'));
        this.events.emit('frame', { now });
    }
}

/** What else fly() can be given. */
export interface FlyOptions {
    /**
     * A built-in world instead of a scan (v0.12 Fly by Sound lessons, session BuiltinWorld): `link.id` is
     * its scene's id (lesson-<id>). It never reaches the scene library or the scene_loaded beacon.
     */
    world?: BuiltinWorld;
    /** a local folder or .sog/.ply file picked in the browser (app/local-scene.ts) */
    local?: PreparedLocalScene;
}

/**
 * Load the scene of `link` and fly it; a scan that fails to load goes back to the picker through
 * `onFail`. `link.render`: how the link asked the scene to be drawn (SuperSplat's ?budget= and
 * ?stochastic, app/drawing.ts); the catalogue's render is the default under it.
 */
export async function fly(ui: HTMLElement, canvas: HTMLCanvasElement, link: SceneLink, showcase: ShowcaseScene[], prefs: PrefsStore, onFail: (code: string, msg: string) => void, collections: CatalogCollection[] = [], opts: FlyOptions = {}): Promise<void> {
    const local = opts.local;
    const sceneId = local?.scene.id ?? link.id;
    const world = opts.world;
    const meta = local ? undefined : showcase.find((s) => s.id === sceneId);
    const sceneRef: SceneRef = local ? { id: sceneId, local: { name: local.name } } : link.render ? { id: sceneId, meta, render: link.render } : { id: sceneId, meta };
    // the Controls screen follows the loading screen unless a test mode or touch sticks take over
    const sim = q.get('simradio');
    // no test mode, no forced input: the input from last time is looked for while the scan loads
    const own = ownInput();
    // Fly by Sound (v0.12): no radio found, the keyboard flies at once: the Controls screen is a sight-first wizard, and a
    // radio is set up once by a helper (the pilot's Controls in the pause menu), after which it is the one found here
    // (a scan lesson flies a scan but is the same mode: it asks for the keyboard the same way). The keyboard is a stand-in
    // handed to InputHost.start apart from what was found, so it is not remembered over the radio of last time (review D1)
    const inSonic = !!world || !!sonicEntry();
    const resumed = own ? resumeInput().catch(() => null) : Promise.resolve(null);
    const controlsNext = own ? !expectResume() && !inSonic : sim === 'raw' && q.get('lat') !== '1' && q.get('input') !== 'touch' && !(isTouch && !hasHid);
    // the card's Fly now shows the first view at once (session/reveal.ts)
    const flyNow = new FlyNow();
    // a built-in world is in memory: nothing loads, so there is no loading card to read, wait for or fade out
    const loading = world ? null : new LoadingScreen(ui, {
        sceneId,
        title: local ? local.name : meta?.title,
        next: controlsNext ? t('loading.next') : null,
        onRetry: () => location.reload(),
        onBack: () => { location.search = ''; },
        // n-scan review: a heavy scan downloads for minutes without a stall, so the card's Cancel (key Esc) is the way on
        onCancel: () => { location.search = ''; },
        onFlyNow: () => flyNow.press()
    });
    const tLoad = performance.now();
    hook.loading = { stage: 'connect', loaded: 0, total: 0, fraction: 0, exact: false, elapsedMs: 0 };
    const g = q.get('g');
    const gm = q.get('gm') as ParamOverrides['gravityMode'] | null;
    let session: FlightSession;
    // walls on or off: ?walls= (tests, this load only), the pilot's own choice (every scan), the scan's default
    const wallsOn = wallsWanted(prefs, sceneId);
    // ?render=off: logic only, the scan is never downloaded or drawn (test-modes.ts)
    const drawScan = !logicOnly();
    // lane fix-early-keys: the course feature and the scene's course list come while the scan loads, not after it
    if (!world && !local) preloadCourse(sceneId);
    try {
        session = await FlightSession.start(canvas, {
            sceneId,
            ...(world ? { world } : {}),
            ...(local ? { local } : {}),
            wallsOn,
            transform: storedTransform(prefs, sceneId),
            dropFloaters: storedDropFloaters(prefs, sceneId),
            ceilingM: storedCeiling(prefs, sceneId),
            // the live wind's request runs while the scan loads (the session awaits it with the walls)
            wind: windFor(prefs, sceneId, meta),
            drawScan,
            preset: q.get('drone') ?? undefined,
            overrides: { gravity: g ? Number(g) : undefined, gravityMode: gm ?? undefined },
            latencyMarker: q.get('lat') === '1',
            // test switches of the stochastic drawing (the bench's control arm and upstream's variant keys)
            ...(parseImpl(q.get('impl')) ? { stochasticImpl: parseImpl(q.get('impl')) } : {}),
            accumVariant: q.get('accum') ?? '',
            // ?viewlod=0: the engine's own choice of detail for this load (lane lod-view)
            viewLod: q.get('viewlod') !== '0',
            // ?lodmul=1.5, ?viewlodfar=8: the measurement's switches of that rule (laptop3 P3)
            ...(q.get('lodmul') ? { viewLodMultiplier: Number(q.get('lodmul')) } : {}),
            ...(q.get('viewlodfar') ? { viewLodFarLevels: Number(q.get('viewlodfar')) } : {}),
            // ?viewlodrim=2: the far rim inside the frame so many levels coarser (laptop4 Q2)
            ...(q.get('viewlodrim') ? { viewLodRimLevels: Number(q.get('viewlodrim')) } : {}),
            lagFrames: Number(q.get('lagFrames') ?? 0),
            renderScale: q.get('scale') ? Number(q.get('scale')) : 1,
            // asked once the renderer's device exists (a WebGL fallback gets the default budget)
            drawing: (webgpu, gpu) => drawingFor(prefs, sceneRef, webgpu, gpu),
            flyNow,
            onProgress: (p) => {
                loading?.update(p);
                hook.loading = { stage: p.stage, loaded: p.loaded, total: p.total, fraction: p.fraction, exact: p.exact, elapsedMs: Math.round(performance.now() - tLoad), view: p.view, reveal: p.reveal, canFlyNow: p.canFlyNow, revealInMs: p.revealInMs };
            }
        });
    } catch (e) {
        loading?.remove();
        const code = failureCode(e);
        hook.error = String((e as Error)?.message ?? e);
        onFail(code, hook.error);
        void resumed.then(release);
        hook.status = 'error';
        hook.errorCode = code;
        return;
    }
    hook.session = session;
    await session.visible;
    // loading leaves Chrome's compositor 2 frames behind: the guard measures and skips out of it
    // while "ready" is still on screen, then keeps watching (?guard=0: measure only, never skip)
    session.renderer.startLatencyGuard(q.get('guard') !== '0');
    // ?inflight=N: frames the GPU may still be on when the next is drawn (0 = no limit, the negative control)
    if (q.get('inflight') !== null) session.renderer.maxFramesInFlight = Number(q.get('inflight'));
    // "The scan is ready" for a moment, then the scan fades in: no jump straight into another screen
    if (loading) {
        session.renderer.prepareSceneIntro();
        await loading.finish();
    }
    document.body.classList.add('flying');
    // the USB note is about choosing a browser; over the flight it covers the OSD's top line and
    // shows through the Controls screen (a phone has no room to move either), so it goes by itself
    const hidNote = ui.querySelector('.banner[data-kind="no-hid"]');
    if (hidNote) setTimeout(() => hidNote.remove(), HID_NOTE_FLIGHT_MS);
    // a built-in world or a local scene is not in the pilot's scene history, nor a scene_loaded
    if (!world && !local) {
        recordOpen(sceneId, !!session.collision, meta?.title, session.scene.version);
        beacon('scene_loaded', { has_collision: !!session.collision, load_ms_bucket: Math.round((session.timings.visibleMs ?? 0) / 1000) }, { scene_id: sceneId });
    }

    const ctx = new Flight(ui, canvas, session, sceneRef, prefs);
    // Fly by Sound: a lesson with other walls replaces the flown session, which only this shell can hand to the page
    const sonic = sonicEntry();
    if (sonic) sonic.swapSession = (next, scene) => ctx.swapSession(next, scene);
    // E.4: the next scenes load in this page, on this renderer, with the same input
    const host = new SceneHost({ ctx, canvas, showcase, collections, base: { drawScan, latencyMarker: q.get('lat') === '1', lagFrames: Number(q.get('lagFrames') ?? 0), renderScale: q.get('scale') ? Number(q.get('scale')) : 1 } });
    ctx.scenes = host;
    hook.scenes = host;
    hook.controls = ctx.controls;
    hook.crash = ctx.crash;
    hook.governor = ctx.quality.governor;
    hook.lod = () => lodReport(ctx);
    hook.setFrameDelay = (ms: number) => ctx.quality.setFrameDelay(ms);
    hook.saveLog = (label: string) => saveLog(ctx.session, label);
    hook.verifyLastLog = (tamper) => verifyLastLog(ctx.session, tamper);
    hook.trajectoryText = (kind) => trajectoryText(ctx.session, kind);
    ctx.events.on('sim', keepEvent);
    session.onEvent = (e) => ctx.events.emit('sim', e);
    session.onFrame = () => ctx.frame();
    for (const f of FEATURES) f.install(ctx);
    ctx.keys.attach();

    if (!startTestMode(ctx)) await ctx.input.start(resumed, inSonic ? { kind: 'keyboard', profile: null } : null);
    ctx.scheduleSceneIntro();
    latencyHarness(ctx);
    voxelSwitches(ctx);

    hook.info = {
        webgpu: session.renderer.isWebGPU,
        currentRenderer: session.renderer.currentRenderer,
        gpuSort: session.renderer.currentRenderer === GSPLAT_RENDERER_RASTER_GPU_SORT,
        hasCollision: !!session.collision,
        collisionSha256: session.collisionSha256,
        walls: session.walls,
        timings: session.timings,
        spawn: session.spawn,
        preset: session.presetId,
        locale,
        // 'off': the logic-only test mode; nothing about the picture of this page counts
        render: drawScan ? 'on' : 'off'
    };
    if (!drawScan) logicOnlyTag(ui);
    if (q.get('clean') === '1') document.body.classList.add('clean'); // recording: flight view + OSD only
    hook.status = 'ready';
}
