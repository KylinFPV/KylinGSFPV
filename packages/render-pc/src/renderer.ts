// Splat renderer on the PlayCanvas engine directly (no viewer wrapper): our camera is never
// overwritten, our render scale really changes the backbuffer, and nothing private is used, with ONE exception since
// v0.11: the accumulating stochastic drawing (accum.ts, the vendored SuperSplat renderer) reads the engine's internal
// gsplat classes (gsplatDirector, the manager's world, indirect draw slots). It runs only after accum.ts accumMissing found
// every member it drives, and only where stochastic is asked for; everything else here uses the public engine API.
// Decision record: docs/decisions.md (D18, probe A1; v0.11: D84 and on).
// A second exception since lane lod-view (docs/wip/lod-view.md): view-lod.ts puts the frame's priority into the engine's
// choice of detail for a streamed scan (the octree instance's distances, the world's request for a new choice), and this
// file sets the streamed files' loader to more than two downloads at a time. Both are checked for by name and left alone
// where the engine does not have them.

import {
    AppBase, AppOptions, Asset, Entity, Color, StandardMaterial, Vec3, Quat,
    CameraComponentSystem, GSplatComponentSystem, RenderComponentSystem, LightComponentSystem,
    GSplatHandler, TextureHandler, BinaryHandler, ContainerHandler,
    createGraphicsDevice,
    GSPLAT_RENDERER_RASTER_GPU_SORT, GSPLAT_RENDERER_RASTER_CPU_SORT, GSPLAT_BUDGET_TARGET,
    FILLMODE_NONE, RESOLUTION_FIXED,
    TONEMAP_LINEAR, TONEMAP_NEUTRAL, TONEMAP_ACES, TONEMAP_ACES2, TONEMAP_FILMIC, TONEMAP_HEJL, TONEMAP_NONE
} from 'playcanvas';
import type { GraphicsDevice, GSplatComponent, Texture } from 'playcanvas';
import { SceneIntro, sceneIntroCameraAngles } from './scene-intro';
import { SkyIntro, installSkyIntroChunks } from './sky-intro';
import { LatencyGuard, inputToScreenMs } from './governor';
import { applyDrawing, DEFAULT_BUDGET_M } from './drawing';
import { AccumDrawing, accumMissing, worldLayer } from './accum';
import type { AccumStats } from './accum';
import { DEFAULT_STOCHASTIC_IMPL, applyStochastic, holdOnUnload } from './accum-policy';
import { SplatLoadCancelled, SplatLoadGuard } from './splat-load-guard';
import type { DrawPlan, StochasticImpl } from './accum-policy';
import type { GpuInfo } from './device-class';
import { BrokenFileError, ENGINE_SOG_VERSIONS, holdsNoSplats, lodChunkVersionProblem, lodMetaProblem, lodMode, NoSplatsError, sogVersionProblem, UnsupportedFormatError } from './lod';
import type { LodState } from './lod';
import { ENGINE_RULE, ViewLod, lodRule, viewLodParamsOf } from './view-lod';
import { StreamKeeper } from './stream-keeper';
import type { StreamLoaderView, StreamStats } from './stream-keeper';
import { FOV_MAX_DEG, clampFov, fisheyeForFov, fisheyeLens } from './fov';
import { SceneObjects, installFisheyeObjectChunks } from './scene-objects';
import { cubemapFromEquirect } from './skybox';
import type { ViewLodStats } from './view-lod';

/**
 * How many levels coarser than the wanted one a node may show while the wanted file is on its way (the engine's
 * lodUnderfillLimit, 0 by default: the node keeps what it shows until its final file arrives, and after the first reveal
 * that file queues behind every coarser level of the whole scan). Measured on the Wroclaw scan (docs/wip/gpu-select.md):
 * with 2, what is near reaches a usable level in 2 to 3 s instead of staying at the coarsest for more than 5, for about
 * 9 % more bytes.
 */
const LOD_UNDERFILL = 2;
/** The entity euler every scan gets unless it brings its own (render-pc): SuperSplat scenes are stored upside down. */
const DEFAULT_SPLAT_EULER: readonly [number, number, number] = [0, 0, 180];

/** What the HUD shows about the delay (see LatencyGuard, inputToScreenMs). */

/** The view's far end at scene size x1, in metres: every scan flown so far fits in it. */
export const FAR_CLIP_M = 2000;
/** The far end at scene size s: x1's or more, never less (a smaller scene is still drawn whole). */
export function farClipFor(s: number): number {
    return FAR_CLIP_M * Math.max(1, s);
}

export interface LatencyStats {
    /** learned display period, ms (Infinity before the first frames) */
    periodMs: number;
    /** last measured rAF -> presentation, ms (NaN: not measured yet, or not measurable here) */
    rafToPresentMs: number;
    /** median submit -> GPU done of the last frames, ms (NaN on WebGL2) */
    submitToDoneMs: number;
    /** estimated stick -> screen, ms */
    inputToScreenMs: number;
    /** frames skipped by the latency guard so far */
    skips: number;
}

/** a drawn frame the GPU has not finished after this long is not waited for (ms) */
const HOLD_MAX_MS = 1000;

interface WgpuQueue {
    onSubmittedWorkDone(): Promise<void>;
}

export interface RendererOptions {
    /** 1 = CSS pixels * devicePixelRatio */
    renderScale?: number;
    hFovDeg?: number;
    /** draw the 16x16 CSS-px latency marker in the top-left corner (?lat=1) */
    latencyMarker?: boolean;
    /**
     * the splat budget from the first frame, millions (default 4). A scene's drawing (its link's budget,
     * stochastic) is not an option here: it depends on the device this creates, so the caller writes it
     * afterwards with drawing.ts drawOnDevice (setSplatBudgetMillions, setStochastic)
     */
    splatBudgetMillions?: number;
    /** which code draws "stochastic": the accumulating SuperSplat renderer (default) or the engine's own dither (the bench's control) */
    stochasticImpl?: StochasticImpl;
    /** upstream's `key:value,key:value` switches for the accumulating renderer (a test hook; empty = upstream's defaults) */
    accumVariant?: string;
    /** false: the engine's own choice of detail for a streamed scan, without the frame's priority (view-lod.ts); default on */
    viewLod?: boolean;
    /** test switches of the frame's priority (?lodmul=, ?viewlodfar=): the scan's multiplier while it works and how many levels coarser the far field is; absent: the defaults */
    viewLodMultiplier?: number;
    viewLodFarLevels?: number;
    /** test switch ?viewlodrim=: the far rim inside the frame so many levels coarser; absent: the default */
    viewLodRimLevels?: number;
}

export const TONEMAPS: Record<string, number> = {
    linear: TONEMAP_LINEAR, neutral: TONEMAP_NEUTRAL, aces: TONEMAP_ACES, aces2: TONEMAP_ACES2,
    filmic: TONEMAP_FILMIC, hejl: TONEMAP_HEJL, none: TONEMAP_NONE
};

/** What the first view of a scan has downloaded so far (see SplatRenderer.splatBytes). */
export interface SplatBytes {
    /** the scan's file list is known (lod-meta.json or meta.json has been read) */
    listed: boolean;
    /** bytes received for the images of the files the first view needs */
    received: number;
    /** exact sizes of the images that have started, estimates for files that have not */
    total: number;
    /** no estimate left in `total` */
    exact: boolean;
    /** every file the first view needs has all its bytes */
    complete: boolean;
    /** images the engine gave up on */
    failed: number;
    /** performance.now() of the last byte, 0 before the first */
    lastByteAt: number;
    /** files the first view needs: the coarse level's files and the environment of a streamed scan, 1 for a single file */
    files: number;
    /** of those, the files whose every byte is in */
    filesIn: number;
    /** splats of the first view as lod-meta.json / meta.json count them (the environment's are not counted) */
    splats: number;
}

/**
 * The first view of the scan as the engine has it now (SplatRenderer.firstView): its files and bytes
 * (splatBytes) and what the last frame drew. The loader reveals the view from this (apps/fly
 * session/loader.ts) and the loading card shows it while the view is prepared.
 */
export interface FirstView extends SplatBytes {
    /** splats the engine drew in the last frame it rendered */
    drawn: number;
    /** the last gsplat 'frame:ready': every level of detail for the view in place and sorted */
    ready: boolean;
    /** files of the scan the engine is still loading (the last 'frame:ready'; always 0 for a single file) */
    loading: number;
}

// Sizes of files whose images have not all reported yet, from the splat counts in lod-meta.json /
// meta.json. SOG measured 16.6 bytes per splat with spherical harmonics (shN images) and 12.2
// without on the showcase scans. Until a file's image list is known, take the larger, so the bar
// jumps forward when the real sizes arrive instead of stalling. lod-meta has no splat count for the
// environment file: the two measured were 0.30 MB (with SH) and 0.015 MB (without).
const BYTES_PER_SPLAT_SH = 16.6;
const BYTES_PER_SPLAT = 12.2;
const ENV_BYTES_SH = 300_000;
const ENV_BYTES = 30_000;

const estimateBytes = (count: number | null, sh: boolean | null): number =>
    count === null ? (sh === false ? ENV_BYTES : ENV_BYTES_SH) : count * (sh === false ? BYTES_PER_SPLAT : BYTES_PER_SPLAT_SH);

interface ImageBytes {
    dir: string;
    loaded: number;
    total: number;
    failed: boolean;
}

interface ByteCount {
    /** folder of the scan's content; only images under it are counted */
    base: string;
    listed: boolean;
    /** folder of each file the first view needs -> its splat count (null: not in lod-meta) */
    expected: Map<string, number | null>;
    images: Map<string, ImageBytes>;
    lastByteAt: number;
    /** after the first reveal the detail streams in; that is not part of the load */
    frozen: boolean;
}

