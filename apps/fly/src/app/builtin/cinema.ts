// Cinema mode (phase D) and the recording bar (docs/architecture-v03.md F.1, F.2, F.4; items 19, 14).
// Cinema mode: full detail with the governor off. The bar at the bottom middle: REC (F9), the Auto
// toggle right next to it (item 14), the folder chip "Folder: <name> ▾" (pick, change, forget), a
// one-line "Allow saving to <folder>" when the browser asks again, and a note line (saved, frames
// repeated or dropped, why not here). REC is offered in normal flight too, at the quality as flown;
// cinema mode only raises the quality. Every scan records (D36, the owner's message 18 item 2; until
// v0.7 only showcase scans, D34): the credit (scan, author, licence, KylinGSFPV) is burned into
// every frame, and the first recording of a scan outside the owner's catalogue shows one line over the
// view: whose scan it is, that the video is the pilot's and theirs to answer for, credit the author
// ("Don't show again": recording.authorNotice). After every recording, however it stopped (REC, F9,
// the menu, auto-record after a disarm, by itself), and after a video export, the note line says what
// was saved and offers "Share your flight" (every part of it through the share panel,
// builtin/share.ts): Recording.onSaved is the one way in. A recording starting clears the last note.
// While flying (armed, not crashed) the bar steps aside
// outside cinema mode. While it records, a red dot blinks with the running time in the top-right
// row (the owner's message 16: "unclear whether it records"); a click on it stops. In cinema mode
// (the clean picture) the dot is not drawn: the bar at the bottom, always there, says "Stop 0:42".
// The pause menu's item says which it does: "Start recording" or "Recording 0:42 - stop".
// recording.ts does the work.
import { h } from '../../ui/dom';
import { t } from '../../i18n';
import { q } from '../env';
import { cleanDraw } from '../clean-draw';
import { authorNotice, sceneSource, videoCredit } from '../../scene-facts';
import { sceneCredit } from './scene';
import { openFlightShare } from './share';
import type { RecorderInfo } from '../../cinema';
import type { TestHook } from '../test-hook';
import type { Feature, FlightContext } from '../context';
import { Recording, autoRespawnShipped, recordAction } from './recording';
import type { Saved } from './recording';
import './cinema.css';

/** What the acceptance reads and drives besides the phase-D cinema hook (window.__gsfpv.rec). */
export interface RecHook {
    rec: Recording;
    state(): Record<string, unknown>;
    useFolder(dir: FileSystemDirectoryHandle): Promise<void>;
    setAuto(on: boolean): void;
    /** control: 'v02' is the negative control of F.5 (v0.2's 30 fps track) */
    start(o?: { control?: 'v02' }): Promise<string>;
    stop(): Promise<RecorderInfo | null>;
    /** the newest saved file's bytes as base64, from wherever it went */
    readLast(): Promise<{ name: string; where: string; b64: string } | null>;
    /** test only: minutes per file instead of recording.splitMin (a split in seconds) */
    setSplitMin(min: number | null): void;
    /** test only, controls of W4-1: stamp frames when their work ended (before the fix), and let the guard skip while recording */
    setStamp(at: 'frame' | 'end'): void;
    setGuardHold(on: boolean): void;
}

/**
 * The page's recording and the bar's stop: the video export (builtin/video-export.ts) uses them (its
 * saved file reaches the bar's note through Recording.onSaved like a recording's).
 */
export interface RecordingShare {
    rec: Recording;
    /** stops a running recording (the bar shows what was saved) */
    stop(): Promise<RecorderInfo | null>;
}
const SHARED = new WeakMap<FlightContext, RecordingShare>();
/** The cinema feature's recording for this page (installed before the export). */
export function recordingOf(ctx: FlightContext): RecordingShare | undefined {
    return SHARED.get(ctx);
}

const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** The author notice goes by itself after this long (it is one line; the pilot may be flying). */
const NOTICE_MS = 15000;

