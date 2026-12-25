// Fly by Sound, the flight side (v0.12, lane v12-flight, docs/wip/v12-plan.md section 4.2): the mode in the page
// (sonic/mode.ts: the prefs' session layer, the lesson pilot for every source, the bridge's samples and events on
// the bus, R short and long, N, [ ] locked, touches), the sound engine in it (sonic/entry.ts: the one AudioContext
// made by the start screen's Start button, the engine, the captions, the pilot's sound settings) and the lessons that
// run in it (sonic/lessons.ts: the host of the sound package's lesson runner). One SonicMode per page, off until a lesson
// enters it.
//
// Loaded only on a page entered through ?sonic= (v12-int step 4): the feature app/builtin/sonic-flight.ts is a shim in the
// main chunk that calls installSonicFlight() when the page has an entry, and boot.ts loads this module (import(), see
// sonic/lazy-start.ts) when the pilot starts a lesson, before the flight is made. A page without ?sonic= never downloads
// this module, the lessons, the start screen or the sound package.
//
// Keys the mode takes: R short and long, N, B, Z and [ ] (mode.ts: N the next step, B the step before, Z the step's task again,
// each through the lesson runner and recorded for the replay, v0.13 W5); the digits answer a question asked (0 skips it), I says
// where the pilot is (and, through the page's status board, app/sonic-status.ts, what the recorder adds), G says "What is this sound?" (sound-tour.ts;
// the sounds heard now, each named and played alone); T and U belong to the recorder (lane v12-feedback, feature sonic-session). The pause menu
// gains "Fly by Sound: lessons and settings", the start screen over the flight. T U I Z G exist only on this page (keymap `when:
// 'sonic'`, v12-optin). Keys of every page do the mode's own thing here: L copies a link that opens this lesson in the mode, instead
// of the share panel's picture (so do the top bar's and the pause menu's Share: ctx.sonicShare, review R3), K says the keys
// (v12-optin, mode-keys.ts), and in a lesson N and B are the lesson's (the scene rotation's and the feedback form's elsewhere; the
// key list says so, and the pause menu keeps the feedback form).
import { bindingOf } from '@gsfpv/prefs';
import { S, attitude } from '@gsfpv/sim-core';
import { DICTS, SCAN_FREE_ID, SPEECH_END_KEY, createSceneSampler, createTranslator } from '@shramko/sonic-fpv';
import { estimateSpeechS } from '@shramko/sonic-fpv/audio';
import type { AnalyticWorldInfo, FlightSample, LessonDef, LessonWorldRef, SessionEvent, SonicWorld, SpeechLine, TrackFile } from '@shramko/sonic-fpv';
import { FlightSession } from '../session';
import { copyText } from '../share/clipboard';
import { KeyHelp, keyHelpLines, shareLesson, soundPlace } from './mode-keys';
import { courseOfFlight, flightLink, shareNoteKey } from '../share/flight-link';
import { keyHintsOn } from './key-hints';
import { KeyNames } from './key-names';
import { ProgressPanel, followProgress, progressNow } from './progress-panel';
import { DomLessonMenuView, LessonMenu, goHome, homeKey, pauseKey, runItem } from './lesson-menu';
import type { HomePage, LessonMenuItem } from './lesson-menu';
import { SoundGap } from './sound-gap';
import { introKey } from './in-place-model';
import { engineDicts } from './host-lines';
import { openLinkPanel } from './link-panel';
import type { SessionOptions } from '../session';
import { dialogOpen, typing } from '../devices/keyboard';
import type { FlightContext } from '../app/context';
import { t, locale, sonicLocale } from '../i18n';
import { SonicMode, lifeRestartsCourse } from './mode';
import type { SonicEntry } from './entry';
import { flightLessonOf, quietFlight } from './entry';
import { liveRegionPaused, quietLiveRegion } from './live-quiet';
import { narratorKey } from './narrator-key';
import { NARRATOR_OFF_CUE } from './quiet-cues';
import { PageRuntime } from './runtime';
import { digitAnswerHandler } from './digit-key';
import { LessonHost, EVENT_LOG_CAP } from './lessons';
import type { LessonPage } from './lessons';
import { wallsThen } from '../app/walls-then';
import { PrimitiveStage, worldPrims } from './primitives';
import { installAttitude, installSoundPanel } from './look-panels';
import type { Prim } from './primitives';
import { lessonViewWorld } from './lesson-world';
import { buildScanLesson, clearScanPrefs, forceScanPrefs, loadLessonTrack } from './scan-lesson';
import type { ScanLesson } from './scan-lesson';
import { allProgress, narratorTipSaid, setNarratorTipSaid } from './store';
import { STATUS_ORDER, sayStatus, statusBoard } from '../app/sonic-status';
import { setLessonView } from '../app/sonic-view';
import { liveSearch } from '../app/env';
import { MOMENT_PAUSE, MomentHost } from './moment-host';
import { MomentCard } from './moment-card';
import { SoundTour, TOUR_PAUSE } from './sound-tour';

// window.__gsfpv.sonic: what the lesson is doing, for the acceptance runs (tools/bench/src/sonic-*.ts)
declare module '../app/test-hook' {
    interface TestHook {
        /** `events: false` leaves the list of the mode's events out (a poll every 50 ms need not carry hundreds of them) */
        sonic?: (events?: boolean) => {
            lesson: string | null;
            phase: string | null;
            attempt: number;
            touches: number;
            passed: boolean;
            asking: boolean;
            question: { id: string; options: number } | null;
            engine: string;
            /** the next gate or zone the runner asks for (the target layer's), flown metres, or null */
            target: { id: string; pos: [number, number, number]; quat?: number[]; shape?: unknown } | null;
            /** where the target hum points now (the gate, or the racing line's look-ahead point), flown metres */
            aim?: { id: string; pos: [number, number, number] } | null;
            /** what the engine's frame costs in this page, ms (SonicMode.hearCost) */
            cost: { n: number; p50: number; p95: number; p99: number; max: number };
            /** the walls flown: cell size (m) and whether the session flies a built-in world */
            walls: { voxelM: number | null; builtin: boolean; scene: string; scale: number };
            /** the craft now: position (flown metres), nose (degrees, 0 = -Z, right positive), speed, motors on */
            pos: [number, number, number];
            yaw: number;
            speed: number;
            armed: boolean;
            speechQueue: number;
            lastLine: string | null;
            stagePrims: number;
            progress: ReturnType<typeof allProgress>;
            /** what the progress panel shows (its lines joined by newlines), '' while it is hidden (v0.13 M41-7) */
            panel: string;
            /** the lesson menu (v0.13 M41-3): up or not, and the item with the focus (0-based) */
            menu: { open: boolean; focused: number };
            events: SessionEvent[];
        };
        /**
         * What the scene sampler's rays cost in this page: the sampler (30 rays against the world of the lesson, hazards, sectors) run
         * `frames` times at the craft's last sample, the heading turning once round, in one timed span (the page's clock is coarse), after a
         * warm-up. ms per frame; null while no lesson runs.
         */
        sonicRays?: (frames?: number) => { frames: number; msPerFrame: number; raysPerFrame: number } | null;
        /** the last link L made in the mode (v12-optin): its address and whether the clipboard took it (null: still copying) */
        sonicLink?: { url: string; copied: boolean | null } | null;
    }
}