/** The parts of the engine's GSplatOctree read here (public fields, not in the typings). */
interface OctreeView {
    lodLevels?: number;
    files?: { url: string }[];
    nodes?: { lods?: { fileIndex: number; count: number }[] }[];
    environmentUrl?: string | null;
    /** the loader of the streamed files (internal): how many it downloads at a time (2 in engine 2.23.2) */
    assetLoader?: ({ maxConcurrentLoads?: number } & StreamLoaderView) | null;
}

const dirOf = (u: string): string => {
    const abs = new URL(u, location.href).href;
    return abs.slice(0, abs.lastIndexOf('/') + 1);
};

/** Extra inputs for a scan that is already in memory (local files; app/local-scene.ts). */
export interface LoadSplatOptions {
    /** the real file name when url is only a placeholder carrying the right extension */
    filename?: string;
    /** the already parsed meta.json of a local SOG folder (SogParser skips its fetch) */
    data?: unknown;
    /** maps the SOG image names (means.webp, shN_0.webp...) to object URLs of a local folder */
    mapUrl?: (filename: string) => string;
    /** the bytes of a single local .sog / .ply file (the engine parser reads them instead of fetching url) */
    contents?: Response;
}

export class SplatRenderer {
    readonly app: AppBase;
    readonly device: GraphicsDevice;
    readonly canvas: HTMLCanvasElement;
    readonly camera: Entity;
    /** custom 3D reference objects (framing mode's 3D objects panel), drawn with the scan and its fisheye lens */
    readonly objects: SceneObjects;
    splat: Entity | null = null;
    renderScale: number;
    private markerId = 0;
    private tmpQ = new Quat();
    private tiltQ = new Quat();
    private ro: ResizeObserver;
    lastSize = { w: 0, h: 0 };
    loadStartedAt = 0;
    firstFrameAt = 0;
    debrisRoot: Entity;
    private count: ByteCount = { base: '', listed: false, expected: new Map(), images: new Map(), lastByteAt: 0, frozen: false };
    /** the scan's own asset, and every asset the engine adds for it later (SOG images, streamed LOD files) */
    private splatAsset: Asset | null = null;
    private sceneAssets = new Set<Asset>();
    /** the scene transform T(w) = s*w + t (design E.7); applied to every scan loaded after it is set */
    private sceneS = 1;
    private sceneT: [number, number, number] = [0, 0, 0];
    /** the scan's own euler rotation (degrees), instead of DEFAULT_SPLAT_EULER; applied to every scan loaded after it is set */
    private sceneR: [number, number, number] | null = null;
    /** Chrome compositor latency guard (governor.ts); idle until startLatencyGuard() */
    readonly latencyGuard = new LatencyGuard();
    /** true during the first frame after a skip: its long interval was made on purpose */
    frameAfterSkip = false;
    private skipPending = false;
    private skipTimer = 0;
    private destroyed = false;
    private latObserver: PerformanceObserver | null = null;
    private latProbe: { id: string; raf: number; node: HTMLElement } | null = null;
    private latSeq = 0;
    private gpuQueue: WgpuQueue | null = null;
    private submitDone: number[] = [];
    /**
     * Frames the GPU may still be working on when the next one is drawn (0: no limit). At the limit
     * the frame is not drawn and the next animation frame tries again with a newer pose (the flight
     * model steps either way). Without a limit, frames queue on the GPU behind another GPU user (a
     * DaVinci render) and each queued frame is one more period between the stick and the screen.
     * Measured at 30 Hz with another process keeping the GPU busy (v05-latency HOG_MS=40), stick ->
     * screen p50/p95: no limit 206/287 ms, 2 frames 130/172 ms (19 % held), 1 frame 154/195 ms (57 %
     * held: the GPU idles between our frames while it waits for the next rAF). With the GPU free, 2
     * holds nothing (83/99 ms, as without a limit); 1 would hold whenever a frame takes a period.
     */
    maxFramesInFlight = 2;
    /** frames not drawn because the GPU had not finished the previous ones (for the governor and the probe) */
    framesHeld = 0;
    /** submit times of the drawn frames the GPU has not finished, oldest first */
    private inFlight: number[] = [];
    /** this engine frame draws (decided at 'framerender') */
    private drawing = true;
    /** the backbuffer size the video export draws at (F.3), whatever the canvas' CSS size; null: the window's */
    private fixedRes: { w: number; h: number } | null = null;
    /** engine frames begun (counted at 'frameupdate'): what splatFrame.frame refers to */
    frameNumber = 0;
    /**
     * The scan's state in the last frame the engine prepared it (the gsplat system's 'frame:ready'):
     * `ready` is every level of detail for this view in place and sorted, `loading` the files still
     * on their way. The video export (F.3) encodes a frame only when both say the view is complete.
     */
    readonly splatFrame = { frame: -1, ready: false, loading: 0 };
    /**
     * Grows whenever the scan's streamer makes progress: a file of the scan is requested or arrives (its
     * assets are added or loaded), or the engine's count of files in flight changes. The quality governor
     * compares it frame to frame and counts the missed frames that came while it grew apart, for the
     * report; they count like any other (governor.ts onFrame `streamed`). Only ever increases.
     */
    streamTicks = 0;
    /** what the scan on screen was loaded from (lodState) */
    private contentKind: LodState['kind'] = null;
    /** fisheye strength now (0 = rectilinear); derived from the camera FOV by setFov */
    private fisheyeValue = 0;
    /** a local single-file scan whose sub-assets live in memory: only the file's own bytes are counted */
    private localContents = false;
    /** skybox cubemap loaded through setSkyboxFromBlob / setSkyboxFromUrl, and its intensity */
    private readonly sceneIntro = new SceneIntro();
    private readonly skyIntro = new SkyIntro();
    // Render-camera overlay only. The simulated pose remains the source of the unmodified view.
    private readonly introBaseRotation = new Quat();
    private readonly introDeltaRotation = new Quat();
    private readonly introHandoffRotation = new Quat();
    private readonly introIdentityRotation = new Quat();
    private readonly introForward = new Vec3(0, 0, -1);
    private readonly introDirection = new Vec3();
    private introStartYaw = 0;
    private introHandoffStartedAt: number | null = null;
    private introHandoffDuration = 0;
    private readonly introViewRotation = new Quat();
    private introCameraApplied = false;
    private introCameraRelinquished = true;
    private introInput: AbortController | null = null;
    private introEpoch = 0;
    private skyboxTexture: Texture | null = null;
    private skyboxRequest = 0;
    private skyLabel = '';
    private skyIntensity = 1;
    /** engine frame in which the scan's entity was made: frames up to it say nothing about this scan (firstView) */
    private splatMadeAt = -1;
    /** which code draws "stochastic" (accum-policy.ts); the bench sets it to 'engine' for its control arm */
    stochasticImpl: StochasticImpl;
    /** the accumulating renderer's adapter, made the first time it is wanted (accum.ts) */
    private accum: AccumDrawing | null = null;
    private accumVariant: string;
    /** the last setStochastic request, so a failed accumulating renderer can be replaced by the engine's own dither */
    private wantStochastic = false;
    /** between unloadSplat() and the next scan's first complete view the accumulating renderer waits (accum-policy.ts PlanInput.hold) */
    private accumHeld = false;
    /** setSplatVisible(false) (the voxels-only view): kept for the next scan's entity and given to the plan (accum-policy.ts PlanInput.hidden) */
    private splatHidden = false;
    /** which loadSplat() still counts: unloadSplat() makes a load under way stale (splat-load-guard.ts, the cancel of a scene load) */
    private loadGuard = new SplatLoadGuard();
    /** what the last setStochastic decided (the test hook, F3) */
    plan: DrawPlan = { draw: 'sorted', why: 'not-asked' };
    /** the frame's priority in the choice of detail of a streamed scan (view-lod.ts), wanted, and at work in the last frame */
    private viewLod: ViewLod;
    private viewLodWanted = true;
    private viewLodActive = false;
    /** downloads of a streamed scan's files at a time (setParallelLoads); null: the engine's own number */
    private parallelLoads: number | null = null;
    /** lane loadq G3: asks failed files again with a growing pause, frees the slots of files that never answer */
    private keeper = new StreamKeeper();
    /** the keeper's last look, ms */
    private keeperAt = 0;

