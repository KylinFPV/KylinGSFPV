// Before a flight: what the browser cannot do (WebGPU, WebHID), the page's preferences store
// (app/prefs.ts: opened once, the v0.2 keys migrated at the first v0.3 boot), the first-visit
// warning, the scene from the link or the scene picker; a scan that fails to load comes back to the
// picker with its error.
import { flyQueryString, parseSceneLink, parseZtxId, resolveZtxSog, fetchZtxSog, ZtxError, parseSharedSettings, sceneRender, stripSharedParams, writeSceneQuery } from '@gsfpv/scenes';
import type { SceneCamera } from '@gsfpv/scenes';
import { sceneRequests, selectScene } from '../scene-session.js';
import { ScenePicker, loadCatalog } from '../ui/scenes';
import { LoadingScreen } from '../ui/loading';
import type { LoadStage } from '../session';
import type { PickSource } from '../ui/picker-tabs';
import { warningModal } from '../ui/panels';
import { t, locale, sonicLocale } from '../i18n';
import { setSonicEntry, setSonicInstaller } from '../sonic/entry-state';
import { sonicUnavailable } from '../sonic/unavailable';
import { banner, beacon, hasHid, hasWebGPU, q } from './env';
import { hook } from './test-hook';
import { fly } from './flight';
import { linkSettings, mirrorWarned, openPagePrefs, prefsHook } from './prefs';
import { applyShared, beginSharedVisit } from './shared-visit';
import { TF_PARAM, applySharedTransform } from '../share/shared-transform';
import { openSettingsLink, storageBanner } from './builtin/settings';
import { graphicsOnStart } from './builtin/gpu-hint';
import { useStoreLibrary } from './scene-host';
import { LocalSceneError, prepareLocalScene } from '../local-scene';
import type { PreparedLocalScene } from '../local-scene';
import { initCsignDecoder, decodeCsign } from '../zhitianxia-decoder';
import { pageRender, setDrawingDefaults } from './drawing';
import { startAnalytics } from './analytics';
import { openFirst } from '../rooms/link';

/**
 * External fork setting: `default-scene.json` next to the page (apps/fly/public) names the scan a bare
 * /fly/ visit opens (a SuperSplat link or id); null when the file is missing/empty/invalid, then the picker shows.
 */