const modes = new WeakMap<FlightContext, SonicMode>();
const hosts = new WeakMap<FlightContext, LessonHost>();

/** The mode of this page (a lesson enters it), or null before the feature installed. */
export function sonicMode(ctx: FlightContext): SonicMode | null {
    return modes.get(ctx) ?? null;
}

/** The lesson host of this page, or null on a page that was not entered through ?sonic=. */
export function lessonHost(ctx: FlightContext): LessonHost | null {
    return hosts.get(ctx) ?? null;
}

/** The craft's state for the test hook. */
function craftNow(ctx: FlightContext): { pos: [number, number, number]; yaw: number; speed: number; armed: boolean } {
    const sim = ctx.session.sim;
    if (!sim) return { pos: [0, 0, 0], yaw: 0, speed: 0, armed: false };
    const s = sim.s;
    return { pos: [s[S.px], s[S.py], s[S.pz]], yaw: attitude(s).yaw, speed: Math.hypot(s[S.vx], s[S.vy], s[S.vz]), armed: s[S.armed] > 0 };
}

/** The tracks fetched so far, by id and version (a track is never edited in place: a version is fixed). */
type TrackCache = Map<string, Promise<TrackFile>>;

/**
 * The page brings the scan to a scan lesson: it flies it already (the entry loaded it at the lesson's size), or the scan is
 * loaded in the page's own scene switch (the radio and the settings stay; a line says so, the engine is silent meanwhile),
 * or it is flown at another size and is put to the lesson's. Then the lesson's world over the scan and the track.
 */
async function scanLesson(ctx: FlightContext, mode: SonicMode, entry: SonicEntry, tracks: TrackCache, lesson: LessonDef, here = false): Promise<ScanLesson | null> {
    const w: LessonWorldRef = lesson.world;
    if (w.kind !== 'scan') return null;
    const key = `${w.track?.id ?? ''}@${w.track?.version ?? 0}`;
    // the free flight over a scan (train 2, scan-free) names no track: nothing to fetch, no gates
    let pending: Promise<TrackFile | null> | undefined = w.track ? tracks.get(key) : Promise.resolve(null);
    if (!pending) {
        // the release serves the track next to the page's own files, under its base (/fly/)
        const loading = loadLessonTrack(w, fetch, import.meta.env.BASE_URL);
        tracks.set(key, loading);
        loading.catch(() => tracks.delete(key));
        pending = loading;
    }
    const say = (line: string): void => void entry.setup.audio.engine.say({ key: line }, { interrupt: false }).catch(() => undefined);
    let track: TrackFile | null;
    try {
        track = await pending;
    } catch (e) {
        say('sonic.say.scanFailed');
        throw e;
    }
    const [s, tx, ty, tz] = w.transform;
    const ses = ctx.session;
    // train 3 (sonic3): the free flight switched on in place flies the world flown now, a built-in world too (its own walls)
    if ((ses.builtin && !here) || ses.scene.id !== w.sceneId) {
        forceScanPrefs(ctx.prefs, w);
        mode.bridge.silence();
        // lane quiet (review QV-3): with the narrator off the loading is not said (the page shows it); a failed load is still said
        if (entry.setup.prefs.narrator !== false) say('sonic.say.scanLoading');
        const ok = await ctx.scenes.load(w.sceneId, 'pick');
        if (!ok || ctx.session.builtin || ctx.session.scene.id !== w.sceneId) {
            // the lesson does not open: the scan's size and walls are not kept in the prefs for a flight that is not the lesson's
            clearScanPrefs(ctx.prefs);
            say('sonic.say.scanFailed');
            throw new Error(`the scan ${w.sceneId} did not load`);
        }
    } else if (Math.abs(ses.transform.s - s) > 1e-9 || ses.transform.t.some((v, i) => Math.abs(v - ([tx, ty, tz][i] as number)) > 1e-9)) {
        ses.setTransform({ s, t: [tx, ty, tz] });
        ctx.renderer.renderOnce();
    }
    const now = ctx.session;
    // in place: the flight starts where the craft is now (R comes back here), not at the scan's own spawn
    const craft = craftNow(ctx);
    return buildScanLesson(track, {
        sceneId: w.sceneId,
        sceneVersion: now.scene.version,
        spawn: here && now.sim ? { pos: craft.pos, yawDeg: craft.yaw } : { pos: [now.spawn[0], now.spawn[1], now.spawn[2]], yawDeg: now.spawn[3] },
        // asked each time: the session is replaced by a scene switch, the walls by a refine
        src: { collision: () => ctx.session.collision, transform: () => ctx.session.transform }
    }, { course: lesson.id === SCAN_FREE_ID });
}

/**
 * Lane onecourse (the owner's message 52, D1 to D6): the scene holds one course, the course feature's (app/builtin/course.ts,
 * its hook.sound). Fly by Sound takes that course and its progress; Shift+G makes it in every mode, and N in a free scan flight
 * is the same action (a silent second key). The sound mode makes no course of its own and draws no gates.
 */