    private constructor(canvas: HTMLCanvasElement, device: GraphicsDevice, opts: RendererOptions) {
        this.canvas = canvas;
        this.device = device;
        this.renderScale = opts.renderScale ?? 1;
        this.stochasticImpl = opts.stochasticImpl ?? DEFAULT_STOCHASTIC_IMPL;
        this.accumVariant = opts.accumVariant ?? '';
        this.viewLodWanted = opts.viewLod !== false;
        const app = new AppBase(canvas);
        const ao = new AppOptions();
        ao.graphicsDevice = device;
        ao.componentSystems = [CameraComponentSystem, GSplatComponentSystem, RenderComponentSystem, LightComponentSystem];
        ao.resourceHandlers = [GSplatHandler, TextureHandler, BinaryHandler, ContainerHandler];
        app.init(ao);
        app.setCanvasFillMode(FILLMODE_NONE);
        app.setCanvasResolution(RESOLUTION_FIXED, 16, 16);
        this.app = app;
        // default shader chunks are registered by app.init: patch after it, before any object material compiles
        installFisheyeObjectChunks(device);
        installSkyIntroChunks(device);

        const cam = new Entity('fpv-camera', app);
        cam.addComponent('camera', {
            clearColor: new Color(0, 0, 0, 1),
            nearClip: 0.01, // <= 10 mm: the craft flies within centimetres of surfaces
            farClip: FAR_CLIP_M,
            fov: opts.hFovDeg ?? 115,
            horizontalFov: true,
            toneMapping: TONEMAP_LINEAR
        });
        app.root.addChild(cam);
        this.camera = cam;
        this.objects = new SceneObjects(app, cam);
        app.on('prerender', this.onObjectsPrerender);

        const light = new Entity('light', app);
        light.setEulerAngles(35, 45, 0);
        light.addComponent('light', { color: new Color(1, 0.98, 0.957), intensity: 1 });
        app.root.addChild(light);
        app.scene.ambientLight.set(0.51, 0.55, 0.65);

        this.debrisRoot = new Entity('debris', app);
        app.root.addChild(this.debrisRoot);

        const g = app.scene.gsplat;
        g.lodUpdateAngle = ENGINE_RULE.updateAngle;
        g.lodBehindPenalty = ENGINE_RULE.behindPenalty;
        g.lodUnderfillLimit = LOD_UNDERFILL;
        this.viewLod = new ViewLod(app, cam, viewLodParamsOf(opts.viewLodMultiplier, opts.viewLodFarLevels, opts.viewLodRimLevels));
        // after the flight has placed the camera for this frame and before the engine prepares the scan
        app.on('framerender', this.onViewLod);
        // engine 2.23: LOD is always chosen by distance (lodMode is deprecated); the budget is a target
        // the detail is raised to fill, as it was in 2.22 (stated, not left to the default)
        g.splatBudgetMode = GSPLAT_BUDGET_TARGET;
        g.minContribution = 1;
        g.alphaClip = 1 / 255;
        g.radialSorting = true;
        g.splatBudget = Math.round((opts.splatBudgetMillions ?? DEFAULT_BUDGET_M) * 1_000_000);
        g.colorUpdateAngle = 0.2;
        g.renderer = device.isWebGPU ? GSPLAT_RENDERER_RASTER_GPU_SORT : GSPLAT_RENDERER_RASTER_CPU_SORT;
        // sorted until a scene's drawing is written (drawOnDevice -> setStochastic)
        applyDrawing(g, false, g.currentRenderer === GSPLAT_RENDERER_RASTER_GPU_SORT);

        if (opts.latencyMarker) this.initMarker();

        // every SOG image is its own texture asset with exact byte progress from its XHR
        app.assets.on('add', (a: Asset) => this.countAsset(a));

        app.on('frameupdate', this.onFrameUpdate);
        (app.systems as unknown as { gsplat: { on(name: string, cb: (...a: unknown[]) => void): void } }).gsplat.on('frame:ready', (_camera: unknown, _layer: unknown, ready: unknown, loading: unknown) => {
            const n = typeof loading === 'number' ? loading : 0;
            if (n !== this.splatFrame.loading) this.streamTicks++;
            this.splatFrame.frame = this.frameNumber;
            this.splatFrame.ready = ready === true;
            this.splatFrame.loading = n;
            // the next scan has its first complete view: the accumulating renderer takes over again (not inside the engine's update).
            // An empty scan is "ready" too (nothing in any level of detail): wait until the engine drew splats, or the renderer would be
            // taken over while the work buffer is still 1x1 and is then reallocated under it (page errors, v0.11 acceptance V7)
            if (this.accumHeld && ready === true && this.splat && this.frameNumber > this.splatMadeAt + 1 && this.engineDrawn() > 0) {
                this.accumHeld = false;
                queueMicrotask(() => { if (!this.destroyed) this.setStochastic(this.wantStochastic); });
            }
        });
        this.gpuQueue = (device as unknown as { wgpu?: { queue?: WgpuQueue } }).wgpu?.queue ?? null;
        if (this.gpuQueue) {
            app.on('framerender', this.onFrameRender);
            app.on('frameend', this.onFrameEnd);
        }
        document.addEventListener('visibilitychange', this.onVisibility);

        this.ro = new ResizeObserver(() => this.resize());
        this.ro.observe(canvas);
        this.resize();
    }

    static async create(canvas: HTMLCanvasElement, opts: RendererOptions = {}): Promise<SplatRenderer> {
        const device = await createGraphicsDevice(canvas, {
            deviceTypes: ['webgpu', 'webgl2'],
            antialias: false,
            depth: true,
            stencil: false,
            powerPreference: 'high-performance'
        });
        // resize() already sizes the backbuffer in device pixels (CSS px * devicePixelRatio * scale);
        // the engine multiplies by min(maxPixelRatio, dpr) again, so anything above 1 made it
        // dpr-squared: 5760x3240 instead of 3840x2160 at 150 % (2.25x the pixels, 4x at 200 %)
        device.maxPixelRatio = 1;
        return new SplatRenderer(canvas, device, opts);
    }

    get isWebGPU(): boolean {
        return this.device.isWebGPU;
    }

    /**
     * What the WebGPU adapter says about itself (the engine keeps the adapter it made the device from): the
     * class of this device is read from it (device-class.ts classifyDevice). null on WebGL, and when the
     * browser gives the engine no adapter. Chrome hides the GPU's model name (vendor and architecture only).
     */
    get gpuInfo(): GpuInfo | null {
        type Adapter = { info?: Record<string, unknown>; limits?: { maxBufferSize?: number }; isFallbackAdapter?: boolean };
        const a = (this.device as unknown as { gpuAdapter?: Adapter | null }).gpuAdapter;
        if (!this.device.isWebGPU || !a) return null;
        const i = a.info ?? {};
        const text = (v: unknown): string => (typeof v === 'string' ? v : '');
        return {
            vendor: text(i.vendor),
            architecture: text(i.architecture),
            device: text(i.device),
            description: text(i.description),
            isFallback: a.isFallbackAdapter === true || i.isFallbackAdapter === true,
            maxBufferSize: typeof a.limits?.maxBufferSize === 'number' ? a.limits.maxBufferSize : 0
        };
    }

    /** 2 = GSPLAT_RENDERER_RASTER_GPU_SORT: Gaussians are sorted on the GPU */
    get currentRenderer(): number {
        return this.app.scene.gsplat.currentRenderer;
    }

    setRenderScale(scale: number): void {
        this.renderScale = scale;
        this.resize();
    }

    resize(): void {
        const f = this.fixedRes;
        const w = f ? f.w : Math.max(1, Math.round(this.canvas.clientWidth * window.devicePixelRatio * this.renderScale));
        const h = f ? f.h : Math.max(1, Math.round(this.canvas.clientHeight * window.devicePixelRatio * this.renderScale));
        if (!f && (this.canvas.clientWidth === 0 || this.canvas.clientHeight === 0)) return;
        if (w !== this.lastSize.w || h !== this.lastSize.h) {
            this.app.setCanvasResolution(RESOLUTION_FIXED, w, h);
            this.lastSize = { w, h };
        }
        this.applyLens();
    }

    /**
     * Draw at exactly w x h device pixels whatever the canvas' size on the page (the video export
     * draws 1920 x 1080, 2560 x 1440 or 3840 x 2160, F.3); null goes back to the window's size and
     * the render scale. The camera's aspect follows the backbuffer.
     */
    setFixedResolution(size: { w: number; h: number } | null): void {
        this.fixedRes = size ? { w: Math.max(2, Math.round(size.w)), h: Math.max(2, Math.round(size.h)) } : null;
        this.resize();
    }

    /**
     * The time this frame is for: its requestAnimationFrame timestamp (the display's frame time, ms
     * on performance.now()'s clock), however late the callback ran. A recording stamps frames with it
     * (W4-1): stamped with the moment the work ended, a frame whose callback ran half a period late
     * (the main thread busy, a scan still streaming) took the next frame's slot, and that frame was
     * left without one, so the slot before repeated the previous picture.
     */
    get frameTime(): number {
        return this.app._time;
    }

    /**
     * The frame the engine just drew showed the scan complete for its view: nothing loading, every
     * level of detail in place and sorted (the gsplat 'frame:ready' of this very frame). True without
     * a scan on screen (none loaded, hidden, or ?render=off). Call it in 'frameend'.
     */
    get sceneComplete(): boolean {
        if (!this.splat || !this.splat.enabled) return true;
        const f = this.splatFrame;
        return f.frame === this.frameNumber && f.ready && f.loading === 0;
    }

    setToneMapping(name: string | undefined): void {
        const tm = name ? TONEMAPS[name] : undefined;
        if (tm !== undefined && this.camera.camera) this.camera.camera.toneMapping = tm;
    }

    setBackground(rgb: number[] | undefined): void {
        if (rgb && this.camera.camera) this.camera.camera.clearColor = new Color(rgb[0], rgb[1], rgb[2], 1);
    }

    /** Camera horizontal FOV (1..360 degrees). Above 120 the PlayCanvas fisheye fades in and from 135 it is pure fisheye (fov.ts). */
    setFov(hFovDeg: number): void {
        const f = Number.isFinite(hFovDeg) ? Math.min(FOV_MAX_DEG, Math.max(1, hFovDeg)) : clampFov(hFovDeg);
        if (this.camera.camera) this.camera.camera.fov = f;
        this.setFisheye(fisheyeForFov(f));
        this.applyLens();
    }

    /** Current fisheye strength (0..1): 0 rectilinear, 1 pure fisheye (135 degrees and above, little planet at 360). */
    get fisheye(): number {
        return this.fisheyeValue;
    }

    private setFisheye(t: number): void {
        const v = Math.min(1, Math.max(0, t));
        if (v === this.fisheyeValue) return;
        const was = this.fisheyeValue;
        this.fisheyeValue = v;
        this.app.scene.gsplat.fisheye = v;
        this.app.scene.sky.fisheye = v;
        // the accumulating stochastic renderer draws with the plain perspective matrix; with fisheye the engine's sorted path draws
        if ((was > 0) !== (v > 0)) this.setStochastic(this.wantStochastic);
        this.applyLens();
    }