async function loadDefaultScene(): Promise<string | null> {
    try {
        const r = await fetch(`${import.meta.env.BASE_URL}default-scene.json`, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return null;
        const doc = (await r.json()) as { defaultScene?: unknown };
        const raw = typeof doc.defaultScene === 'string' ? doc.defaultScene.trim() : '';
        return raw && parseSceneLink(raw) ? raw : null;
    } catch {
        return null;
    }
}

export async function boot(ui: HTMLElement, canvas: HTMLCanvasElement): Promise<void> {
    if (!hasWebGPU) banner(ui, t('banner.noWebgpu'), 'no-webgpu');
    else if (!hasHid) banner(ui, t('banner.noHid'), 'no-hid');
    // the owner's published catalogue (/api/catalog), else the release's static list
    const catalog = await loadCatalog();
    const showcase = catalog.scenes;
    // v0.10 lane R: the owner's drawing defaults (the device presets of the admin's Drawing tab), before any scene opens
    setDrawingDefaults(catalog.drawing);
    // the curated scans are the store's per-scan defaults (the walls switch), so it opens after them
    // `defaults`: the owner's size for scenes the picker does not list (hidden), so a link to one opens at it too
    const prefs = openPagePrefs(showcase, q.toString(), { defaults: catalog.defaults });
    hook.prefs = prefsHook(prefs);
    // E.1: history, favourites and the filter live in the store from here on (the picker reads them)
    useStoreLibrary(prefs);
    // W2-1: blocked storage says so once (A.5); the catalogue's ?open=settings opens over the picker
    storageBanner(ui, prefs);
    // Fly by Sound (v0.12): ?sonic=start or ?sonic=<lesson id> opens the accessible start screen instead of the scene picker
    // and the first-visit modal; a lesson chosen there launches the flight on its world (sonic/start.ts). All of it is loaded
    // here and only here (v12-int step 4): the start screen, the engine and the sound package in one chunk, the mode in another,
    // fetched while the pilot reads the screen and awaited when a lesson starts. A page without ?sonic= loads neither.
    const sonicParam = q.get('sonic');
    if (sonicParam !== null) {
        let lazy: typeof import('../sonic/lazy-start');
        try {
            lazy = await import('../sonic/lazy-start');
        } catch (e) {
            // not a silent page: the line of a lesson that did not open, shown, said where a voice may speak, and "Try again"
            console.warn('fly by sound: the start screen did not load', e);
            sonicUnavailable();
            return;
        }
        const mode = lazy.loadMode;
        lazy.startSonic({
            prefs,
            locale: sonicLocale(locale),
            raw: sonicParam,
            // the rest of a shared lesson link (@gsfpv/scenes sonic-link.ts: its scene and sound settings), read by the lazy chunk
            query: q,
            // the mode's chunk; one that does not load is a lesson that did not open (said and shown by the start screen)
            prepare: async () => {
                setSonicInstaller(await mode());
            },
            launch: async (r) => {
                setSonicEntry({ setup: r.setup, lessonId: r.lessonId, world: r.world, free: r.free ?? null, freeOf: r.freeOf, screen: r.screen });
                const id = r.world ? r.world.builtin.scene.id : r.sceneId ?? '';
                await fly(ui, canvas, { id }, showcase, prefs, (code, msg) => {
                    hook.errorCode = code;
                    throw new Error(msg || code);
                }, catalog.collections, r.world ? { world: r.world.builtin } : {});
            }
        });
        void mode().catch(() => undefined);
        return;
    }
    const requests = sceneRequests();
    let picker: ScenePicker | null = null;
    let providerLoad: { screen: LoadingScreen; controller: AbortController } | null = null;

    function clearProviderLoading(): void {
        if (!providerLoad) return;
        providerLoad.controller.abort();
        providerLoad.screen.remove();
        providerLoad = null;
    }

    function showPicker(errorCode: string | null, msg?: string): void {
        clearProviderLoading();
        picker?.remove();
        picker = new ScenePicker(ui, showcase, catalog.collections);
        picker.onPick = (raw, src) => go(raw, src);
        picker.onLocal = (files, name) => { void goLocal(files, name); };
        // lane gpu-select: what the browser draws on, under the title, with the way out when a faster card sits unused
        graphicsOnStart(picker.root);
        if (errorCode) picker.showError(errorCode, msg);
        hook.status = 'picker';
        hook.loading = undefined;
        hook.errorCode = errorCode ?? undefined;
    }

    /**
     * Open a scene from a pasted text, a card or the page's link. `page`: the text is the page's own
     * ?scene=, so the page's ?budget= and ?stochastic count for it too (over the pasted link's own);
     * the address becomes the deep link /fly/?scene=<id>&budget=<M>&stochastic (v0.7 lane R).
     */
    /** Open a local folder or .sog/.ply file picked in the browser: no URL carries it, so it is not put in the address. */
    async function goLocal(files: File[], name: string, opts?: { ztxId: string; rotation?: readonly [number, number, number]; camera?: SceneCamera | null }, current = requests.begin()): Promise<void> {
        // A local choice supersedes any earlier provider download. An incoming ZTX file keeps
        // its provider loading card until preparation ends and the engine's own card takes over.
        if (!opts) clearProviderLoading();
        let local: PreparedLocalScene;
        try {
            local = await prepareLocalScene(files, name, opts?.ztxId, current);
            if (!current()) { local.release(); return; }
        } catch (e) {
            if (!current()) return;
            const code = e instanceof LocalSceneError ? e.code : 'generic';
            hook.errorCode = code;
            showPicker(code, String((e as Error)?.message ?? e));
            return;
        }
        // the file's own model rotation (a Zhitianxia model's modelRotate): the renderer's default flip is not its orientation
        if (opts?.rotation) local.scene = { ...local.scene, rotation: opts.rotation };
        // its own default camera: the scan starts where the provider opens it (findSpawn), not at the fixed (0, 1.5, 0)
        if (opts?.camera) local.scene = { ...local.scene, camera: opts.camera };
        const u = new URL(location.href);
        selectScene(u.searchParams, opts ? 'ztx' : 'local', opts?.ztxId);
        u.searchParams.delete('home');
        u.searchParams.delete('budget');
        u.searchParams.delete('stochastic');
        u.search = flyQueryString(u.searchParams);
        history.replaceState(null, '', u);
        clearProviderLoading();
        picker?.remove();
        picker = null;
        void fly(ui, canvas, { id: local.scene.id }, showcase, prefs, (code, msg) => showPicker(code, msg), catalog.collections, { local });
    }

    /** Open a Zhitianxia model by id: download its SOG through the local csign decoder, then fly it as a local scene. */
    async function goZtx(id: string): Promise<void> {
        const current = requests.begin();
        clearProviderLoading();
        picker?.remove();
        picker = null;
        const controller = new AbortController();
        const cancel = (): void => {
            if (!current()) return;
            requests.begin();
            showPicker(null);
            hook.loading = undefined;
        };
        const screen = new LoadingScreen(ui, {
            sceneId: `local-zhitianxia_${id}`,
            title: `${t('scenes.ztx.title')} · ${id}`,
            compact: true,
            onCancel: cancel,
            onBack: cancel,
            onRetry: () => { if (current()) void goZtx(id); }
        });
        screen.root.dataset.provider = 'ztx';
        providerLoad = { screen, controller };
        hook.status = 'loading';
        hook.errorCode = undefined;
        const startedAt = performance.now();
        // No fabricated transfer percentage: the provider returns a complete file, so the bar
        // sweeps until real bytes are available and preparation transitions to the engine card.
        const report = (stage: LoadStage, bytes = 0): void => {
            if (!current()) return;
            const exact = bytes > 0;
            screen.update({
                stage, loaded: bytes, total: bytes, exact, fraction: exact ? 1 : 0,
                scan: { loaded: bytes, total: bytes, exact, done: exact }, walls: null,
                lastByteAt: exact ? performance.now() : 0, failed: 0, partial: false,
                view: null, reveal: null, revealInMs: null, canFlyNow: false, version: null
            });
            hook.loading = { stage, loaded: bytes, total: bytes, exact, fraction: exact ? 1 : 0,
                elapsedMs: performance.now() - startedAt };
        };
        report('connect');
        try {
            await initCsignDecoder();
            if (!current()) return;
            const info = await resolveZtxSog(id, {
                decodeCsign,
                fetchFn: (url, init) => fetch(url, { ...init, signal: controller.signal })
            });
            if (!current()) return;
            report('download');
            const bytes = await fetchZtxSog(info, { signal: controller.signal });
            if (!current()) return;
            report('prepare', bytes.byteLength);
            const file = new File([bytes], info.filename, { type: 'application/octet-stream' });
            await goLocal([file], `${info.name} (Zhitianxia)`, { ztxId: id, rotation: info.rotation, camera: info.camera }, current);
        } catch (e) {
            if (!current()) return;
            hook.loading = undefined;
            hook.errorCode = 'generic';
            showPicker('generic', String((e as Error)?.message ?? e));
        }
    }

    function go(raw: string, source: PickSource, page = false): void {
        const link = parseSceneLink(raw);
        if (!link) {
            const ztxId = parseZtxId(raw);
            if (ztxId) { void goZtx(ztxId); return; }
            requests.begin();
            hook.errorCode = 'invalid-link';
            showPicker('invalid-link');
            return;
        }
        requests.begin(); // invalidate any earlier local or provider request
        clearProviderLoading();
        const render = page ? sceneRender(pageRender, link.render) : link.render;
        const u = new URL(location.href);
        u.searchParams.delete('home');
        selectScene(u.searchParams, 'supersplat', link.id);
        writeSceneQuery(u.searchParams, link.id, render);
        // v0.9 item 15: the settings of a shared link belong to the page's own scene and to this visit: they go into the
        // store's visit layer before the flight reads it (the chip offers Keep / Reset); a scene picked or pasted here has
        // none, and the address loses the previous link's, so a reload cannot hand them to another scene
        // lane m87-share: a share's `tf=` puts the sender's whole scene placement (scale and offset) over the size
        if (page) beginSharedVisit(link.id, applySharedTransform(prefs, link.id, q.get(TF_PARAM), applyShared(prefs, link.id, parseSharedSettings(q), linkSettings())));
        else stripSharedParams(u.searchParams);
        u.search = flyQueryString(u.searchParams);
        history.replaceState(null, '', u);
        beacon('scene_open', { source }, { scene_id: link.id });
        picker?.remove();
        void fly(ui, canvas, render ? { id: link.id, render } : { id: link.id }, showcase, prefs, (code, msg) => showPicker(code, msg), catalog.collections);
    }

    let first = true;
    try { first = localStorage.getItem('gsfpv.warned') !== '1'; } catch { first = true; }
    const sceneParam = q.get('scene');
    const picked = (): void => {
        showPicker(null);
        openSettingsLink(ui, prefs);
    };
    // lane rooms-public: a room link without ?scene= asks the room for its scan first, with a short line while it waits (said by a
    // screen reader: a status region put on the page empty, then filled); no room, the picker (rooms/link.ts openFirst)
    let wait: HTMLElement | null = null;
    const waiting = (on: boolean): void => {
        wait?.remove();
        wait = null;
        if (!on) return;
        const el = document.createElement('p');
        el.className = 'rooms-wait muted';
        el.setAttribute('role', 'status');
        ui.append(el);
        wait = el;
        setTimeout(() => { if (wait === el) el.textContent = t('rooms.link.wait'); }, 0);
    };
    const start = (): void => {
        const open = (): void => {
            void openFirst(sceneParam, q.get('room'), { go: (raw) => go(raw, 'paste', true), picker: picked, waiting });
        };
        // ?ztx=<id> deep link: open a Zhitianxia model directly
        const ztxParam = q.get('ztx');
        if (ztxParam) {
            const zid = parseZtxId(ztxParam);
            if (zid) void goZtx(zid);
            else { hook.errorCode = 'invalid-link'; showPicker('invalid-link'); }
            return;
        }
        // a bare /fly/ (no scene, no room) opens the scan named by public/default-scene.json (external config), else the picker;
        // ?home=1 (the pause menu's "Back to home") always shows the picker, not the configured default scan
        if (!sceneParam && !q.get('room') && !q.get('home')) {
            void loadDefaultScene().then((raw) => { if (raw) go(raw, 'paste', true); else open(); });
            return;
        }
        open();
    };
    // GA4 (app/analytics.ts) before the first scene opens, so its scene_open is counted too. gtag.js loads
    // asynchronously: start() below rewrites ?scene= in this same task, before the tag can read the address,
    // so the config's page_view names the settled deep link and the rewrite is no second page view.
    startAnalytics(!!q.get('simradio') || q.get('lat') === '1' || q.get('nowarn') === '1');
    if (first && !q.get('simradio') && q.get('lat') !== '1' && q.get('nowarn') !== '1') {
        // the answer is the menu level (packages/prefs/src/defs/menu.ts): stored before the first scene opens
        warningModal(ui, (level) => { try { localStorage.setItem('gsfpv.warned', '1'); } catch { /* ignore */ } mirrorWarned(prefs); prefs.set('ui.menuLevel', level); start(); });
    } else start();
}