function courseOf(ctx: FlightContext, names: KeyNames): NonNullable<LessonPage['course']> {
    const shared = (): ReturnType<NonNullable<NonNullable<typeof ctx.hook.course>['sound']>['inUse']> => ctx.hook.course?.sound?.inUse() ?? null;
    return {
        key: () => names.of('course.generate'),
        inUse: () => shared(),
        generate: () => ctx.hook.course?.sound?.generate(),
        // lane quiet2 (N6): the course feature's finished laps of this attempt (the hook it fills every frame)
        laps: () => ctx.hook.course?.laps ?? 0
    };
}

/** The page as the lesson host sees it. */
function pageOf(ctx: FlightContext, mode: SonicMode, entry: SonicEntry, stage: PrimitiveStage, tracks: TrackCache, showMenu: () => void, names: KeyNames, moments: MomentHost): LessonPage {
    return {
        moments,
        momentKeys: () => ({ again: names.of('sonic.repeat'), on: names.of('scene.next'), know: names.of('sonic.know') }),
        course: courseOf(ctx, names),
        // walls lane: a free flight over a scan without walls gets them built (progress in the walls box) and goes on with them
        walls: { build: () => wallsThen(ctx, () => {}).then((r) => r === 'now' || r === 'built') },
        mode,
        store: ctx.prefs,
        locale: sonicLocale(locale),
        stage,
        onEvent: (cb) => ctx.events.on('sonicEvent', cb),
        path: () => entry.setup.prefs.path,
        // the runner's lines name N, B and Z as the pilot's keyboard types them (key-names.ts), and wait for lines at his speaking speed
        keyNames: () => names.runner(),
        lessonKeys: () => names.lessonStart(),
        keyHints: () => keyHintsOn(entry.setup.host),
        narratorOff: () => entry.setup.prefs.narrator === false,
        // lane quiet2 (N6): the one hint after the first course by sound, its key by the pilot's layout, its mark in the prefs
        narratorTip: { key: () => names.of('sonic.narrator'), said: () => narratorTipSaid(ctx.prefs), mark: () => setNarratorTipSaid(ctx.prefs) },
        speechRate: () => entry.setup.prefs.speechRate,
        session: () => ctx.session,
        // a lesson with other walls: the flown session is replaced, the way the scene host replaces a scan (app/scene-host.ts),
        // the flight held meanwhile (pause 'scene'), the drone, its rules and the gust seed kept
        async swapTo(lw) {
            const swap = entry.swapSession;
            if (!swap) throw new Error('the page cannot swap its session');
            const old = ctx.session;
            ctx.pause('scene');
            try {
                ctx.clearCrash();
                const opts: SessionOptions = {
                    sceneId: lw.builtin.scene.id,
                    world: lw.builtin,
                    renderer: old.renderer,
                    paused: true,
                    preset: old.presetId,
                    overrides: old.overrides,
                    policy: old.policy,
                    crashOn: old.crashOn,
                    windSeed: old.windSeed
                };
                old.dispose();
                const next = await FlightSession.start(ctx.canvas, opts);
                await next.visible;
                swap(next, { id: lw.builtin.scene.id });
            } finally {
                ctx.resume('scene');
            }
        },
        // a scan lesson (module 7): the scan at the lesson's size, walls on, then its world over the track (sonic/scan-lesson.ts)
        scanLesson: (lesson, here) => scanLesson(ctx, mode, entry, tracks, lesson, here),
        showMenu: () => showMenu(),
        clock: () => performance.now(),
        visit: () => entry.setup.visit
    };
}