    /**
     * Patch the camera projection matrix with the pixel-isotropic fisheye lens (fov.ts, fisheyeLens).
     * The engine reads p00/p11 for its fisheye half-FOVs and scales x and y separately; its own
     * perspective values only give a circular lens at k = 1 and break past 180 degrees. Only while
     * fisheye is active: at 0 the engine's own perspective projection is used untouched.
     */
    private applyLens(): void {
        const comp = this.camera.camera;
        if (!comp || this.fisheyeValue <= 0) return;
        const proj = comp.projectionMatrix;
        const aspect = this.lastSize.w / Math.max(1, this.lastSize.h);
        const lens = fisheyeLens(comp.fov, this.fisheyeValue, aspect);
        proj.data[0] = lens.p00;
        proj.data[5] = lens.p11;
    }

    /** Load an equirectangular skybox picture (.hdr, .webp, .png, .jpg) from a blob or a URL. */
    async setSkyboxFromBlob(blob: Blob, label = '', signal?: AbortSignal): Promise<void> {
        await this.applySkybox(blob, label, ++this.skyboxRequest, signal);
    }

    private async applySkybox(blob: Blob, label: string, request: number, signal?: AbortSignal): Promise<void> {
        if (this.destroyed || signal?.aborted || request !== this.skyboxRequest) return;
        const cube = await cubemapFromEquirect(this.device, blob);
        if (this.destroyed || signal?.aborted || request !== this.skyboxRequest) {
            cube.destroy();
            return;
        }
        const old = this.skyboxTexture;
        this.skyboxTexture = cube;
        this.skyLabel = label;
        this.app.scene.skybox = cube;
        this.app.scene.skyboxIntensity = this.skyIntensity;
        this.app.scene.sky.enabled = true;
        this.app.scene.sky.fisheye = this.fisheyeValue;
        old?.destroy();
    }

    async setSkyboxFromUrl(url: string, label = '', signal?: AbortSignal): Promise<void> {
        const request = ++this.skyboxRequest;
        const r = await fetch(url, { signal });
        if (!r.ok) throw new Error(`skybox ${r.status} ${r.statusText}`);
        await this.applySkybox(await r.blob(), label || url, request, signal);
        signal?.throwIfAborted();
    }

    clearSkybox(): void {
        ++this.skyboxRequest;
        if (!this.skyboxTexture) return;
        this.app.scene.skybox = null;
        this.skyboxTexture.destroy();
        this.skyboxTexture = null;
        this.skyLabel = '';
    }

    setSkyboxIntensity(v: number): void {
        this.skyIntensity = Number.isFinite(v) ? Math.min(4, Math.max(0, v)) : 1;
        this.app.scene.skyboxIntensity = this.skyIntensity;
    }

    get skyboxIntensity(): number {
        return this.skyIntensity;
    }

    /** The label of the loaded skybox ('' when none). */
    get skyboxLabel(): string {
        return this.skyLabel;
    }

    get hasSkybox(): boolean {
        return this.skyboxTexture !== null;
    }

    /**
     * Load splat content: lod-meta.json (streamed octree, levels of detail), meta.json (single SOG) or
     * scene.compressed.ply (one compressed PLY, 2025 uploads; the engine fetches and parses it itself).
     * Rejects when the file cannot be read or is not an octree the engine can open (lod.ts
     * lodMetaProblem), so the caller can open the scene's next content file; unloadSplat() then frees
     * whatever the attempt left. A file that arrived damaged (not JSON, not an octree) rejects with a
     * BrokenFileError; an HTTP or network failure with a plain Error.
     */
    loadSplat(url: string, onProgress?: (pct: number) => void, opts: LoadSplatOptions = {}): Promise<Entity> {
        this.loadStartedAt = performance.now();
        const filename = opts.filename ?? (new URL(url, location.href).pathname.split('/').pop() || 'scene');
        const lower = filename.toLowerCase();
        const isMeta = lower === 'meta.json';
        const isPly = lower.endsWith('.ply');
        const isSog = lower.endsWith('.sog');
        const singleFile = isPly || isSog;
        this.localContents = singleFile && !!opts.contents;
        this.contentKind = isMeta ? 'meta' : isPly ? 'ply' : isSog ? 'sog' : 'lod-meta';
        const c = this.count;
        c.base = dirOf(url);
        /** The file's JSON; HTTP failures are plain errors, a body that is not JSON a damaged file. */
        const readJson = async (): Promise<unknown> => {
            const r = await fetch(url);
            if (!r.ok) throw new Error(`${filename}: HTTP ${r.status}`);
            try {
                return await r.json();
            } catch (e) {
                throw new BrokenFileError(`${filename} is not JSON: ${String((e as Error)?.message ?? e)}`);
            }
        };
        const start = async (): Promise<unknown> => {
            if (singleFile) {
                // one file, all of it the first view; its splat count is in its header (PLY) or inside (SOG), its
                // bytes come as the asset's own progress (fileBytes below)
                c.expected.set(c.base, null);
                c.listed = true;
                return undefined;
            }
            if (!isMeta) {
                // the engine fetches lod-meta.json itself and cannot be handed it; read it first so a broken
                // one is a BrokenFileError here, before an engine asset exists, instead of the engine's own
                // English error (lod.ts lodMetaProblem; its own request then comes from the HTTP cache: the
                // CDN sends Last-Modified and no Cache-Control)
                const lodMeta = await readJson();
                const problem = lodMetaProblem(lodMeta);
                if (problem) throw new BrokenFileError(`${filename} is not an octree the engine can open: ${problem}`);
                // its chunks are SOG files: a version the engine does not read is said now, not as a black scene (lod.ts)
                const chunkVersion = await lodChunkVersionProblem(new URL(url, location.href).toString(), lodMeta, async (u) => (await fetch(u)).json());
                if (chunkVersion) throw new UnsupportedFormatError(chunkVersion, `${filename}: its chunks are ${chunkVersion}; the engine reads SOG ${ENGINE_SOG_VERSIONS.join(', ')}`);
                return undefined;
            }
            const data = (opts.data ?? await readJson()) as { count?: number; means?: { shape?: number[] } };
            const version = sogVersionProblem(data);
            if (version) throw new UnsupportedFormatError(version, `${filename} is ${version}; the engine reads SOG ${ENGINE_SOG_VERSIONS.join(', ')}`);
            // a single SOG: all of it is the first view
            c.expected.set(c.base, data.count ?? data.means?.shape?.[0] ?? 0);
            c.listed = true;
            return data;
        };
        // unloadSplat() or a newer loadSplat() while this one runs: it ends with SplatLoadCancelled and leaves nothing behind
        const ticket = this.loadGuard.begin();
        const cancelled = (): SplatLoadCancelled => new SplatLoadCancelled(filename);
        return start().then((data) => new Promise<Entity>((resolve, reject) => {
            if (this.loadGuard.isStale(ticket)) {
                reject(cancelled());
                return;
            }
            // the engine's AssetFile type says ArrayBuffer for contents, but its parsers take any Response/ArrayBuffer value there (PLY, SOG bundle)
            const file = (opts.contents ? { url, filename, contents: opts.contents } : { url, filename }) as unknown as { url: string; filename: string };
            const asset = new Asset(filename, 'gsplat', file, data as object | undefined, (opts.mapUrl ? { mapUrl: opts.mapUrl } : {}) as unknown as { crossOrigin?: null });
            this.splatAsset = asset;
            /** a stale load's asset is freed here, never shown over the next scan */
            const dropStale = (): boolean => {
                if (!this.loadGuard.isStale(ticket)) return false;
                asset.unload();
                this.app.assets.remove(asset);
                if (this.splatAsset === asset) this.splatAsset = null;
                reject(cancelled());
                return true;
            };
            asset.on('load', () => {
                if (dropStale()) return;
                // zero splats read is a failure, never "ready" over an empty scene
                if (holdsNoSplats(asset.resource)) {
                    reject(new NoSplatsError(`${filename}: the engine read it, but it holds no splat`));
                    return;
                }
                const e = new Entity('gsplat', this.app);
                this.applySplatRotation(e); // SuperSplat scenes are stored upside down unless the scan brings its own rotation
                e.setLocalPosition(this.sceneT[0], this.sceneT[1], this.sceneT[2]);
                e.setLocalScale(this.sceneS, this.sceneS, this.sceneS);
                e.addComponent('gsplat', { asset }); // unified rendering is the engine default
                // hidden only when setSplatVisible(false) came during this load (unloadSplat shows the next scan)
                e.enabled = !this.splatHidden;
                this.app.root.addChild(e);
                this.splat = e;
                this.objects.setSplat(e);
                this.splatMadeAt = this.frameNumber;
                // coarse LOD first for a fast reveal; revealFullDetail() opens the full range
                const comp = e.gsplat as GSplatComponent;
                const octree = (comp.resource as unknown as { octree?: OctreeView } | null)?.octree;
                const lodLevels = octree?.lodLevels;
                if (lodLevels) comp.lodRangeMin = comp.lodRangeMax = lodLevels - 1;
                if (octree && lodLevels) this.expectCoarse(octree, lodLevels - 1);
                this.applyParallelLoads();
                this.applyLodMultiplier();
                resolve(e);
            });
            asset.on('progress', (rec: number, len: number) => onProgress?.(Math.min(100, (rec / Math.max(1, len)) * 100)));
            if (singleFile) this.fileBytes(asset, url);
            asset.on('error', (err: unknown) => {
                if (dropStale()) return;
                reject(err instanceof Error ? err : new Error(String(err)));
            });
            this.app.assets.add(asset);
            this.app.assets.load(asset);
        }), (err: unknown) => {
            // the scene's file could not be read, but the load was cancelled meanwhile: that is the answer, not the failure
            throw this.loadGuard.isStale(ticket) ? cancelled() : err;
        });
    }