export const cinema: Feature = {
    id: 'cinema',
    install(ctx) {
        const { canvas, ui } = ctx;
        /** the line burned into every frame: the scan's credit, KylinGSFPV, the site (scene-facts.ts) */
        const creditOf = (): string => videoCredit(sceneCredit(ctx));
        const rec = new Recording({
            prefs: ctx.prefs,
            canvas,
            scene: () => ({ id: ctx.scene.id, credit: creditOf() }),
            autoRespawn: () => autoRespawnShipped(ctx.prefs),
            // v0.10: while a recording runs the scan is drawn sorted, the clean picture; say so once when that changes what the pilot sees
            cleanDraw: () => {
                const grain = ctx.renderer.stochastic;
                const release = cleanDraw.acquire();
                if (grain) ctx.hud.flash(t('drawing.rec.clean'), 4000);
                return release;
            }
        });
        let note = '';
        /** test only, the control of the stamping fix: frames stamped when their work ended (before W4-1) */
        let stampAtEnd = false;
        let noteOffer: Saved['offer'] = [];
        let menuOpen = false;

        // ------------------------------------------------------------------ the bar
        const recBtn = h('button', { type: 'button', class: 'btn rec', 'data-action': 'cinema-rec', 'aria-keyshortcuts': 'F9', onclick: () => toggle(true) }) as HTMLButtonElement;
        const autoBtn = h('button', { type: 'button', class: 'btn rec-auto', 'data-action': 'rec-auto', 'aria-pressed': 'false', onclick: () => onAuto() }) as HTMLButtonElement;
        const folderBtn = h('button', { type: 'button', class: 'btn rec-folder', 'data-action': 'rec-folder', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => onFolder() }) as HTMLButtonElement;
        const changeBtn = h('button', { type: 'button', class: 'btn', role: 'menuitem', 'data-action': 'rec-folder-change', onclick: () => { closeMenu(); void rec.pick(); } }, t('rec.folder.change'));
        const forgetBtn = h('button', { type: 'button', class: 'btn', role: 'menuitem', 'data-action': 'rec-folder-forget', onclick: () => { closeMenu(); void rec.forget(); } }, t('rec.folder.forget'));
        const folderMenu = h('div', { class: 'rec-menu', role: 'menu', hidden: true, onkeydown: (e: Event) => { if ((e as KeyboardEvent).code === 'Escape') { e.stopPropagation(); closeMenu(); folderBtn.focus(); } } }, changeBtn, forgetBtn);
        const folderWrap = h('div', { class: 'rec-folder-wrap' }, folderBtn, folderMenu);
        const allowBtn = h('button', { type: 'button', class: 'btn rec-allow', 'data-action': 'rec-allow', hidden: true, onclick: () => void rec.allow() }) as HTMLButtonElement;
        const row = h('div', { class: 'rec-row' }, recBtn, autoBtn, folderWrap);
        const cinemaNote = h('div', { class: 'cinema-note', role: 'status', id: 'rec-note', 'data-testid': 'cinema-note' });
        const cinemaBar = h('div', { class: 'cinema-bar rec-bar interactive', 'data-testid': 'rec-bar' }, row, allowBtn, cinemaNote);
        ui.append(cinemaBar);
        // the author notice (D36): one line over the view, also while flying (the bar steps aside then)
        const notice = h('div', { class: 'rec-notice interactive', role: 'note', hidden: true, 'data-testid': 'rec-notice' });
        ui.append(notice);
        /** the scans the notice was shown for in this page (it comes once per scan; "Don't show again" for good) */
        const noticeShown = new Set<string>();
        let noticeTimer = 0;
        const hideNotice = (): void => {
            clearTimeout(noticeTimer);
            notice.hidden = true;
            notice.replaceChildren();
        };
        /** A recording started: the notice, when this scan is outside the owner's catalogue and it was not shown yet. */
        const showNotice = (): void => {
            const c = sceneCredit(ctx);
            const n = authorNotice(c, { enabled: ctx.prefs.get<boolean>('recording.authorNotice') !== false, shownFor: noticeShown });
            if (!n) return;
            noticeShown.add(c.id);
            notice.replaceChildren(
                h('span', { class: 'rec-notice-text' }, t(n.key, n.vars)), ' ',
                h('a', { href: `https://${sceneSource(c.id)}`, target: '_blank', rel: 'noopener' }, 'SuperSplat'),
                h('button', { type: 'button', class: 'btn', 'data-action': 'rec-notice-hide', onclick: () => { ctx.prefs.set('recording.authorNotice', false); hideNotice(); } }, t('rec.notice.hide')),
                h('button', { type: 'button', class: 'panel-x', 'data-action': 'rec-notice-close', 'aria-label': t('common.close'), onclick: hideNotice }, '\u00d7'));
            notice.hidden = false;
            clearTimeout(noticeTimer);
            noticeTimer = window.setTimeout(hideNotice, NOTICE_MS);
        };
        // the recording dot: first in the top-right row of buttons (builtin/top.ts, installed before this)
        const dotTime = h('span', { class: 'rec-dot-time', 'aria-hidden': 'true' }); // the running time is for the eyes: #ui is a live region
        const dot = h('button', { type: 'button', class: 'btn rec-dot', 'data-action': 'rec-dot', 'data-testid': 'rec-dot', hidden: true, 'aria-keyshortcuts': 'F9', onclick: () => toggle(true) },
            h('span', { class: 'rec-dot-i', 'aria-hidden': 'true' }), dotTime) as HTMLButtonElement;
        ui.querySelector('.top-actions')?.prepend(dot);
        /** the flight is held (pause menu, a panel): the recorder waits, the dot stops blinking */
        let held = false;

        function closeMenu(): void {
            menuOpen = false;
            folderMenu.hidden = true;
            folderBtn.setAttribute('aria-expanded', 'false');
        }

        // Outside cinema mode on a desktop the bar sits bottom right; over a long credit line (a narrow
        // window) it goes up above it. The arm card, the key card and the arm hint go above the bar
        // when they would meet it. Measured, because the credit and the cards change size by themselves.
        const overlapX = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && b.width > 0 && a.left < b.right + 8 && b.left < a.right + 8;
        const placeAbove = (): void => {
            const shown = cinemaBar.offsetParent !== null && !cinemaBar.hidden;
            if (!shown) {
                ui.classList.remove('rec-bar-up');
                return;
            }
            const body = document.body.classList;
            let lift = 0;
            if (!body.contains('cinema') && !body.contains('touch-on')) {
                ui.style.setProperty('--rec-lift', '0px');
                const credit = ui.querySelector('.attribution');
                const a = credit instanceof HTMLElement && credit.offsetParent !== null ? credit.getBoundingClientRect() : null;
                const b = cinemaBar.getBoundingClientRect();
                if (a && overlapX(a, b) && a.top < b.bottom) lift = Math.max(0, Math.round(b.bottom - a.top + 6));
            }
            ui.style.setProperty('--rec-lift', `${lift}px`);
            const bar = cinemaBar.getBoundingClientRect();
            // the cards go above the bar and above a credit line low on the screen (they printed over it)
            const credit = body.contains('touch-on') ? null : ui.querySelector('.attribution');
            const c = credit instanceof HTMLElement && credit.offsetParent !== null ? credit.getBoundingClientRect() : null;
            const top = c && c.height > 0 && c.top > innerHeight / 2 ? Math.min(bar.top, c.top) : bar.top;
            const v = `${Math.max(0, Math.round(innerHeight - top))}px`;
            if (ui.style.getPropertyValue('--cinema-top') !== v) ui.style.setProperty('--cinema-top', v);
            const cards = [...ui.querySelectorAll('.hud > .arm-card, .hud > .arm-disarm, .hud > .gate-msg')].filter((c): c is HTMLElement => c instanceof HTMLElement && c.offsetParent !== null);
            ui.classList.toggle('rec-bar-up', body.contains('cinema') || cards.some((c) => overlapX(c.getBoundingClientRect(), bar)));
        };
        new ResizeObserver(placeAbove).observe(cinemaBar);
        addEventListener('resize', placeAbove);

        /** Everything the bar shows, from the recorder's state and the store. */
        function render(): void {
            const allowed = rec.allowed;
            const recording = rec.recording;
            const cinemaOn = ctx.quality.cinema;
            const autoOn = rec.autoOn;
            recBtn.hidden = !allowed;
            recBtn.classList.toggle('on', recording);
            recBtn.disabled = rec.busy && !recording;
            recBtn.replaceChildren(recording ? t('rec.stop', { t: mmss(rec.seconds) }) : t('rec.button'), h('kbd', { 'aria-hidden': 'true' }, 'F9'));
            autoBtn.textContent = t('rec.auto');
            autoBtn.setAttribute('aria-pressed', autoOn && allowed ? 'true' : 'false');
            autoBtn.disabled = !allowed;
            autoBtn.title = allowed ? t('rec.auto.help') : t('rec.unsupported');
            // disabled, it says why in the note right under it (a disabled button shows no tooltip everywhere)
            if (allowed) autoBtn.removeAttribute('aria-describedby');
            else autoBtn.setAttribute('aria-describedby', 'rec-note');
            const name = rec.folder?.name ?? '';
            folderWrap.hidden = !allowed || !rec.canPick;
            folderBtn.textContent = !rec.folder ? `${t('rec.folder.none')} ▾` : rec.access === 'denied' ? `${t('rec.folder.noAccess', { name })} ▾` : `${t('rec.folder', { name })} ▾`;
            allowBtn.hidden = !allowed || !rec.folder || rec.access !== 'prompt';
            allowBtn.textContent = t('rec.permission', { name });
            dot.hidden = !recording;
            if (recording) {
                const time = mmss(rec.seconds);
                if (dotTime.textContent !== time) dotTime.textContent = time;
                const name = t('rec.dot', { t: time });
                if (dot.getAttribute('aria-label') !== name) { dot.setAttribute('aria-label', name); dot.title = `${name} (F9)`; }
                dot.classList.toggle('held', held);
            }
            // the latency guard measures but does not skip while a file is written (each skip is 2-3 repeated slots)
            ctx.renderer.latencyGuard.holdSkips = !rec.guardHoldOff && (recording || rec.exporting);
            // the note: why not here, else what happens now, else the last result and "Share your flight"
            const why = !rec.supported ? t('rec.unsupported') : '';
            cinemaNote.replaceChildren();
            if (why) cinemaNote.append(why);
            else if (recording) cinemaNote.append(t('rec.recording', { t: mmss(rec.seconds) }));
            else if (note) {
                cinemaNote.append(note);
                for (const f of noteOffer) cinemaNote.append(' ', h('a', { href: f.url, download: f.name, class: 'rec-offer', 'data-testid': 'rec-offer' }, t('rec.download')));
                if (rec.last && rec.last.info.files.length) cinemaNote.append(' ', h('button', { type: 'button', class: 'btn primary rec-share', 'data-action': 'rec-share', onclick: () => openFlightShare(ctx, 'video', { video: () => rec.lastFiles() }) }, t('share.video.after')));
            } else if (cinemaOn) cinemaNote.append(t('cinema.on'));
            placeAbove();
        }
        rec.onChange = render;
        // a recording started (the pilot or auto-record): the last note goes (its button would share
        // the new file under the old file's words), and the author notice comes when it is due
        rec.onStarted = () => {
            note = '';
            noteOffer = [];
            showNotice();
        };

        function savedNote(s: Saved): string {
            const i = s.info;
            const mb = (i.bytes / 1048576).toFixed(1);
            const sec = i.seconds.toFixed(1);
            const head = i.ended === 'cap' ? t('rec.memoryCap') : i.ended === 'error' ? t('rec.error', { e: i.error ?? '' }) : '';
            const where = i.where === 'folder' ? t('rec.saved', { s: sec, name: i.folder, mb }) : t('rec.savedBrowser', { s: sec, mb });
            const parts = i.files.length > 1 ? ` · ${t('rec.parts', { n: i.files.length })}` : '';
            return `${head ? `${head} ` : ''}${where}${parts} · ${t('rec.drops', { fps: i.fps, dup: i.duplicated, drop: i.dropped })}`;
        }

        /** A file was saved (Recording.onSaved: every recording and the export): the note line says so. */
        function showSaved(s: Saved): void {
            hideNotice(); // the notice was about this recording; the note line takes over

            note = savedNote(s);
            noteOffer = s.offer;
            hookCinema.last = s.info;
            render();
        }
        rec.onSaved = showSaved;
        SHARED.set(ctx, { rec, stop: () => stopRec() });

        /** activation: inside a click or a key press, where the folder's permission may be asked */
        async function startRec(activation: boolean, legacyV02 = false): Promise<string> {
            // the last note goes in rec.onStarted (every start, by hand or auto-record)
            return rec.startByHand(activation, legacyV02);
        }

        async function stopRec(): Promise<RecorderInfo | null> {
            const s = await rec.queue(() => rec.stop()); // the note: onSaved
            if (s && q.get('simradio')) {
                // test modes keep the bytes for the phase-D acceptance (accept-d.ts reads lastBytes)
                const last = await readLast();
                hookCinema.lastBytes = last ? Uint8Array.from(atob(last.b64), (c) => c.charCodeAt(0)) : null;
            }
            return s?.info ?? null;
        }

        function toggle(activation: boolean): void {
            if (!rec.allowed) return;
            if (rec.recording) void stopRec();
            else void startRec(activation).catch((e) => { note = String((e as Error)?.message ?? e); render(); });
        }

        function onAuto(): void {
            if (!rec.allowed) return;
            const on = !rec.autoOn;
            // the first time: where should the videos go? (the picker needs this click)
            if (on && !rec.folder && rec.canPick) void rec.pick();
            else if (on && rec.folder && rec.access === 'prompt') void rec.allow();
            rec.setAuto(on);
            // switched on while flying: this flight is recorded too
            if (on && ctx.session.sim.armed && !rec.recording) void rec.queue(() => rec.start({ auto: true, activation: true })).catch(() => '');
        }

        function onFolder(): void {
            if (!rec.folder) { void rec.pick(); return; }
            menuOpen = !menuOpen;
            folderMenu.hidden = !menuOpen;
            folderBtn.setAttribute('aria-expanded', String(menuOpen));
            if (menuOpen) changeBtn.focus();
        }
        addEventListener('pointerdown', (e) => { if (menuOpen && !folderWrap.contains(e.target as Node)) closeMenu(); });

        async function readLast(): Promise<{ name: string; where: string; b64: string } | null> {
            const s = rec.last;
            const f = s?.info.files[s.info.files.length - 1];
            if (!s || !f) return null;
            let blob: Blob | null = null;
            const offered = s.offer.find((o) => o.name === f.name);
            if (offered) blob = await (await fetch(offered.url)).blob();
            else if (rec.folder) blob = await (await rec.folder.getFileHandle(f.name)).getFile();
            if (!blob) return null;
            const b = new Uint8Array(await blob.arrayBuffer());
            let s2 = '';
            for (let i = 0; i < b.length; i += 0x8000) s2 += String.fromCharCode(...b.subarray(i, i + 0x8000));
            return { name: f.name, where: offered ? s.info.where : 'folder', b64: btoa(s2) };
        }

        // ------------------------------------------------------------------ cinema mode
        function toggleCinema(): void {
            const on = !ctx.quality.cinema;
            document.body.classList.toggle('cinema', on);
            ctx.quality.setCinema(on);
            ctx.renderer.setDetail(on ? 'final' : 'auto');
            ctx.quality.apply();
            render();
        }

        // ------------------------------------------------------------------ frames, flight events, pauses
        // each frame on the slot of the display frame it is for (its rAF time), not of the moment its
        // work ended: a late callback otherwise takes the next frame's slot and leaves a repeat (W4-1)
        ctx.renderer.app.on('frameend', () => rec.frame(stampAtEnd ? performance.now() : ctx.renderer.frameTime));
        let shown = 0;
        let placed = 0;
        ctx.events.on('frame', ({ now }) => {
            rec.tick(now);
            // the running time on the bar, twice a second
            if (rec.recording && now - shown > 500) { shown = now; render(); }
            // the cards around the bar come and go by themselves (arming, the key card)
            if (now - placed > 250) { placed = now; placeAbove(); }
        });
        ctx.events.on('sim', (e) => rec.onSim(e, performance.now(), !!navigator.userActivation?.isActive));
        ctx.events.on('pause', ({ on }) => {
            rec.pause('flight', on);
            held = on;
            render();
            // Resume (a click or P) is a user activation: the folder's permission can be asked there
            if (!on && rec.autoOn && rec.folder && rec.access === 'prompt' && navigator.userActivation?.isActive) void rec.allow();
        });
        // another scene in the same page (E.4): this scene's recording is finished first (its credit is in every frame)
        ctx.events.on('session', () => {
            hideNotice();
            rec.rules.reset();
            if (rec.recording) void stopRec();
            else render();
        });
        // a recording, or one being saved, is lost when the tab goes (nothing reaches the disk before
        // the file is closed): the browser asks before leaving then
        addEventListener('beforeunload', (e) => {
            if (rec.recording || rec.busy) e.preventDefault();
        });
        document.addEventListener('visibilitychange', () => {
            rec.pause('hidden', document.visibilityState === 'hidden');
            if (document.visibilityState === 'visible') void rec.refreshAccess();
        });
        ctx.prefs.onChange((c) => {
            // the folder's name was reset (Settings: reset, an imported file without it): its handle goes too
            if (c.id === 'recording.folder' && c.value === null && rec.folder) void rec.forget();
            if (c.id === 'recording.auto' || c.id === 'recording.folder') render();
        });

        ctx.keys.on('record.toggle', recordAction(toggle));
        ctx.menu.add({ id: 'pause.cinema', action: null, labelKey: 'pause.cinema', order: 100, section: 'tools', run: toggleCinema });
        ctx.menu.add({
            id: 'pause.record', action: 'record.toggle', labelKey: 'rec.menu', order: 101, section: 'tools', run: (gesture) => toggle(gesture), enabled: () => rec.allowed,
            label: () => (rec.recording ? t('rec.menu.stop', { t: mmss(rec.seconds) }) : t('rec.menu.start'))
        });

        // ------------------------------------------------------------------ test hook
        const hookCinema: NonNullable<TestHook['cinema']> = {
            on: () => ctx.quality.cinema,
            toggle: toggleCinema,
            canRecord: rec.allowed,
            start: () => startRec(true),
            stop: stopRec,
            last: null,
            lastBytes: null,
            creditStripStd: () => rec.creditStripStd
        };
        ctx.hook.cinema = hookCinema;
        const recHook: RecHook = {
            rec,
            state: () => ({
                allowed: rec.allowed, showcase: !!ctx.scene.meta, credit: creditOf(), notice: notice.hidden ? null : notice.querySelector('.rec-notice-text')?.textContent ?? null,
                supported: rec.supported, canPick: rec.canPick,
                recording: rec.recording, autoRun: rec.autoRun, auto: rec.autoOn, seconds: rec.seconds, busy: rec.busy,
                folder: rec.folder?.name ?? null, access: rec.access, pendingStopAt: rec.rules.pendingStopAt,
                barHidden: cinemaBar.hidden, barShown: cinemaBar.offsetParent !== null, recHidden: recBtn.hidden,
                dotShown: !dot.hidden && dot.getClientRects().length > 0, dotText: dot.hidden ? null : dot.getAttribute('aria-label'),
                autoDisabled: autoBtn.disabled, autoPressed: autoBtn.getAttribute('aria-pressed'), autoTitle: autoBtn.title,
                folderChip: folderWrap.hidden ? null : folderBtn.textContent, allowChip: allowBtn.hidden ? null : allowBtn.textContent,
                note: cinemaNote.textContent, last: rec.last?.info ?? null, offers: rec.last?.offer.map((o) => ({ name: o.name, bytes: o.bytes })) ?? []
            }),
            useFolder: (dir) => rec.useFolder(dir),
            setAuto: (on) => rec.setAuto(on),
            start: (o) => startRec(true, o?.control === 'v02'),
            stop: stopRec,
            readLast,
            setSplitMin: (min) => { rec.splitMinOverride = min; },
            setStamp: (at) => { stampAtEnd = at === 'end'; },
            setGuardHold: (on) => { rec.guardHoldOff = !on; render(); }
        };
        (ctx.hook as TestHook & { rec?: RecHook }).rec = recHook;

        render();
        void rec.load();
    }
};