export function installSonicFlight(ctx: FlightContext, entry: SonicEntry): () => void {
    const mode = new SonicMode({
        events: ctx.events,
        prefs: ctx.prefs,
        session: () => ctx.session,
        setLesson: (a) => ctx.input.setLesson(a),
        onKey: (action, run) => ctx.keys.on(action, run),
        note: (key) => ctx.hud.flash(t(key), 2500)
    });
    modes.set(ctx, mode);
    const offs: (() => void)[] = [];
    let host: LessonHost | null = null;
    let stage: PrimitiveStage | null = null;
    const log: SessionEvent[] = [];
    // the page was entered through ?sonic=: the engine, its captions and speech, the lessons and their keys are the mode's
    const audio = entry.setup.audio;
    mode.engine = audio.engine;
    // lane quiet3 (QW-1 proof): the one-shot sounds played (a gate, a lap, an answer), for the acceptance runs (sonic-int-review.ts
    // r11 lists them); at most 400, given back to the engine at the uninstall
    const oneShots: { t: number; cue: string }[] = [];
    const engineCue = audio.engine.cue;
    audio.engine.cue = (e) => {
        if (oneShots.length < 400) oneShots.push({ t: Math.round(performance.now()), cue: JSON.stringify(e).slice(0, 90) });
        engineCue.call(audio.engine, e);
    };
    // every line the engine says is a 'speech' event (the replay's and the report's) once the mode runs
    audio.engine.onSpeech = (line, text) => mode.bridge.speech(line.key, text);
    // "my screen reader speaks": the lesson waits for its lines read one after the other, as the reader reads them (v12-int step 6)
    mode.bridge.sequential = () => !entry.setup.prefs.selfVoice;
    mode.bridge.readTimeMs = (text) => estimateSpeechS(text, entry.setup.prefs.speechRate) * 1000;
    // train 3 (the owner's message 54): the narrator off is "sounds only" in a flight (the free flight over a scan, in place or on the
    // sound page, and its course): no line voiced, none to a screen reader, none waited for. Read at each line, so a change applies at
    // once. The paused menus keep their words, and so do the lessons of the lesson list.
    // QW-5: the free flight the entry opens counts from the switch on, before the host has set its lesson
    const flightLesson = flightLessonOf(entry);
    mode.bridge.quiet = () => quietFlight(entry.setup.prefs, flightLesson(host?.lesson?.id ?? null), mode.bridge.paused);
    // lane quiet2 (N4): the page's live region #ui (the HUD's text, the course box, the walls box) is not announced in a quiet flight
    // either (live-quiet.ts). W2 finding (b): K's key help alone does not give #ui its words back (its lines go to the captions), and
    // the answer is looked at every frame (tick, after the HUD wrote) as well as every 250 ms (sync: live regions added inside later)
    let pauseReasons: readonly string[] = [];
    offs.push(ctx.events.on('pause', ({ reasons }) => { pauseReasons = reasons; }));
    // train 4 (lane tutor-air): a moment freezes the flight with the pause reason 'moment' (moment-host.ts); a pause held for a moment
    // alone is not the mode's pause: the lesson and the engine go on (bridge.ts momentOnly)
    const moments = new MomentHost(ctx, mode.bridge);
    mode.bridge.momentOnly = () => pauseReasons.length > 0 && pauseReasons.every((r) => r === MOMENT_PAUSE);
    // the moment's keys: N goes on, Z hears the sound again (mode.ts), Shift+K "I know this" (below); the card shows the line spoken
    // and the sound's name (moment-card.ts), the name from the package's `cue.<id>.name`
    mode.inMoment = () => moments.frozen;
    const cueNames = createTranslator(sonicLocale(locale), DICTS);
    const card = new MomentCard(document, document.body, (cue) => cueNames.text({ key: `cue.${cue}.name` }));
    offs.push(moments.onView((v) => card.show(v)));
    offs.push(ctx.events.on('sonicEvent', (e) => { if (e.kind === 'speech') { if (e.key === SPEECH_END_KEY) card.ended(); else card.said(e.text); } }));
    offs.push(() => card.remove());
    // G (lane tutor-air S3): "What is this sound?" in any flight by sound (sound-tour.ts): the pause reason 'tour' holds the craft and
    // the lesson's clocks while the engine keeps sounding (bridge.ts soundsOnPause), one sound at a time; any other pause ends it
    const tour = new SoundTour(
        ctx,
        {
            activeCues: () => mode.bridge.activeCues(),
            get audibleNow() {
                return mode.bridge.audibleNow;
            },
            setAudible: (cues) => mode.bridge.setAudible(cues),
            cue: (e) => mode.bridge.engine?.cue(e),
            say: (line, interrupt) => mode.bridge.say(line, interrupt, { asked: true })
        },
        card,
        {
            name: (cue) => (cueNames.has(`cue.${cue}.name`) ? cueNames.text({ key: `cue.${cue}.name` }) : null),
            key: () => names.of('sonic.whatSound'),
            wait: (ms) => new Promise((r) => setTimeout(r, ms))
        }
    );
    mode.bridge.soundsOnPause = () => tour.running && pauseReasons.every((r) => r === TOUR_PAUSE || r === MOMENT_PAUSE);
    offs.push(ctx.events.on('pause', ({ reasons }) => { if (tour.running && reasons.some((r) => r !== TOUR_PAUSE && r !== MOMENT_PAUSE)) tour.stop(); }));
    offs.push(() => tour.stop());
    const quietLive = (): boolean => quietFlight(entry.setup.prefs, flightLesson(host?.lesson?.id ?? null), liveRegionPaused(mode.bridge.paused, pauseReasons));
    const liveQuiet = quietLiveRegion(document.getElementById('ui'), quietLive);
    liveQuiet.sync();
    // lane quiet3 (M4): the recorder's panel (sonic-session/panel.ts, outside #ui, made when the recorder first runs) follows the same
    // rule: its status lines are live regions of their own
    let recQuiet: ReturnType<typeof quietLiveRegion> | null = null;
    const recSync = (): void => {
        const panel = recQuiet ? null : document.getElementById('sonicrec-panel');
        if (panel) recQuiet = quietLiveRegion(panel, quietLive);
        recQuiet?.sync();
    };
    recSync();
    offs.push(ctx.events.on('frame', () => {
        liveQuiet.tick();
        recQuiet?.tick();
    }));
    // N6: the captions are placed again with it (the course's clock block appears and goes without a caption)
    const liveTimer = setInterval(() => {
        liveQuiet.sync();
        recSync();
        (entry.setup.captions as { refit?: () => void }).refit?.();
    }, 250);
    offs.push(() => {
        clearInterval(liveTimer);
        liveQuiet.restore();
        recQuiet?.restore();
    });
    // a replay taking the engine or giving it back: the progress panel follows at once (review F5: it hides while a replay plays)
    const onPlayback = new Set<() => void>();
    ctx.sonic = new PageRuntime(entry.setup, mode, () => { for (const f of [...onPlayback]) f(); });
    document.body.classList.add('sonic-mode');
    stage = new PrimitiveStage(ctx.renderer);
    offs.push(installAttitude(ctx, mode, () => host)); // M41-24, look-panels.ts (lane v13-look)
    offs.push(installSoundPanel(ctx, mode, audio.engine, () => host)); // M41-25, look-panels.ts (lane v13-look)
    const screen = entry.screen;
    // review R5: a screen reader in browse mode keeps single letters for its own quick keys (NVDA and JAWS: K link, L list, T table,
    // G graphic, R radio button, I list item, the digits headings), so the flight's keys would never reach the page. While the flight
    // has the page (no screen, panel or menu up and no other control holding the focus) the focus is on a region with
    // role="application", which both readers answer by passing every key on; a dialog takes the focus while it is up, and when the
    // flight goes on it comes back here. Outside #ui (one live region for the flight's notes). Not yet tried with a real reader.
    const flight = document.createElement('div');
    flight.className = 'sonic-sr-only';
    flight.setAttribute('role', 'application');
    flight.setAttribute('aria-label', t('sonic.flight.label'));
    flight.tabIndex = -1;
    flight.dataset.testid = 'sonic-flight';
    document.body.append(flight);
    const focusFlight = (): void => {
        if (dialogOpen() || !flight.isConnected) return;
        const at = document.activeElement;
        if (at !== null && at !== document.body && at !== flight) return;
        flight.focus({ preventScroll: true });
    };
    offs.push(ctx.events.on('pause', ({ on }) => { if (!on) focusFlight(); }), () => flight.remove());
    // the lesson waits with the flight at once (W8): the menus that hold the flight speak at once, and a line of theirs must not be
    // taken for the end of the lesson's speech (bridge.ts pauseState); the next frame would be late for it
    offs.push(ctx.events.on('pause', () => mode.bridge.syncPause()));
    // the start screen over the flight: the flight waits behind it, a lesson chosen on it opens, Escape and Back close it; `section`: the
    // heading the focus goes to (the lesson menu's Sound settings opens the settings)
    const showMenu = (section?: 'settings'): void => {
        // switched on in place (train 3): no start screen in this page; the lessons open beside the flight
        if (!screen) return void entry.lessons?.();
        ctx.pause('panel');
        screen.show(section);
    };
    const closeMenu = (): void => {
        screen?.hide();
        ctx.resume('panel');
        focusFlight();
    };
    // the names of the pilot's keys in what the mode says: the page's key table, the letters of his keyboard layout where the browser
    // tells them (asked again when the window comes back: a layout may have been switched meanwhile), a named key in the page's language
    const names = new KeyNames((action) => ctx.keys.caps(action), (code) => {
        const key = `sonic.key.${code}`;
        const said = t(key);
        return said === key ? null : said;
    });
    void names.refresh();
    const onFocus = (): void => void names.refresh();
    addEventListener('focus', onFocus);
    offs.push(() => removeEventListener('focus', onFocus));
    const h = new LessonHost(pageOf(ctx, mode, entry, stage, new Map(), showMenu, names, moments));
    host = h;
    hosts.set(ctx, h);
    screen?.bind({
        onStart: (id) => {
            closeMenu();
            // the scan button makes the scan's free flight new from the page's link (review SN-2), whatever was flown before
            void h.openFromScreen(id, entry.freeOf).then((ok) => { if (ok) focusFlight(); else showMenu(); });
        },
        // closed over a lesson whose progress was reset under it (v13-int step 5), or whose runner left for the screen (review F3: B at the
        // path's first lesson), that lesson starts again from its beginning; a lesson still running goes on where it was
        onClose: () => {
            closeMenu();
            void h.restartAfterScreen().then((ok) => { if (ok) focusFlight(); });
        },
        // "Reset my progress" answered Yes over a running lesson: its runner's old counts are not saved again (v13-int step 5)
        onReset: () => h.progressReset(),
        // the start screen's spoken list (v0.13 C3) speaks as the lesson menu does: through the lesson's speech queue while one runs
        say: (line, interrupt) => sayLine(line, interrupt)
    });
    offs.push(ctx.events.on('sonicEvent', (e) => {
        log.push(e);
        if (log.length > EVENT_LOG_CAP) log.shift();
    }));
    // the lesson's progress for the eye (M41-7, progress-panel.ts): drawn from the runner's view whenever the mode writes an event (an
    // attempt's start, pass and failure each are one) and when a replay starts or ends, outside #ui (the flight's live region), hidden
    // while no lesson runs and while a replay plays (review F5: it showed the live lesson over the replayed one)
    const progressTitles = createTranslator(sonicLocale(locale), DICTS);
    const progress = new ProgressPanel({ parent: document.body, text: (key, params) => t(key, params as Record<string, string | number> | undefined) });
    const onDraw = (cb: () => void): (() => void) => {
        const off = ctx.events.on('sonicEvent', cb);
        onPlayback.add(cb);
        return () => {
            off();
            onPlayback.delete(cb);
        };
    };
    offs.push(
        followProgress(progress, onDraw, () => progressNow(mode, h.runner, (key) => progressTitles.text(key))),
        () => progress.dispose()
    );
    let lastSample: FlightSample | null = null;
    offs.push(ctx.events.on('sonicSample', (smp) => { lastSample = smp; }));
    ctx.hook.sonicRays = (frames = 400) => {
        const smp = lastSample;
        const world = h.world;
        if (!smp || !world) return null;
        const sampler = createSceneSampler();
        const run = (n: number): number => {
            const t0 = performance.now();
            for (let i = 0; i < n; i++) sampler.sample({ ...smp, yawDeg: smp.yawDeg + (360 * i) / n }, world);
            return performance.now() - t0;
        };
        run(60);
        return { frames, msPerFrame: Math.round((run(frames) / frames) * 1000) / 1000, raysPerFrame: 30 };
    };
    offs.push(ctx.menu.add({ id: 'pause.sonic', action: null, labelKey: 'sonic.menu.lessons', order: 95, section: 'tools', run: () => showMenu() }));
    // the replay of a recording draws each lesson of it in the helper's view, whatever lesson runs now (v12-int step 5;
    // app/sonic-view.ts, the session side's replay-host.ts): an analytic world from its spec, an ears lesson's floor, a scan
    // lesson's gates only while the page flies that scan; restore() puts the running lesson's view back
    const viewStage = stage;
    const primsOf = (lesson: LessonDef | null, world: SonicWorld | null): readonly Prim[] | null => {
        if (world !== null && world.kind === 'analytic') return worldPrims(world as AnalyticWorldInfo);
        if (lesson === null) return null;
        if (lesson.world.kind === 'scan') {
            const scan = h.scan;
            return scan !== null && h.lesson?.world.kind === 'scan' && h.lesson.world.sceneId === lesson.world.sceneId && ctx.session.scene.id === lesson.world.sceneId ? scan.prims : null;
        }
        const own = lessonViewWorld(lesson);
        return own === null ? null : worldPrims(own);
    };
    setLessonView(ctx, {
        canShow: (lesson, world) => primsOf(lesson, world) !== null,
        show(lesson, world) {
            const prims = primsOf(lesson, world);
            if (prims === null) {
                viewStage.clear();
                return false;
            }
            viewStage.show(prims);
            viewStage.setTarget(null);
            return true;
        },
        restore: () => h.redraw(),
        reopen: () => void h.reopen(),
        scanWorld(lesson) {
            const scan = h.scan;
            if (scan === null || lesson.world.kind !== 'scan' || h.lesson?.world.kind !== 'scan' || h.lesson.world.sceneId !== lesson.world.sceneId || ctx.session.scene.id !== lesson.world.sceneId) return null;
            return { world: scan.world, objects: scan.objects, start: scan.start, floorY: scan.floorY };
        }
    });
    offs.push(() => setLessonView(ctx, null));
    // G (lane tutor-air S3): "What is this sound?" (sound-tour.ts), in a lesson or the free flight; in a moment the moment's sound is
    // named already: G hears it again, as Z does. The glossary of every sound stays a lesson of the lesson menu.
    offs.push(
        ctx.keys.on('sonic.whatSound', (e) => {
            if (e.repeat || !mode.active) return;
            if (moments.frozen) mode.bridge.momentKey('KeyG', 'again');
            else void tour.start();
        })
    );
    // Shift+K (lane tutor-air): "I know this sound" in a moment (it ends, the sound is kept as known); outside one, one line on what it does
    offs.push(
        ctx.keys.on('sonic.know', (e) => {
            if (e.repeat || !mode.active) return;
            if (moments.frozen) mode.bridge.momentKey('KeyK', 'know');
            else void mode.bridge.say({ key: 'sonic.say.momentKnowOutside', params: { key: names.of('sonic.know') } }, false, { asked: true });
        })
    );
    // I: where the pilot is, in one press: the lesson's line (status.lesson, or status.none when none runs), then what the
    // other features add (the recorder's status.recording-on or -off). The only handler of I: the others add providers to
    // the page's status board (app/sonic-status.ts), because the key router runs only the last handler of an action.
    // Through the mode's speech queue while a lesson runs (its speech events and markers), else the engine itself.
    const board = statusBoard(ctx);
    offs.push(board.add({ order: STATUS_ORDER.lesson, line: () => h.status() }));
    offs.push(
        ctx.keys.on('sonic.status', (e) => {
            if (e.repeat) return;
            void sayStatus(board, (line, interrupt) => (mode.active ? mode.bridge.say(line, interrupt, { asked: true }) : audio.engine.say(line, { interrupt })));
        })
    );
    // a line of the mode's own keys: through the lesson's speech queue while one runs (its speech events), else the engine itself
    const sayLine = (line: SpeechLine, interrupt: boolean): Promise<void> => (mode.active ? mode.bridge.say(line, interrupt) : audio.engine.say(line, { interrupt }));
    // lane quiet2 (the lead's N1): what the pilot asks for with a key (K's key help, I's status) is said with the narrator off too
    const sayAsked = (line: SpeechLine, interrupt: boolean): Promise<void> => (mode.active ? mode.bridge.say(line, interrupt, { asked: true }) : audio.engine.say(line, { interrupt }));
    // the names K says for the keys: the pilot's keyboard layout's letters, Escape by its name (key-names.ts)
    const capOf = (action: string, aria?: string): string => names.of(action, aria);
    // The mode's Share (v12-optin, review R1 R3; mode-keys.ts shareLesson): L and the top bar's and the pause menu's Share (share.ts
    // hands them to ctx.sonicShare) give the link that opens this lesson in the mode (no language in it: the server sends whoever opens
    // it to his own). Copied, then said; in screen-reader mode the captions are the live region the reader announces. Refused by the
    // browser: the link is selected in a focused field of its own (link-panel.ts), and the line says so with the lesson's name and the
    // keys that copy it, whatever the captions and the voice are set to. A visible Share shows that field anyway (a helper, a phone).
    const titles = createTranslator(sonicLocale(locale), DICTS);
    const copyKeys = (): string => t(/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? 'sonic.copyKeysMac' : 'sonic.copyKeys');
    ctx.hook.sonicLink = null;
    ctx.sonicShare = (via) => {
        const lesson = h.lesson;
        // lane n-share: the scan, the course flown there and the way of flying (share/flight-link.ts, the one writer of a flight's address)
        const course = courseOfFlight(ctx.hook.course, liveSearch());
        const url = flightLink(soundPlace(lesson, entry.setup.prefs, course), { origin: location.origin, locale: '' });
        const keys = copyKeys();
        ctx.hook.sonicLink = { url, copied: null };
        void shareLesson({
            url,
            via,
            copyKeys: keys,
            lesson: lesson ? titles.text({ key: `lesson.${lesson.id}.title` }) : null,
            copy: async (text) => {
                const copied = await copyText(text);
                ctx.hook.sonicLink = { url, copied };
                return copied;
            },
            field: (link, copied) => void openLinkPanel({ parent: ctx.ui, onOpen: () => ctx.pause('panel'), onClose: () => ctx.resume('panel') }, link, copied, { title: t(lesson ? 'sonic.link.title' : 'sonic.link.titleStart'), copyKeys: keys }),
            say: (line) => sayLine(line, true),
            // a course never saved cannot travel: the link opens the scan alone and the pilot hears so (never a silent other course)
            note: shareNoteKey(course) ? { key: 'sonic.link.unsaved' } : null
        }).catch(() => undefined);
    };
    // K (review R4, mode-keys.ts KeyHelp): the mode's keys said one after the other (the first cuts what is being said, as I and Z do)
    // while the flight waits (pause 'help'), so a lesson's timed step does not run on under them; the flight goes on when they end, and
    // any key cuts them sooner (that press does only that). With a dialog up K is the dialog's (`when`: the press goes to the handler
    // before, so the "How to fly" card opened from the pause menu closes on its own K; a panel or the start screen keep the key). The
    // pause menu's key list names L and K as the mode's (KeyRouter.relabel).
    const help = new KeyHelp({
        lines: () => keyHelpLines(capOf, { free: host?.lesson?.id === SCAN_FREE_ID }),
        say: sayAsked,
        hold: (on) => (on ? ctx.pause('help') : ctx.resume('help')),
        listen: (cut) => {
            const onKey = (e: KeyboardEvent): void => {
                if (e.repeat || /^F(1[3-9]|2[0-4])$/.test(e.code)) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                cut();
            };
            addEventListener('keydown', onKey, true);
            return () => removeEventListener('keydown', onKey, true);
        },
        cutLine: { key: 'sonic.say.helpCut' }
    });
    offs.push(
        ctx.keys.on('help.keys', (e) => {
            if (!e.repeat) help.toggle();
        }, { when: () => !dialogOpen() }),
        ctx.keys.relabel('share.open', 'keys.sonic.shareLink'),
        ctx.keys.relabel('help.keys', 'keys.sonic.hearKeys'),
        // in a lesson N and B are the lesson's (mode.ts); the pause menu's item keeps the feedback form
        ctx.keys.relabel('scene.next', 'keys.sonic.next'),
        ctx.keys.relabel('feedback.open', 'keys.sonic.previous'),
        // Escape is the lesson menu's in a lesson, P the pause menu's (lesson-menu.ts pauseKey)
        ctx.keys.relabel('pause.toggle', 'keys.sonic.menu'),
        () => {
            help.dispose();
            delete ctx.sonicShare;
            delete ctx.hook.sonicLink;
        }
    );
    // Escape in a lesson (v0.13 B6, M41-3; lesson-menu.ts): the spoken lesson menu, the flight and the lesson held while it is up (the
    // page's 'menu' pause, which the runner waits with: W8). P (the same binding) still opens the simulator's pause menu, which keeps
    // the feedback form and the rest. Over a dialog, the pause menu or with no lesson the key is the page's as before (`when`).
    const engineText = createTranslator(sonicLocale(locale), engineDicts());
    // X in a lesson (lane sonic-hints; lesson-menu.ts goHome): the mode's main menu in one press, the lesson saved and waiting, then
    // where the pilot is. Over a dialog, the pause menu or the lesson menu the key is not the mode's (when)
    const home: HomePage = {
        active: () => mode.active && h.active && !dialogOpen() && !ctx.menu.isOpen && !lessonMenu.isOpen,
        title: () => (h.lesson ? titles.text({ key: `lesson.${h.lesson.id}.title` }) : ''),
        showScreen: () => showMenu(),
        say: sayLine
    };
    // the item's key said with its name (lane sonic-hints): Escape resumes, Z, N and B are the lesson's, X the main menu
    const ITEM_KEYS: Partial<Record<LessonMenuItem, () => string>> = {
        resume: () => capOf('pause.toggle', 'Escape'),
        repeat: () => capOf('sonic.repeat'),
        'next-step': () => capOf('scene.next'),
        'previous-step': () => capOf('feedback.open'),
        lessons: () => capOf('sonic.home')
    };
    const lessonMenu = new LessonMenu({
        say: sayLine,
        text: (line) => engineText.text(line),
        hold: (on) => (on ? ctx.pause('menu') : ctx.resume('menu')),
        readerSpeaks: () => !entry.setup.prefs.selfVoice,
        keyOf: (item) => ITEM_KEYS[item]?.() ?? '',
        run: runItem({
            mode,
            showScreen: (section) => (section ? showMenu(section) : goHome(home)),
            leave: () => {
                // switched on in place (train 3): Leave switches the mode off and the flight goes on where it is
                if (entry.leave) return entry.leave();
                // the lesson's progress saved, then the simulator without the mode (the start screen's "Leave Fly by Sound" link)
                h.close();
                location.assign(`/${locale}/fly/`);
            }
        }),
        view: new DomLessonMenuView(document.body, window)
    });
    offs.push(
        ctx.keys.on('pause.toggle', pauseKey(lessonMenu, () => ctx.menu.open(), () => h.inPlace), { when: () => mode.active && h.active && !dialogOpen() && !ctx.menu.isOpen }),
        () => lessonMenu.dispose(),
        ctx.keys.on('sonic.home', homeKey(home), { when: () => home.active() }),
        // lane quiet (Q4), quiet2 (N2): Shift+V switches the narrator off and on in a flight, saved and applied at once like the start
        // screen's check; on: two words, off: a sound alone, two notes down (review QV-4: not a gate's or a course's chime)
        ctx.keys.on('sonic.narrator', narratorKey({
            on: () => entry.setup.prefs.narrator !== false,
            set: (on) => entry.setup.update({ narrator: on }).ok,
            sayOn: () => void sayLine({ key: 'sonic.say.narratorOn' }, true).catch(() => undefined),
            cueOff: () => audio.engine.cue(NARRATOR_OFF_CUE)
        }), { when: () => mode.active && h.active && !dialogOpen() && !ctx.menu.isOpen }),
        // lane head4: Shift+H centres head tracking (the pilot faces the screen and presses it); with it off it says how to turn it on
        ctx.keys.on('sonic.headCentre', (e: Pick<KeyboardEvent, 'repeat'>) => {
            if (!e.repeat) entry.setup.head?.recentre();
        }, { when: () => mode.active && h.active && !dialogOpen() && !ctx.menu.isOpen }),
        watchSoundGap(new SoundGap({
            lessonActive: () => mode.active && h.active,
            visible: () => document.visibilityState === 'visible',
            audioRunning: () => (audio.ac as { state?: string } | null)?.state === undefined || (audio.ac as { state?: string }).state === 'running',
            repeatKey: () => capOf('sonic.repeat') || 'Z',
            say: (line) => void sayLine(line, false).catch(() => undefined)
        }), () => audio.ac as { state?: string; resume?: () => Promise<void> } | null),
        // review F7: on a phone nothing typed Escape, so Repeat the task, Next step, Previous step and Next lesson had no way in. The pause
        // menu (the top bar's Pause button) has the lesson menu as an item while a lesson runs; it opens once the pause menu has let the
        // flight go (picking an item releases the pause menu's hold after the item runs: the lesson menu holds the flight itself)
        ctx.menu.add({
            id: 'pause.sonic.lessonMenu',
            action: null,
            labelKey: 'sonic.say.menuTitle',
            order: 94,
            section: 'tools',
            enabled: () => mode.active && h.active,
            run: () => queueMicrotask(() => { if (mode.active && h.active && !dialogOpen() && !ctx.menu.isOpen) lessonMenu.open(); })
        })
    );
    // the first lesson: its world is the one the page was made on (the entry built it); a lesson that cannot open
    // (a scan lesson before step 10) leaves the pilot at the start screen, not on a silent page
    if (entry.lessonId) {
        if (entry.world) h.seed(entry.lessonId, entry.world);
        void (entry.free ? h.openFree(entry.free, { here: entry.here === true }) : h.open(entry.lessonId)).then((ok) => {
            if (!ok) return void showMenu();
            focusFlight();
            // train 3: a first-timer switched on in place hears the three keys he needs and the offer of the lessons, once
            // lane onecourse (D1): with a course in the scene the hum leads to it, so the intro names no key that makes one
            const intro = introKey(!!ctx.hook.course?.sound?.inUse());
            if (entry.intro) void sayLine({ key: intro, params: { off: capOf('flyBySound.toggle', 'Backslash'), course: capOf('course.generate', 'Shift+G'), keys: capOf('help.keys'), menu: capOf('pause.toggle', 'Escape') } }, false).catch(() => undefined);
        });
    } else showMenu();
    ctx.hook.sonic = (withEvents = true) => ({
        lesson: h.lesson ? h.lesson.id : null,
        phase: h.runner ? h.runner.phase : null,
        attempt: h.runner ? h.runner.attempt : 0,
        touches: h.runner ? h.runner.touches : 0,
        passed: h.runner ? h.runner.phase === 'passed' : false,
        asking: h.asking,
        question: h.pending ? { id: h.pending.id, options: h.pending.options } : null,
        engine: audio.engine.state,
        target: (() => {
            // lane onecourse O2.6: the target the hum leads to, the course in the scene's next gate too (was the runner's only)
            const o = h.target();
            return o ? { id: o.id, pos: [o.pos[0], o.pos[1], o.pos[2]] as [number, number, number], quat: [...o.quat] as number[], shape: o.shape } : null;
        })(),
        // sonic3 S1 (the miss record of sonic-int-review.ts r11): where the hum points now (the gate, or the racing line's look-ahead)
        aim: (() => {
            const b = h.runner?.beaconTarget?.() ?? null;
            return b ? { id: b.id, pos: [b.pos[0], b.pos[1], b.pos[2]] as [number, number, number] } : null;
        })(),
        // lane sonic-beacon: the target hum of the engine's last plan, for the acceptance (sonic-int-review.ts R9): its voice has a
        // distance, a one-off note of it (the preview after a gate) has none; the direction is the heading frame's (-z ahead)
        hum: (audio.engine.plan?.cues ?? []).filter((c) => c.id === 'target.hum').map((c) => ({ dir: c.dir ? [c.dir[0], c.dir[1], c.dir[2]] as [number, number, number] : null, distance: c.distance, hz: c.pitchHz })),
        beacon: entry.setup.prefs.beacon !== false,
        // train 2 (sonic-int-review.ts R10): the cue ids of the engine's last plan (a wall cue is 'safety.wall') and the motor switch
        cues: [...new Set((audio.engine.plan?.cues ?? []).map((c) => c.id))],
        oneShots: oneShots.slice(),
        motor: entry.setup.prefs.motorSound === true,
        cost: mode.hearCost(),
        walls: { voxelM: ctx.session.collision ? ctx.session.collision.voxelResolution : null, builtin: !!ctx.session.builtin, scene: ctx.session.scene.id, scale: ctx.session.transform.s },
        ...craftNow(ctx),
        speechQueue: mode.bridge.speechQueue,
        lastLine: mode.bridge.last ? mode.bridge.last.key : null,
        stagePrims: stage ? stage.count : 0,
        progress: allProgress(ctx.prefs),
        panel: progress.text,
        menu: { open: lessonMenu.isOpen, focused: lessonMenu.focused },
        events: withEvents ? [...log] : []
    });
    offs.push(
        ctx.events.on('frame', ({ now }) => {
            const sample = mode.frame(now);
            if (!sample) return;
            // a lesson steps its runner and chooses what the engine hears; without one the engine hears the flight
            if (host?.active) host.frame(sample);
            else mode.hear(sample);
        }),
        // a new scene: the bridge's tick hook follows its runner; the lesson pilot starts from the new craft
        ctx.events.on('session', (s) => {
            if (!mode.active) return;
            mode.follow(s);
            ctx.input.lessonPilot?.resetFlight();
        }),
        // a new life (a reset, a respawn, a new flight model): the same, for the runner it may have made
        ctx.events.on('life', (l) => {
            if (!mode.active) return;
            mode.follow(ctx.session);
            ctx.input.lessonPilot?.resetFlight();
            // sonic3 S3 pass 3: the director sent the craft to the course's start, so the course by sound starts again there too
            if (lifeRestartsCourse(l.reason, ctx.session.director?.last ?? null, ctx.session.runner.sim.tick)) mode.restartAfterLife();
        })
    );
    // R's release decides short (the last checkpoint) from long (the start, taken while held)
    const rCodes = new Set((bindingOf('respawn.start')?.keys ?? []).map((k) => k.code));
    const onKeyUp = (e: KeyboardEvent): void => {
        if (rCodes.has(e.code)) mode.releaseR();
    };
    // the digits go to the running lesson, asked or not (0 skips); with no lesson the key is not ours (digit-key.ts)
    const onDigit = digitAnswerHandler({ host: () => host, paused: () => ctx.session.paused, typing });
    // a hidden tab draws no frames: the engine must not go on sounding the last layers
    const onVisibility = (): void => {
        if (document.visibilityState !== 'visible') {
            mode.bridge.silence();
            mode.cancelR();
        }
    };
    // R released in another window never sends its keyup here: the held R is dropped, not turned into a long press (review D7)
    const onBlur = (): void => mode.cancelR();
    addEventListener('keyup', onKeyUp, true);
    addEventListener('keydown', onDigit, true);
    addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
        moments.release();
        host?.close();
        mode.leave();
        for (const off of offs) off();
        removeEventListener('keyup', onKeyUp, true);
        removeEventListener('keydown', onDigit, true);
        removeEventListener('blur', onBlur);
        document.removeEventListener('visibilitychange', onVisibility);
        stage?.dispose();
        entry.setup.audio.engine.onSpeech = null;
        audio.engine.cue = engineCue;
        document.body.classList.remove('sonic-mode');
        delete ctx.sonic;
        delete ctx.hook.sonic;
        delete ctx.hook.sonicRays;
        hosts.delete(ctx);
        modes.delete(ctx);
    };
}

/**
 * The sound lost in a lesson (lane sonic-hints, sound-gap.ts): checked at every visibility change and once a second; a suspended
 * context is asked to resume on the return and on the next key (a user activation). Returns what stops watching.
 */
function watchSoundGap(gap: SoundGap, ac: () => { state?: string; resume?: () => Promise<void> } | null): () => void {
    const wake = (): void => {
        const c = ac();
        if (c?.state === 'suspended' && document.visibilityState === 'visible') void c.resume?.().catch(() => undefined);
    };
    const onVisibility = (): void => {
        wake();
        gap.check();
    };
    const onKey = (): void => {
        if (gap.pending) wake();
    };
    document.addEventListener('visibilitychange', onVisibility);
    addEventListener('keydown', onKey, true);
    const timer = setInterval(() => gap.check(), 1000);
    return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        removeEventListener('keydown', onKey, true);
        clearInterval(timer);
    };
}