    /** The coarse level's files (splat counts from lod-meta) and the environment are the first view. */
    private expectCoarse(octree: OctreeView, level: number): void {
        const c = this.count;
        const perFile = new Map<number, number>();
        for (const n of octree.nodes ?? []) {
            const l = n.lods?.[level];
            if (l && l.fileIndex >= 0 && l.count > 0) perFile.set(l.fileIndex, (perFile.get(l.fileIndex) ?? 0) + l.count);
        }
        for (const [i, n] of perFile) {
            const f = octree.files?.[i];
            if (f?.url) c.expected.set(dirOf(f.url), n);
        }
        if (octree.environmentUrl) c.expected.set(dirOf(octree.environmentUrl), null);
        c.listed = true;
    }

    /** A single-file scan (PLY or SOG bundle) has no separate images to count: the file's own bytes are the download (splatBytes reads them as one image of the scan's folder). */
    private fileBytes(asset: Asset, url: string): void {
        const c = this.count;
        const rec = { dir: c.base, loaded: 0, total: 0, failed: false };
        c.images.set(url, rec);
        asset.on('progress', (loaded: number, total: number) => {
            if (loaded > rec.loaded) {
                rec.loaded = loaded;
                c.lastByteAt = performance.now();
            }
            // a gzip-encoded file reports its encoded length: what arrived decoded may pass it
            if (total > 0) rec.total = Math.max(total, rec.loaded);
        });
        asset.once('error', () => { rec.failed = true; });
    }

    private countAsset(a: Asset): void {
        const c = this.count;
        const url = (a.file as { url?: string } | null)?.url;
        // everything under the scan's folder belongs to the scan: unloadSplat() frees it
        if (c.base && url && url.startsWith(c.base) && a !== this.splatAsset) {
            this.sceneAssets.add(a);
            // the streamer at work: a file requested now, its data arriving later (streamTicks)
            this.streamTicks++;
            a.once('load', () => { this.streamTicks++; });
        }
        if (this.localContents) return;
        if (c.frozen || !c.base || a.type !== 'texture') return;
        if (!url || !url.startsWith(c.base)) return;
        // keyed by URL: an image the engine retries keeps what already arrived (never goes back)
        let r = c.images.get(url);
        if (!r) {
            r = { dir: url.slice(0, url.lastIndexOf('/') + 1), loaded: 0, total: 0, failed: false };
            c.images.set(url, r);
        }
        const rec = r;
        rec.failed = false;
        a.on('progress', (loaded: number, total: number) => {
            if (loaded > rec.loaded) {
                rec.loaded = loaded;
                c.lastByteAt = performance.now();
            }
            if (total > 0) rec.total = total;
        });
        a.once('error', () => { rec.failed = true; });
    }

    /**
     * Download state of the first view, from the engine's own per-image progress: images that have
     * started report exact sizes; files that have not started count with their lod-meta estimate.
     */
    splatBytes(): SplatBytes {
        const c = this.count;
        const dirs = new Map<string, { total: number; sized: boolean; done: boolean; sh: boolean }>();
        let received = 0;
        let failed = 0;
        for (const [url, r] of c.images) {
            received += r.loaded;
            if (r.failed) failed++;
            const d = dirs.get(r.dir) ?? { total: 0, sized: true, done: true, sh: false };
            d.total += Math.max(r.total, r.loaded);
            if (r.total <= 0) d.sized = false;
            if (!(r.total > 0 && r.loaded >= r.total)) d.done = false;
            if (url.slice(r.dir.length).startsWith('shN')) d.sh = true;
            dirs.set(r.dir, d);
        }
        let total = 0;
        let exact = c.listed;
        let complete = c.listed;
        let files = 0;
        let filesIn = 0;
        let splats = 0;
        for (const [dir, count] of c.expected) {
            files++;
            splats += count ?? 0;
            const d = dirs.get(dir);
            if (!d) {
                total += estimateBytes(count, null);
                exact = false;
                complete = false;
                continue;
            }
            // a file's images are all listed the moment it starts (so SH or not is known), but each
            // reports its size only once its own bytes flow: until then the estimate is a floor
            total += d.sized ? d.total : Math.max(estimateBytes(count, d.sh), d.total);
            if (!d.sized) exact = false;
            if (!d.done) complete = false;
            else filesIn++;
        }
        for (const [dir, d] of dirs) {
            if (c.expected.has(dir)) continue;
            // a file the first view needed that lod-meta did not predict
            files++;
            total += d.total;
            if (!d.sized) exact = false;
            if (!d.done) complete = false;
            else filesIn++;
        }
        return { listed: c.listed, received, total: Math.max(total, received), exact, complete, failed, lastByteAt: c.lastByteAt, files, filesIn, splats };
    }

    /** Splats the engine drew in the last frame it rendered (its own counter). */
    private engineDrawn(): number {
        return (this.app.stats as unknown as { frame?: { gsplats?: number } }).frame?.gsplats ?? 0;
    }

    /** The first view now: its files and bytes (splatBytes) and what the last frame drew (FirstView). */
    firstView(): FirstView {
        const f = this.splatFrame;
        // the stats and the last 'frame:ready' speak of this scan only once a frame after its entity was made has run
        // (until then they may still be the scan before it on the page's renderer, or no scan at all)
        const ours = !!this.splat && f.frame > this.splatMadeAt;
        return {
            ...this.splatBytes(),
            drawn: ours && this.splat!.enabled && this.frameNumber > this.splatMadeAt + 1 ? (this.app.stats as unknown as { frame?: { gsplats?: number } }).frame?.gsplats ?? 0 : 0,
            ready: ours && f.ready,
            loading: ours ? f.loading : 0
        };
    }

    /**
     * The frame's priority, once per frame: it follows the turn and asks the engine for a new choice of detail when the
     * view has left the last one (view-lod.ts). The engine's parameters follow whether it is AT WORK (lodRule: the "behind"
     * penalty, the turn angle, the scan's multiplier): off, failed or unable to run, the engine's rule is as before.
     */
    private onViewLod = (): void => {
        const v = this.viewLod;
        v.enabled = this.viewLodWanted && this.fisheyeValue <= 0;
        if (v.enabled) v.tick(performance.now());
        const active = v.active;
        if (active === this.viewLodActive) return;
        this.viewLodActive = active;
        const rule = lodRule(active, v.params.refreshDeg, v.params.lodMultiplier);
        const g = this.app.scene.gsplat;
        g.lodBehindPenalty = rule.behindPenalty;
        g.lodUpdateAngle = rule.updateAngle;
        this.applyLodMultiplier();
    };

    /** The frame's priority on or off from the next frame (on by default; off: the engine's own rule and distance falloff, as before lane lod-view). */
    setViewLod(on: boolean): void {
        this.viewLodWanted = on;
    }

    /** The scan's distance falloff by the rule at work (lodRule): 2 while the frame's priority works, else the engine's 3 (a scan in one file has no such number). */
    private applyLodMultiplier(): void {
        const comp = this.splat?.gsplat as (GSplatComponent & { lodMultiplier?: number }) | undefined;
        if (comp && typeof comp.lodMultiplier === 'number') comp.lodMultiplier = lodRule(this.viewLodActive, this.viewLod.params.refreshDeg, this.viewLod.params.lodMultiplier).lodMultiplier;
    }

    /** What the frame's priority is doing (the test hook, F3, the bug report). */
    viewLodStats(): ViewLodStats {
        return this.viewLod.stats();
    }

    /**
     * How many files of a streamed scan are downloaded at a time (the engine's loader takes 2; more brings a turn's new
     * view in sooner on a desktop link, and costs memory at the peak, so a handheld keeps 2). Reaches the loader by name:
     * where the engine has no such number, nothing happens.
     */
    setParallelLoads(n: number): void {
        this.parallelLoads = Math.max(1, Math.round(n));
        this.applyParallelLoads();
    }

    private applyParallelLoads(): void {
        if (this.parallelLoads === null) return;
        const comp = this.splat?.gsplat as GSplatComponent | undefined;
        const loader = (comp?.resource as unknown as { octree?: OctreeView } | null | undefined)?.octree?.assetLoader;
        if (loader && typeof loader.maxConcurrentLoads === 'number') loader.maxConcurrentLoads = this.parallelLoads;
    }

    private streamLoader(): StreamLoaderView | null {
        const comp = this.splat?.gsplat as GSplatComponent | undefined;
        return (comp?.resource as unknown as { octree?: OctreeView } | null | undefined)?.octree?.assetLoader ?? null;
    }

    /** The streamed files now: to come, waiting to be asked again, given up, arrived (stream-keeper.ts). */
    streamStats(): StreamStats {
        return this.keeper.stats();
    }

    /** Ask every given-up file again (the detail line's Try again press); how many. */
    /**
     * loadq2 R3: calls back when the graphics device is lost (the engine's 'devicelost', WebGPU's device.lost) or reports
     * that it ran out of memory (WebGPU 'uncapturederror' with a GPUOutOfMemoryError). Returns the remover.
     */
    onGpuTrouble(cb: (kind: 'lost' | 'memory') => void): () => void {
        let live = true;
        const fire = (k: 'lost' | 'memory'): void => { if (live) cb(k); };
        const onLost = (): void => fire('lost');
        this.device.on('devicelost', onLost);
        type ErrorTarget = { lost?: Promise<unknown>; addEventListener?: (n: string, f: (e: Event) => void) => void; removeEventListener?: (n: string, f: (e: Event) => void) => void };
        const w = (this.device as unknown as { wgpu?: ErrorTarget }).wgpu;
        void w?.lost?.then(() => fire('lost'));
        const onError = (ev: Event): void => {
            const e = (ev as Event & { error?: { constructor?: { name?: string }; message?: string } }).error;
            if (e && (e.constructor?.name === 'GPUOutOfMemoryError' || /out of memory/i.test(e.message ?? ''))) fire('memory');
        };
        w?.addEventListener?.('uncapturederror', onError);
        return () => { live = false; this.device.off('devicelost', onLost); w?.removeEventListener?.('uncapturederror', onError); };
    }

    retryFailedFiles(): number {
        return this.keeper.retryAll();
    }

    /** Open the full LOD range after the coarse level has been shown. */
    revealFullDetail(): void {
        this.count.frozen = true;
        const comp = this.splat?.gsplat as GSplatComponent | undefined;
        if (!comp) return;
        comp.lodRangeMin = 0;
        comp.lodRangeMax = 1000;
    }

    /** 'final': the finest level of detail everywhere (cinema mode); 'auto': by distance. */
    setDetail(mode: 'auto' | 'final'): void {
        const comp = this.splat?.gsplat as GSplatComponent | undefined;
        if (!comp) return;
        comp.lodRangeMin = 0;
        comp.lodRangeMax = mode === 'final' ? 0 : 1000;
    }

    /**
     * The levels of detail at work now (lod.ts LodState): what the scan was loaded from, its levels, the
     * range the engine may pick from and what it drew in the last frame. Public engine fields only.
     */
    lodState(): LodState {
        const comp = this.splat?.gsplat as GSplatComponent | undefined;
        const octree = (comp?.resource as unknown as { octree?: OctreeView } | null | undefined)?.octree;
        const levels = this.contentKind === 'lod-meta' ? octree?.lodLevels ?? 1 : this.contentKind ? 1 : 0;
        const min = comp ? comp.lodRangeMin : 0;
        const max = comp ? Math.min(comp.lodRangeMax, Math.max(0, levels - 1)) : 0;
        return {
            kind: this.splat ? this.contentKind : null,
            levels,
            range: [min, max],
            mode: lodMode(this.contentKind, levels, min, max),
            drawn: (this.app.stats as unknown as { frame?: { gsplats?: number } }).frame?.gsplats ?? 0,
            budgetM: this.splatBudgetMillions,
            loading: this.splatFrame.loading
        };
    }

    /**
     * Drop the scan (design E.4, in-page scene switching): the entity, its asset and every asset the
     * engine loaded for it (SOG images, streamed LOD files) are unloaded and removed, and the load
     * counters start over, so the next loadSplat() is a first load again. The camera, the debris,
     * the latency guard and the device stay. Lead contract step before wave 3.
     */
    unloadSplat(): void {
        this.cancelSceneIntro();
        // a load under way ends with SplatLoadCancelled (splat-load-guard.ts): its asset never becomes an entity over the next scan
        this.loadGuard.invalidate();
        // the engine resets its work buffer while the scene changes; the accumulating renderer stays out of it until the next scan is ready.
        // Held whether or not it draws now (accum-policy.ts holdOnUnload): a drawing asked for while the scan loads waits as well
        if (holdOnUnload(this.stochasticImpl, this.accum?.failed != null)) {
            this.accumHeld = true;
            if (this.accum?.active) this.setStochastic(this.wantStochastic);
        }
        // the next scan starts shown: the loading's reveal (apps/fly session/reveal.ts) waits for drawn splats, so a scan kept hidden
        // through a scene switch in voxels only was shown only by the 30 s stall bound. The voxel view hides it again at the hand-over
        // (apps/fly voxels.ts setSession -> apply).
        if (this.splatHidden) this.setSplatVisible(true);
        if (this.splat) {
            this.splat.destroy();
            this.splat = null;
        }
        this.objects.setSplat(null);
        const assets = [...this.sceneAssets];
        if (this.splatAsset) assets.unshift(this.splatAsset);
        for (const a of assets) {
            a.unload();
            this.app.assets.remove(a);
        }
        this.splatAsset = null;
        this.contentKind = null;
        this.localContents = false;
        this.sceneAssets.clear();
        this.keeper = new StreamKeeper();
        this.count = { base: '', listed: false, expected: new Map(), images: new Map(), lastByteAt: 0, frozen: false };
        this.loadStartedAt = 0;
        this.firstFrameAt = 0;
    }

    /**
     * The scene transform T(w) = s*w + t (design E.7, scene scale around the drone): the scan's entity
     * gets position t and uniform scale s and keeps its rotation; the engine's LOD handles uniform
     * scale. Kept for scans loaded later. Collision and physics are transformed elsewhere
     * (collision transform.ts); this only moves the picture. Lead contract step before wave 3.
     */
    setSceneTransform(s: number, t: [number, number, number]): void {
        if (!(s > 0) || !Number.isFinite(s) || !t.every(Number.isFinite)) throw new RangeError(`bad scene transform s=${s} t=${t.join(',')}`);
        this.sceneS = s;
        this.sceneT = [t[0], t[1], t[2]];
        this.objects.setSceneTransform(s, this.sceneT);
        // a scene made bigger reaches further: its far end stays in view (a 50 m scan at x100 is 5 km)
        this.camera.camera!.farClip = farClipFor(s);
        if (this.splat) {
            this.splat.setLocalPosition(t[0], t[1], t[2]);
            this.splat.setLocalScale(s, s, s);
        }
    }

    /** The transform set by setSceneTransform: [s, tx, ty, tz]. */
    get sceneTransform(): [number, number, number, number] {
        return [this.sceneS, this.sceneT[0], this.sceneT[1], this.sceneT[2]];
    }

    /**
     * The scan's own rotation, euler angles in degrees (PlayCanvas XYZ order), e.g. a Zhitianxia model's
     * modelRotate. It replaces the default (0, 0, 180) flip that SOG/PLY scans are stored with: a scan
     * whose provider publishes another orientation (an upright model, a user-uploaded PLY) is upside down
     * with the default flip. null / an unusable value: back to the default. Kept for scans loaded later
     * and applied to the one on screen at once.
     */
    setSceneRotation(r: readonly [number, number, number] | null | undefined): void {
        const v = Array.isArray(r) && r.length === 3 && r.every(Number.isFinite) ? ([r[0], r[1], r[2]] as [number, number, number]) : null;
        this.sceneR = v;
        if (this.splat) this.applySplatRotation(this.splat);
    }

    /** The rotation set by setSceneRotation, or null for the default (0, 0, 180). */
    get sceneRotation(): [number, number, number] | null {
        return this.sceneR ? [this.sceneR[0], this.sceneR[1], this.sceneR[2]] : null;
    }

    /** The scan entity's local euler: the scan's own rotation, else the default flip (render-pc). */
    private applySplatRotation(e: Entity): void {
        const r = this.sceneR ?? DEFAULT_SPLAT_EULER;
        e.setLocalEulerAngles(r[0], r[1], r[2]);
    }

    /**
     * Draw the next animation frame even if the engine would skip it (autoRender off): a preview
     * while the flight is paused (the scale row in the summary panel). With autoRender on, the
     * default here, every frame already draws. Lead contract step before wave 3.
     */
    renderOnce(): void {
        this.app.renderNextFrame = true;
    }

    /**
     * Show or hide the scan (the voxel overlay's "voxels only"): the splats stop drawing, nothing is unloaded. Hidden also switches the
     * accumulating renderer off (accum-policy.ts PlanInput.hidden): its compose would keep painting the last scan frame behind the voxels.
     * Shown again, the pilot's drawing (the last setStochastic request) comes back.
     */
    setSplatVisible(on: boolean): void {
        const was = this.splatHidden;
        this.splatHidden = !on;
        if (this.splat) this.splat.enabled = on;
        if (was !== this.splatHidden) this.setStochastic(this.wantStochastic);
    }

    get splatVisible(): boolean {
        return !this.splatHidden && !!this.splat?.enabled;
    }

    /** Upper bound of splats drawn per frame, in millions (the quality governor moves it). */
    setSplatBudgetMillions(m: number): void {
        this.app.scene.gsplat.splatBudget = Math.round(m * 1_000_000);
    }

    /** The splat budget the engine has now, millions. */
    get splatBudgetMillions(): number {
        return this.app.scene.gsplat.splatBudget / 1_000_000;
    }

    /**
     * The stochastic drawing on or off (drawing.ts resolveDrawing decides; accum-policy.ts planStochastic picks the code).
     * No sorting, each splat kept per pixel with the probability of its opacity, opaque blending, depth writes. Only a
     * GPU-sort renderer (WebGPU) has it; elsewhere it stays off. On: the accumulating SuperSplat renderer (accum.ts: its
     * temporal history averages the noise away) wherever this engine and device can run it, else the engine's own dither
     * (app.scene.gsplat.stochastic, v0.10). Off: the engine's sorted drawing (the accumulating renderer hands the splats
     * back). Returns whether a stochastic drawing is now on.
     */
    setStochastic(on: boolean): boolean {
        this.wantStochastic = on;
        // fisheye runs the engine's sorted drawing: neither the accumulating renderer nor the dither distorts the projection
        const eff = on && this.fisheyeValue <= 0;
        const g = this.app.scene.gsplat;
        const gpuSort = this.currentRenderer === GSPLAT_RENDERER_RASTER_GPU_SORT;
        const failed = this.accum?.failed != null;
        const wantsAccum = eff && gpuSort && this.stochasticImpl === 'accum' && !failed && !this.splatHidden;
        const missing = wantsAccum ? this.accumMissing() : [];
        const r = applyStochastic({ on: eff, gpuSort, impl: this.stochasticImpl, missing, failed, hold: this.accumHeld, hidden: this.splatHidden }, () => this.accumDrawing(), this.accum, g);
        this.plan = r.plan;
        return r.on;
    }

    /** A stochastic drawing is on now: the accumulating renderer's or the engine's own. */
    get stochastic(): boolean {
        return this.accum?.active === true || this.app.scene.gsplat.stochastic === true;
    }

    /** What draws the scan now (the test hook, F3): live, so a renderer that failed in a frame is seen as it is. */
    get drawn(): 'sorted' | 'engine' | 'accum' {
        return this.accum?.active ? 'accum' : this.app.scene.gsplat.stochastic === true ? 'engine' : 'sorted';
    }

    /** The accumulating renderer's adapter, for the benches (null until stochastic was first wanted). */
    get accumulating(): AccumDrawing | null {
        return this.accum;
    }

    /** What the accumulating renderer reports (null before it was first wanted). */
    accumStats(): AccumStats | null {
        return this.accum ? this.accum.stats() : null;
    }

    /** The engine members the accumulating renderer needs that are missing here (empty: it can run). */
    accumMissing(): string[] {
        return accumMissing(this.app, this.camera.camera, this.app.scene.gsplat.splatBudget);
    }

    private accumDrawing(): AccumDrawing {
        if (!this.accum) {
            const layer = worldLayer(this.app);
            if (!layer || !this.camera.camera) throw new Error('accumulating drawing needs the camera and the World layer');
            this.accum = new AccumDrawing({
                app: this.app, camera: this.camera.camera, layer, variant: this.accumVariant,
                // it threw inside a frame and handed the splats back: put the engine's own dither where the pilot asked for stochastic
                onFail: () => { queueMicrotask(() => { if (!this.destroyed && this.wantStochastic) this.setStochastic(true); }); }
            });
        }
        return this.accum;
    }

    /** Camera at the body pose, tilted up by the FPV camera uptilt. Quaternion (w, x, y, z). */
    setPose(px: number, py: number, pz: number, qw: number, qx: number, qy: number, qz: number, uptiltDeg: number): void {
        this.tmpQ.set(qx, qy, qz, qw);
        this.tiltQ.setFromEulerAngles(uptiltDeg, 0, 0);
        this.tmpQ.mul(this.tiltQ);
        this.camera.setPosition(px, py, pz);
        this.camera.setRotation(this.tmpQ);
        if ((this.sceneIntro.cameraProgress !== null && !this.introCameraRelinquished) || this.introHandoffStartedAt !== null) {
            this.introBaseRotation.copy(this.tmpQ);
            this.applySceneIntroCamera();
        }
    }

    start(): void {
        this.app.start();
    }

    // ---- latency guard: measure rAF -> presentation, skip out of Chrome's slow state ----

    /**
     * Start measuring rAF -> presentation (the HUD shows it) and, with `recover`, skipping frames
     * to leave Chrome's slow compositor state. The first measurement is taken at the next frame.
     * Needs Element Timing (Chromium); elsewhere nothing is measured and nothing is skipped.
     */
    startLatencyGuard(recover: boolean): void {
        const types = typeof PerformanceObserver !== 'undefined' ? PerformanceObserver.supportedEntryTypes ?? [] : [];
        const g = this.latencyGuard;
        g.recover = recover;
        g.active = types.includes('element');
        g.trigger(performance.now());
    }

    /**
     * Hold the engine loop for `ms`: no rAF until then. Chrome leaves its slow state only when
     * BeginFrames pass with no main frame pending. The flight model catches up on the next frame
     * (SimClock), so only one picture is shown longer.
     */
    skipFrames(ms: number): boolean {
        const app = this.app;
        if (!app.frameRequestId || this.skipTimer || this.destroyed) return false;
        cancelAnimationFrame(app.frameRequestId);
        app.frameRequestId = null;
        this.skipPending = true;
        this.skipTimer = window.setTimeout(() => {
            this.skipTimer = 0;
            if (!this.destroyed && !app.frameRequestId) app.requestAnimationFrame();
        }, ms);
        return true;
    }

    /** Display period, measured delay and the stick -> screen estimate, for the HUD. */
    latencyStats(): LatencyStats {
        const g = this.latencyGuard;
        const sd = this.submitToDoneMs();
        const P = g.period.ms;
        return { periodMs: P, rafToPresentMs: g.rafToPresentMs, submitToDoneMs: sd, inputToScreenMs: Number.isFinite(P) ? inputToScreenMs(P, g.rafToPresentMs, sd) : NaN, skips: g.skips };
    }

    /** median submit -> GPU done of the last 30 frames, ms (NaN on WebGL2) */
    private submitToDoneMs(): number {
        const d = [...this.submitDone].sort((x, y) => x - y);
        return d.length ? d[d.length >> 1] : NaN;
    }

    /** Before the engine draws: keep the fisheye lens on the camera and hand its projection to the 3D objects. */
    private onObjectsPrerender = (): void => {
        this.applyLens();
        const comp = this.camera.camera;
        if (comp) this.objects.syncFisheye(this.fisheyeValue, comp);
    };

    /** Prepare a non-blocking presentation while the loading card still covers the view. */
    prepareSceneIntro(): void {
        this.cancelSceneIntro();
        this.sceneIntro.prepare(this.splat, this.camera);
        this.skyIntro.update(this.app.scene, this.sceneIntro.progress, this.sceneIntro.direction);
        if (this.sceneIntro.cameraProgress === null) return;
        this.introCameraRelinquished = false;
        this.introBaseRotation.copy(this.camera.getRotation());
        this.introBaseRotation.transformVector(this.introForward, this.introDirection);
        this.introStartYaw = Math.atan2(-this.introDirection.x, -this.introDirection.z) * 180 / Math.PI;
        this.applySceneIntroCamera();
    }

    // Start only after the loading card and any initial controls wizard have left.
    playSceneIntro(): void {
        if (this.sceneIntro.cameraProgress === null || this.sceneIntro.isPlaying) return;
        this.sceneIntro.play();
        this.introEpoch++;
        const input = new AbortController();
        this.introInput = input;
        const cancel = (): void => this.relinquishSceneIntroCamera();
        const options = { capture: true, passive: true, signal: input.signal };
        // Observe, never consume, valid player gestures: the normal controls still receive them.
        window.addEventListener('keydown', cancel, options);
        window.addEventListener('pointerdown', cancel, options);
        window.addEventListener('touchstart', cancel, options);
        window.addEventListener('wheel', cancel, options);
        window.addEventListener('pointermove', (event: PointerEvent) => {
            if (event.buttons || document.pointerLockElement) cancel();
        }, options);
    }

    get sceneIntroProgress(): number | null { return this.sceneIntro.progress; }
    get sceneIntroPlaying(): boolean { return this.sceneIntro.isPlaying; }
    get sceneIntroEpoch(): number { return this.introEpoch; }
    get sceneIntroCameraActive(): boolean { return this.sceneIntro.isPlaying && !this.introCameraRelinquished; }

    /** Full cleanup for scene unload/destruction (not ordinary input). */
    cancelSceneIntro(): void {
        this.sceneIntro.stop();
        this.skyIntro.stop();
        this.relinquishSceneIntroCamera(true);
    }

    /** Player control is immediate. Only the existing render-camera offset decays briefly,
     * so the current view does not snap back to the normal FPV pitch. The reveal keeps running. */
    relinquishSceneIntroCamera(immediate = false, duration = 240): void {
        this.introCameraRelinquished = true;
        this.introInput?.abort();
        this.introInput = null;
        if (immediate || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            if (this.introCameraApplied || this.introHandoffStartedAt !== null) this.camera.setRotation(this.introBaseRotation);
            this.introCameraApplied = false;
            this.introHandoffStartedAt = null;
            return;
        }
        if (this.introCameraApplied) {
            this.introHandoffRotation.copy(this.introBaseRotation).invert().mul(this.introViewRotation);
            this.introHandoffStartedAt = performance.now();
            this.introHandoffDuration = duration;
            this.introCameraApplied = false;
        }
    }

    /** The display yaw is a one-way pan toward the normal heading; absolute pitch starts down
     * at -20 degrees and rises to +10. Only a render rotation, never a simulated pose. */
    private applySceneIntroCamera(): void {
        if (this.introHandoffStartedAt !== null) {
            const t = Math.min(1, Math.max(0, (performance.now() - this.introHandoffStartedAt) / this.introHandoffDuration));
            const eased = t * t * (3 - 2 * t);
            this.introDeltaRotation.slerp(this.introHandoffRotation, this.introIdentityRotation, eased);
            this.introViewRotation.copy(this.introBaseRotation).mul(this.introDeltaRotation);
            this.camera.setRotation(this.introViewRotation);
            if (t >= 1) this.introHandoffStartedAt = null;
            return;
        }
        const t = this.sceneIntro.cameraProgress;
        if (this.introCameraRelinquished) return;
        if (t === null) {
            // The scan has completed. Ease the render-only +10 degree pitch into the normal
            // FPV tilt over half a second instead of abruptly returning to the body pose.
            this.relinquishSceneIntroCamera(false, 500);
            return;
        }
        const { yaw, pitch } = sceneIntroCameraAngles(t);
        this.introViewRotation.setFromEulerAngles(pitch, this.introStartYaw + yaw, 0);
        this.camera.setRotation(this.introViewRotation);
        this.introCameraApplied = true;
    }

    private onFrameUpdate = (): void => {
        this.frameNumber++;
        this.sceneIntro.tick(performance.now());
        this.skyIntro.update(this.app.scene, this.sceneIntro.progress, this.sceneIntro.direction);
        this.applySceneIntroCamera();
        this.frameAfterSkip = this.skipPending;
        this.skipPending = false;
        // inside the rAF callback the document timeline's time is this frame's rAF timestamp
        const ct = document.timeline?.currentTime;
        const t = typeof ct === 'number' ? ct : performance.now();
        // the streamed files that failed or hang: four looks a second are enough for pauses of 0.5 s and more
        if (t - this.keeperAt >= 250) { this.keeperAt = t; this.keeper.tick(t, this.streamLoader()); }
        const a = this.latencyGuard.onFrame(t, performance.now());
        if (a?.kind === 'measure') this.measurePresentation(t);
        // the engine recomputes the projection matrix when the canvas or camera changes: keep the fisheye lens on it
        this.applyLens();
    };

    /**
     * A tiny text node inserted in this rAF is committed in the same main frame as the canvas, and
     * Element Timing reports that frame's presentation time: rAF -> presentation without input
     * events. It sits under the canvas: painted, so it is reported, but never seen.
     */
    private measurePresentation(raf: number): void {
        if (!this.latObserver) {
            this.latObserver = new PerformanceObserver((list) => {
                for (const e of list.getEntries()) {
                    const p = this.latProbe;
                    const el = e as PerformanceEntry & { identifier?: string; renderTime?: number };
                    if (!p || el.identifier !== p.id) continue;
                    this.latProbe = null;
                    p.node.remove();
                    const a = this.latencyGuard.onSample(performance.now(), (el.renderTime || NaN) - p.raf, this.submitToDoneMs());
                    if (a?.kind === 'skip') this.skipFrames(a.ms);
                }
            });
            this.latObserver.observe({ type: 'element', buffered: false });
        }
        this.latProbe?.node.remove(); // an earlier one never reported (tab hidden): replaced
        const id = `gsfpv-lat-${++this.latSeq}`;
        const n = document.createElement('span');
        n.setAttribute('elementtiming', id);
        n.setAttribute('aria-hidden', 'true');
        n.textContent = 'x';
        const s = n.style;
        s.position = 'fixed';
        s.left = '0';
        s.top = '0';
        s.zIndex = '-1';
        s.font = '4px/4px monospace';
        s.color = '#fff';
        s.pointerEvents = 'none';
        document.body.append(n);
        this.latProbe = { id, raf, node: n };
    }

    /**
     * After the flight model and the scene moved, before drawing: hold this frame when the GPU has
     * not finished maxFramesInFlight frames (see there). Never while a recording or the video export
     * runs (the guard's holdSkips: every slot of the file wants a picture), and never for a frame
     * that is owed (renderOnce). A frame unfinished for HOLD_MAX_MS is not waited for any longer: a
     * lost promise must not stop the picture.
     */
    private onFrameRender = (): void => {
        const app = this.app;
        const cap = this.maxFramesInFlight;
        const f = this.inFlight;
        const hold = cap > 0 && f.length >= cap && !this.latencyGuard.holdSkips && performance.now() - f[0] < HOLD_MAX_MS;
        app.autoRender = !hold;
        this.drawing = !hold || app.renderNextFrame;
        if (!this.drawing) this.framesHeld++;
    };

    /** submit -> GPU done of each drawn frame: a queue behind another GPU user shows up here first. */
    private onFrameEnd = (): void => {
        const q = this.gpuQueue;
        if (!q || !this.drawing) return;
        const t0 = performance.now();
        const f = this.inFlight;
        f.push(t0);
        // the queue finishes work in submission order: the oldest entry is the one done
        q.onSubmittedWorkDone().then(() => {
            f.shift();
            this.submitDone.push(performance.now() - t0);
            if (this.submitDone.length > 30) this.submitDone.shift();
        }, () => { f.shift(); /* device lost: no number */ });
    };

    private onVisibility = (): void => {
        // back from another tab or window: switching is a main-thread hitch of its own
        if (document.visibilityState === 'visible') this.latencyGuard.trigger(performance.now());
    };

    // ---- latency marker: 16x16 CSS px in the top-left corner, drawn in the same frame ----
    // Four 8x8 px cells, black or white, encode (id mod 16). Black and white survive any tone
    // mapping or colour management, so the capture side decodes bits instead of colours.
    private markerCells: Entity[] = [];
    private markerWhite: StandardMaterial | null = null;
    private markerBlack: StandardMaterial | null = null;

    private initMarker(): void {
        const mk = (rgb: number) => {
            const m = new StandardMaterial();
            m.useLighting = false;
            m.diffuse = new Color(0, 0, 0);
            m.emissive = new Color(rgb, rgb, rgb);
            m.depthTest = false;
            m.depthWrite = false;
            m.useTonemap = false;
            m.update();
            return m;
        };
        this.markerWhite = mk(1);
        this.markerBlack = mk(0);
        // the Immediate layer is drawn after everything else, including the gsplat pass
        const uiLayer = this.app.scene.layers.getLayerByName('Immediate');
        for (let i = 0; i < 4; i++) {
            const e = new Entity(`lat-marker-${i}`, this.app);
            e.addComponent('render', { type: 'plane', material: this.markerBlack, castShadows: false, layers: uiLayer ? [uiLayer.id] : undefined });
            this.camera.addChild(e);
            this.markerCells.push(e);
        }
        this.app.on('update', () => this.placeMarker());
        this.setMarker(0);
    }

    private placeMarker(): void {
        const cam = this.camera.camera;
        if (!cam || this.markerCells.length === 0) return;
        const d = 0.05; // metres in front of the lens (> near clip)
        const aspect = this.lastSize.w / Math.max(1, this.lastSize.h);
        // horizontal FOV is configured, derive the vertical half-extent
        const halfW = d * Math.tan((cam.fov * Math.PI) / 360);
        const halfH = halfW / aspect;
        const cssH = Math.max(1, this.canvas.clientHeight);
        const cell = (8 / cssH) * 2 * halfH; // 8 CSS px in world units at distance d
        for (let i = 0; i < 4; i++) {
            const cx = i % 2, cy = i >> 1;
            const e = this.markerCells[i];
            e.setLocalPosition(-halfW + cell * (cx + 0.5), halfH - cell * (cy + 0.5), -d);
            e.setLocalEulerAngles(90, 0, 0);
            e.setLocalScale(cell, 1, cell);
        }
    }

    /** Bit k of (id mod 16) -> cell k white. Cell order: top-left, top-right, bottom-left, bottom-right. */
    setMarker(id: number): void {
        this.markerId = id;
        const v = ((id % 16) + 16) % 16;
        for (let i = 0; i < this.markerCells.length; i++) {
            const r = this.markerCells[i].render;
            if (r) r.material = ((v >> i) & 1) ? this.markerWhite! : this.markerBlack!;
        }
    }

    get marker(): number {
        return this.markerId;
    }

    // ---- simple debris visuals (the physics lives in packages/crash) ----
    addBox(sx: number, sy: number, sz: number, rgb: [number, number, number]): Entity {
        const m = new StandardMaterial();
        m.diffuse = new Color(rgb[0], rgb[1], rgb[2]);
        m.update();
        const e = new Entity('debris-piece', this.app);
        e.addComponent('render', { type: 'box', material: m, castShadows: false });
        e.setLocalScale(sx, sy, sz);
        this.debrisRoot.addChild(e);
        return e;
    }

    clearDebris(): void {
        for (const c of [...this.debrisRoot.children]) c.destroy();
    }

    /** A simple visible craft (only shown after a crash): body plate + four ducts. */
    createCraftModel(ductOffset: number, ductRadius: number): Entity {
        const root = new Entity('craft-model', this.app);
        const mat = (rgb: [number, number, number]) => {
            const m = new StandardMaterial();
            m.diffuse = new Color(rgb[0], rgb[1], rgb[2]);
            m.update();
            return m;
        };
        const body = new Entity('craft-body', this.app);
        body.addComponent('render', { type: 'box', material: mat([0.12, 0.12, 0.14]), castShadows: false });
        body.setLocalScale(ductOffset * 1.6, ductRadius * 0.45, ductOffset * 1.9);
        root.addChild(body);
        for (const [dx, dz] of [[ductOffset, ductOffset], [ductOffset, -ductOffset], [-ductOffset, ductOffset], [-ductOffset, -ductOffset]]) {
            const d = new Entity('craft-duct', this.app);
            d.addComponent('render', { type: 'cylinder', material: mat([0.85, 0.25, 0.12]), castShadows: false });
            d.setLocalPosition(dx, 0, dz);
            d.setLocalScale(ductRadius * 2, ductRadius * 0.7, ductRadius * 2);
            root.addChild(d);
        }
        this.debrisRoot.addChild(root);
        return root;
    }

    setEntityPose(e: Entity, px: number, py: number, pz: number, qw: number, qx: number, qy: number, qz: number): void {
        e.setPosition(px, py, pz);
        this.tmpQ.set(qx, qy, qz, qw);
        e.setRotation(this.tmpQ);
    }

    /** Third-person camera (crash view): at `pos`, looking at `target`. */
    setCameraLookAt(px: number, py: number, pz: number, tx: number, ty: number, tz: number): void {
        // An explicit camera mode/override always wins over an actively playing presentation.
        if (this.sceneIntro.isPlaying || this.introHandoffStartedAt !== null) this.relinquishSceneIntroCamera(true);
        this.camera.setPosition(px, py, pz);
        this.camera.lookAt(tx, ty, tz);
    }

    destroy(): void {
        this.cancelSceneIntro();
        this.destroyed = true;
        this.latencyGuard.active = false;
        clearTimeout(this.skipTimer);
        this.latObserver?.disconnect();
        this.latProbe?.node.remove();
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.ro.disconnect();
        this.accum?.destroy();
        this.accum = null;
        this.skyboxTexture?.destroy();
        this.skyboxTexture = null;
        this.objects.destroy();
        this.viewLod.dispose();
        this.app.destroy();
    }
}

export { Vec3, Quat };
