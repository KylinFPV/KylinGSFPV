// Controls screen and the radio setup wizard. Every decision lives in @gsfpv/input
// (CalibrationWizard); this file only draws its state and passes the pilot's presses on.
// Wizard v3 is paced by the pilot: every step is Start (the big green button, Enter or Space),
// the move, a visible result, then Next. Nothing here advances a screen by itself. Each screen has
// one instruction on a drawing of a radio (which stick, which way, how far it has gone), live
// channel bars, a hint with numbers when a press is refused, and a way out on every screen (Back,
// Start again, and Close / Esc, which leaves the whole screen with nothing changed). The radio in
// use gets Recalibrate, Reverse channels and Switches (ui/switches.ts: which channel arms, sets the
// flight mode or runs an action; v0.7) at the top, so none hides behind "connect a device".
import './wizard.css';
import { ArmLatch, CalibrationWizard, STEP_IDS, STICK_MODES, TUNING, channelOrder, keepOwnSetup, knownOffer, knownProfile, profileInMode, profileToSave, resolveInput } from '@gsfpv/input';
import type { ArmSource, Fn, Hint, KnownMatch, Profile, RawFrame, StepResult, StickMode, Verdict, WizardState } from '@gsfpv/input';
import { h, clear } from './dom';
import { t } from '../i18n';
import { HidSource, hidDisplayName } from '../devices/hid';
import { DjiRc2Device, hasStickChannel, namesRc2, tellWhenLost } from '../devices/dji-rc2-source';
import type { UsbDeviceLike, UsbHub } from '../devices/dji-rc2-source';
import { GamepadSource, gamepadKey } from '../devices/gamepad';
import { autoRoute } from '../devices/auto-route';
import type { PadSeenNow } from '../devices/auto-route';
import { choiceOffer, recogniseSource } from '../devices/known';
import { saveProfile, profileFor, loadProfiles, downloadProfile, parseProfile, getStickMode, setStickMode } from '../controls';
import { radioArt, sideOf, knobsFrom, tickIcon } from './radio-art';
import type { ArtState, ArtTarget } from './radio-art';
import { modeSwitchRow, modeRowKey } from './mode-switch-row';
import { throttleStyleRow } from './throttle-style-row';
import { usbLookBlock } from './usb-look-block';
import type { UsbLookBlock } from './usb-look-block';
import { SwitchesView } from './switches';
import { knownNameNote, knownNote, knownOfferBlock, knownPanel } from './known-panel';
import { LinkReadout, drawFrame, rateOf } from './device-rate';
import type { DeviceRate } from './device-rate';

export type SourceKind = 'hid' | 'gamepad' | 'touch' | 'keyboard';

/** this browser has a saved DJI RC 2 setup (the helper route is offered from the start, usb-look.ts helperOffered) */
function savedRc2(): boolean {
    return namesRc2(savedKeys());
}

/** the keys of the setups saved in this browser */
function savedKeys(): string[] {
    try { return Object.keys(loadProfiles()); } catch { return []; }
}

export interface RadioChoice {
    kind: SourceKind;
    profile: Profile | null;
    hid?: HidSource;
    gamepad?: GamepadSource;
}

export interface RadioScreenOptions {
    /** The first open right after the scan loaded: the device choice asks "The scan is ready. How
     *  will you fly?". Left out: true for the first Controls screen of this page (a new scan is a
     *  new page, and main.ts opens Controls as soon as the scan is in). */
    firstOpen?: boolean;
    /** 'switches': open on the Switches view of the radio in use (Settings' link); the device choice when there is none. */
    view?: 'switches';
    /** "My controller is not in the list": open the report form with this text (app/input.ts); left out, no send action. */
    report?: (text: string) => void;
}

type Subscribe = (cb: (f: RawFrame) => void) => void;
type Device = HidSource | GamepadSource;
type Cmd = () => Verdict | boolean | void;

/**
 * A setup screen for a recognised controller (@gsfpv/input known-devices.ts): `match` names it and
 * resolves its controls on this path; `fresh` = its known profile, shown for checking before it was
 * ever saved (the "Recognised" note), not a saved setup checked again.
 */
interface KnownOpts { match?: KnownMatch | null; fresh?: boolean }

/** Which known controller a device of the Controls screen is, if any (devices/known.ts: USB ids and descriptor, or the Gamepad API id and counts). */
const recogniseDevice = (kind: SourceKind, dev: Device | undefined): KnownMatch | null => recogniseSource(kind, dev);

let screensOpened = 0; // per page: tells the first open after loading from later ones

const FN4: Fn[] = ['throttle', 'yaw', 'pitch', 'roll'];
const FN_LETTER: Record<Fn | 'arm', string> = { throttle: 'T', yaw: 'R', pitch: 'E', roll: 'A', arm: 'ARM' };
// one bouncing press must not press Start and then Next of the stage it opened (spec 5.3)
const KEY_GUARD_MS = 300;
const GAUGE_TEXT_MS = 150; // the "further: 45 %" line: readable, not flickering
const REFUSAL_MS = 4000; // a refused press keeps its answer on screen at least this long
const CENTRE_TOL = 0.15; // calib.ts CENTRE_TOL: a stick counts as let go within this of its middle
const END_TOL = 0.10; // calib.ts END_TOL: a stick counts as at its end within this of it

const isFn = (w: string): w is Fn => w === 'roll' || w === 'pitch' || w === 'throttle' || w === 'yaw';

function hintText(hint: Hint): string {
    const p: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(hint.params)) p[k] = k === 'fn' ? t(`wizard.axis.${v}`) : v;
    // the arm hints name a channel ({ch}) or, for a gamepad, a button ({btn}): its own wording
    const key = hint.key === 'wizard.hint.arm.wasOn' && p.btn !== undefined && p.ch === undefined ? 'wizard.hint.arm.wasOnBtn' : hint.key;
    return t(key, p);
}

/** How a live arm channel reads, for the pick list: the value in % of -100..+100. */
function levelText(v: number): string {
    if (!Number.isFinite(v)) return '';
    const p = Math.round(Math.max(-1, Math.min(1, v)) * 100);
    return `${p > 0 ? '+' : ''}${p} %`;
}

function isTyping(el: EventTarget | null): boolean {
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);
}

function setText(el: Element, s: string): void {
    // assigning the same text again would make screen readers repeat it
    if (el.textContent !== s) el.textContent = s;
}

function toggle(el: Element, name: string, on: boolean): void {
    if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
}

function pct(v: number): string {
    return `${(Math.max(0, Math.min(1, v)) * 100).toFixed(1)}%`;
}

/** A live bar: throttle filled from the left (0..100 %), the others from the middle. */
function setBar(fill: HTMLElement, v: number, fromLeft: boolean): void {
    const x = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : fromLeft ? -1 : 0;
    if (fromLeft) { fill.style.left = '0'; fill.style.width = pct((x + 1) / 2); }
    else { fill.style.left = pct(0.5 + Math.min(0, x) / 2); fill.style.width = pct(Math.abs(x) / 2); }
}

/** The arm step ended with Skip: Space / the on-screen button, no switch. */
function armKeyResult(st: WizardState): boolean {
    return st.id === 'arm' && st.stage === 'done' && st.result?.kind === 'arm' && st.result.source.kind === 'key';
}

function armText(src: ArmSource | null): string {
    if (!src) return '-';
    return src.kind === 'key' ? t('wizard.armSource.key') : t(`wizard.armSource.${src.kind}`, { n: src.n });
}

/** Where a channel rests against its collected range: in the middle, at an end, or parked between. */
function restOf(c: { v: number; lo: number; hi: number }): 'centred' | 'end' | 'parked' | null {
    if (!Number.isFinite(c.lo) || !Number.isFinite(c.hi) || c.hi < c.lo) return null;
    const half = Math.max(0.05, (c.hi - c.lo) / 2);
    const d = Math.abs(c.v - (c.hi + c.lo) / 2) / half;
    return d <= CENTRE_TOL ? 'centred' : d >= 1 - END_TOL ? 'end' : 'parked';
}

export class RadioScreen {
    readonly root: HTMLDivElement;
    private body: HTMLDivElement;
    onDone: ((c: RadioChoice) => void) | null = null;
    /** Close (x) or Esc on any screen: leave with nothing changed. The caller removes the screen;
     *  remove() gives the radio in use its frame callback back. */
    onClose: (() => void) | null = null;
    /** RadioScreenOptions.report */
    private readonly report: ((text: string) => void) | undefined;
    wizard: CalibrationWizard | null = null;
    private hid: HidSource;
    private gp: GamepadSource;
    private current: RadioChoice | null;
    private curDev: Device | undefined; // the radio in use (with a profile), if any
    private curOnFrame: Device['onFrame'] = null; // its callback before this screen borrowed it
    private firstOpen: boolean;
    private owned = new Set<Device>(); // opened here: closed on remove() unless handed over
    private handed: Device | null = null;
    private chosen = false; // onDone was called: the flight now listens to that choice
    private gen = 0; // bumps on every screen change: stale frame callbacks and loops stop
    private raf = 0;
    private timer = 0;
    private mode: StickMode = getStickMode();
    private primary: HTMLButtonElement | null = null; // the big green button of the wizard screen
    private guardUntil = 0; // Enter / Space do nothing until then (KEY_GUARD_MS after a stage change)
    private wzBack: (() => void) | null = null; // Back of the wizard screen (Backspace)
    private usb: UsbLookBlock | null = null; // the DJI part of the device choice (its quiet helper watch stops with the choice)
    private autoDone = false; // the device choice looked for granted devices once (lane connect C2: autoFind)
    private hidStatusEl: HTMLElement | null = null; // the device choice's HID status line (the pad watch may open a HID device)
    private padsSeen = new Set<string>(); // pads the pad watch opened by itself: Back from their wizard does not reopen it
    private connectStep: 'hid' | 'dji' = 'hid'; // Connect my controller: the next chooser

    constructor(parent: HTMLElement, current: RadioChoice | null = null, opts: RadioScreenOptions = {}) {
        this.current = current;
        this.hid = current?.hid ?? new HidSource();
        this.gp = current?.gamepad ?? new GamepadSource();
        this.curDev = current?.profile ? (current.kind === 'hid' ? current.hid : current.kind === 'gamepad' ? current.gamepad : undefined) : undefined;
        this.curOnFrame = this.curDev?.onFrame ?? null;
        this.firstOpen = opts.firstOpen ?? screensOpened === 0;
        this.report = opts.report;
        screensOpened++;
        this.body = h('div', { class: 'radio-body' });
        this.root = h('div', { class: 'screen radio interactive', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'radio-title' }, this.body);
        parent.append(this.root);
        addEventListener('keydown', this.onKey, { capture: true });
        if (opts.view === 'switches' && current?.profile && this.curDev) this.openSwitches(current);
        else this.choose();
    }

    /** Leave the screen with nothing changed (x and Esc on every screen). */
    close(): void {
        if (this.onClose) { this.onClose(); return; }
        // not wired (a test page): keep the radio in use, or step back to the device choice
        if (!this.keepCurrent() && this.wizard) this.choose();
    }

    /** Hand the radio in use back unchanged; false when there is none. */
    private keepCurrent(): boolean {
        const cur = this.current;
        if (!cur || !this.curDev) return false;
        this.handed = this.curDev;
        this.done(cur);
        return true;
    }

    private done(c: RadioChoice): void {
        this.chosen = true;
        this.onDone?.(c);
    }

    private closeBtn(): HTMLButtonElement {
        return h('button', { type: 'button', class: 'panel-x', 'aria-label': t('wizard.btn.close'), 'aria-keyshortcuts': 'Escape', title: `${t('wizard.btn.close')} (Esc)`, 'data-action': 'radio-close', onclick: () => this.close() }, '×');
    }

    private onKey = (e: KeyboardEvent): void => {
        const c = e.code;
        // the flight shortcuts (pause, respawn, arm) must not act behind this screen
        if (c === 'Escape' || c === 'Backspace' || c === 'KeyP' || c === 'KeyR' || c === 'Space') e.stopPropagation();
        if (c === 'Escape') {
            e.preventDefault();
            this.close();
        } else if (c === 'Backspace' && this.wizard && !isTyping(e.target)) {
            e.preventDefault();
            if (!e.repeat) this.wzBack?.();
        } else if ((c === 'Enter' || c === 'NumpadEnter' || c === 'Space') && this.wizard) {
            this.onEnter(e);
        }
    };

    /** Enter or Space on the wizard: the green button, unless another control has the focus (then
     *  the browser's own activation runs). Never a repeat, never right after a stage change. */
    private onEnter(e: KeyboardEvent): void {
        e.stopPropagation();
        // not even the focused button's own activation: the press that opened this stage bounced
        if (performance.now() < this.guardUntil) { e.preventDefault(); return; }
        if (e.repeat) { e.preventDefault(); return; }
        const p = this.primary;
        const el = e.target instanceof Element ? e.target : null;
        const other = !!el && el !== p && el.closest('button, a[href], input, select, textarea, summary, [contenteditable="true"]') !== null;
        if (other) return;
        e.preventDefault(); // Space would scroll; Enter on the focused primary would click it twice
        if (p && p.isConnected && !p.disabled) p.click();
    }

    /** Stop the current screen: its loops, timers and the previous wizard's frame callback. */
    private leave(): void {
        this.gen++;
        cancelAnimationFrame(this.raf);
        clearInterval(this.timer);
        this.wizard = null;
        this.primary = null;
        this.wzBack = null;
        this.usb?.stop();
        this.usb = null;
        clear(this.body);
    }

    private choose(): void {
        this.leave();
        // a radio opened here and then cancelled: let it go, picking it again asks the browser anew
        for (const d of this.owned) if (d instanceof HidSource) { d.onFrame = null; d.close(); this.owned.delete(d); }
        this.root.setAttribute('aria-labelledby', 'radio-title');
        const hidOk = HidSource.supported();
        // the accent goes to the best way that works here: no WebHID (phones, Firefox, Safari) means
        // touch sticks on a touch screen, a gamepad elsewhere; a greyed-out green button looked tappable
        const best: SourceKind = hidOk ? 'hid' : matchMedia('(pointer: coarse)').matches ? 'touch' : 'gamepad';
        // "Connect my controller" is the main road; the accent stays on touch where nothing else works
        const cls = (k: SourceKind): string => (!this.curDev && k === best && k === 'touch' ? 'btn primary' : 'btn');
        const gpRate = h('span', { class: 'muted small' });
        const hidStatus = h('p', { class: 'muted small radio-status', role: 'status' });
        const cur = this.current;
        const curDev = this.curDev;
        this.body.append(h('div', { class: 'radio-head' },
            h('div', {}, h('h1', { id: 'radio-title' }, t('radio.title')),
                this.firstOpen ? h('p', { class: 'radio-ask' }, t('loading.readyAsk')) : null),
            this.closeBtn()));
        if (cur && cur.profile && curDev) {
            // the radio in use: fly on, recalibrate it or reverse a channel, without connecting again.
            // A recognised controller flying a setup from before it was recognised (choiceOffer): its
            // known setup is offered first (the load opens this screen for it, app/input.ts); Fly
            // flies on with nothing changed and the offer comes again, its two buttons decide
            const kn = choiceOffer(cur);
            this.body.append(h('div', { class: 'radio-current' },
                h('p', { class: 'radio-cur-name' }, t('radio.connected', { name: cur.profile.deviceName })),
                h('p', { class: 'muted small' }, t('radio.rate', { hz: Math.round(curDev.rateHz) })),
                kn ? knownOfferBlock(kn.match.device, { use: () => this.useKnownCurrent(cur, kn.offer, kn.match), keep: () => this.keepOwnCurrent(cur, kn.match) }) : null,
                // the left stick: in the centre (camera drone) or from zero (FPV), lane center-throttle
                throttleStyleRow(cur.profile).el,
                h('div', { class: 'actions' },
                    h('button', { type: 'button', class: kn ? 'btn' : 'btn primary', 'data-action': 'radio-keep', onclick: () => this.keepCurrent() }, t('common.fly')),
                    h('button', { type: 'button', class: 'btn', 'data-action': 'radio-setup', onclick: () => this.setupCurrent(cur) }, t('radio.recalibrate')),
                    h('button', { type: 'button', class: 'btn', 'data-action': 'radio-reverse', onclick: () => this.checkCurrent(cur) }, t('radio.reverse')),
                    h('button', { type: 'button', class: 'btn', 'data-action': 'radio-switches', onclick: () => this.openSwitches(cur) }, t('switches.open')))));
        }
        // lane connect C2: one action for every controller (connectAny); the ways below stay for those who know them
        const connectSay = h('p', { class: 'muted small radio-status', role: 'status', 'data-testid': 'radio-connect-say' });
        const connectBtn = h('button', { type: 'button', class: this.curDev ? 'btn' : 'btn primary big', 'data-action': 'radio-connect',
            onclick: () => void this.connectAny(connectBtn, connectSay, hidStatus, gpRate) }, t(this.connectStep === 'dji' ? 'usb.connect.dji' : 'usb.connect.go'));
        this.body.append(h('div', { class: 'choice radio-connect', 'data-testid': 'radio-connect' },
            connectBtn, h('p', { class: 'muted small' }, t('usb.connect.hint')), connectSay));
        const usb = usbLookBlock(this.report, (d) => { tellWhenLost(d); void this.connectHid(hidStatus, gpRate, d as unknown as HIDDevice); }, { helper: savedRc2() });
        this.usb = usb;
        this.body.append(
            h('div', { class: 'choice' },
                h('button', { type: 'button', class: cls('hid'), disabled: !hidOk, onclick: () => void this.connectHid(hidStatus, gpRate) }, t('radio.hid')),
                h('p', { class: 'muted small' }, hidOk ? t('radio.hidHint') : t('preflight.noHid')),
                hidStatus),
            h('div', { class: 'choice' },
                h('button', { type: 'button', class: cls('gamepad'), onclick: () => this.connectGamepad(gpRate) }, t('radio.gamepad')),
                h('p', { class: 'muted small' }, t('radio.moveStick'), ' ', gpRate)),
            h('div', { class: 'choice' },
                h('button', { type: 'button', class: cls('touch'), onclick: () => this.done({ kind: 'touch', profile: null }) }, t('radio.touch')),
                h('p', { class: 'muted small' }, t('radio.touchHint'))),
            h('div', { class: 'choice' },
                h('button', { type: 'button', class: 'btn', 'data-action': 'radio-keyboard', onclick: () => this.done({ kind: 'keyboard', profile: null }) }, t('radio.keyboard')),
                h('p', { class: 'muted small' }, t('radio.keyboardHint'))),
            h('p', { class: 'muted small' }, t('radio.real')),
            // lane rc2: a DJI RC 2 whose stick channel answered goes the HID way (wizard, check screen, profile)
            // (review R10: tellWhenLost makes an unplug or a closed bridge say one line on the flight view)
            usb.el
        );
        (this.body.querySelector<HTMLElement>('.btn.primary:not([disabled])') ?? this.body.querySelector<HTMLElement>('.btn:not([disabled])'))?.focus({ preventScroll: true });
        this.hidStatusEl = hidStatus;
        this.watchPads(gpRate);
        if (!this.curDev && !this.autoDone) { this.autoDone = true; void this.autoFind(hidStatus, gpRate); }
    }

    /**
     * Lane connect C2 (a): what the page may open with no press and no question, once per screen: a HID controller this
     * site was granted before, a granted DJI RC 2 over WebUSB, else (a saved RC 2 setup) the helper program when Chrome
     * already allows the page to reach it. Each goes the way a picked device goes (connectHid: check screen or wizard).
     */
    private async autoFind(hidStatus: HTMLElement, gpRate: HTMLElement): Promise<void> {
        const gen = this.gen;
        const nav = (typeof navigator !== 'undefined' ? navigator : {}) as { hid?: { getDevices(): Promise<HIDDevice[]> }; usb?: Partial<UsbHub> };
        const hidList = HidSource.supported() ? await nav.hid?.getDevices().catch(() => [] as HIDDevice[]) ?? [] : [];
        if (gen !== this.gen) return;
        if (hidList.length) {
            // review CN-4: the route with the saved setup; a pad already shown with its own saved setup is left to the pad watch
            const r = autoRoute({ pad: this.padNow(), hid: hidList, saved: savedKeys() });
            if (r?.kind === 'hid') { void this.connectHid(hidStatus, gpRate, hidList[r.index]); return; }
            if (r?.kind === 'pad') return;
        }
        const usbList: UsbDeviceLike[] = nav.usb?.getDevices ? await nav.usb.getDevices().catch(() => [] as UsbDeviceLike[]) : [];
        if (gen !== this.gen) return;
        for (const d of usbList.filter(hasStickChannel)) {
            const rc = new DjiRc2Device(d);
            try {
                await rc.open();
            } catch {
                continue; // claimed by DJI's driver or silent: the helper below, or a press
            }
            if (gen !== this.gen) { void rc.close(); return; }
            tellWhenLost(rc);
            void this.connectHid(hidStatus, gpRate, rc as unknown as HIDDevice);
            return;
        }
        if (gen === this.gen && this.usb && (savedRc2() || usbList.some(hasStickChannel))) void this.usb.quietHelper();
    }

    /**
     * Lane connect C2 (b) "Connect my controller": the browser's HID chooser (radios and game controllers); nothing
     * picked there, Chrome's USB chooser for DJI controllers (no HID part), which routes by itself (usb-look-block
     * pickDji: the stick channel, else the helper program). Chrome opens a chooser only right after a press: when the
     * second one cannot open at once, the button asks for one more press.
     */
    private async connectAny(btn: HTMLButtonElement, say: HTMLElement, hidStatus: HTMLElement, gpRate: HTMLElement): Promise<void> {
        say.textContent = '';
        let after = false;
        if (this.connectStep === 'hid' && HidSource.supported()) {
            const picked = await this.connectHid(hidStatus, gpRate);
            if (picked) return;
            after = true;
        }
        const usb = this.usb;
        if (!usb) return;
        const r = await usb.pickDji(after);
        if (r === 'gesture') {
            this.connectStep = 'dji';
            btn.textContent = t('usb.connect.dji');
            say.textContent = t('usb.connect.again');
            return;
        }
        this.connectStep = 'hid';
        btn.textContent = t('usb.connect.go');
        if (r === 'none') say.textContent = t('usb.connect.none');
        else if (r === 'noapi') say.textContent = HidSource.supported() ? t('usb.connect.none') : t('usb.connect.noApi');
        else say.textContent = t('usb.connect.below'); // review CN-5: the look and the next step are in the block below (brought into view)
    }

    /**
     * The device choice's pad watch: a recognised controller on the Gamepad API (the DJI: a stick moved
     * makes the browser show it) opens its check screen by itself, plugged in, nothing to click (the
     * owner's item 4). Only while no radio is in use. A pick of the pilot stops it (connectHid,
     * connectGamepad: a pad shown while the WebHID chooser is open must not take over), a chooser
     * closed with no device starts it again.
     */
    private watchPads(gpRate: HTMLElement): void {
        clearInterval(this.timer);
        if (this.curDev) return;
        const gen = this.gen;
        this.timer = window.setInterval(() => {
            if (gen !== this.gen) return;
            const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
            for (const p of pads) {
                // lane connect C2: any pad the browser shows (it does after a stick move or a button) opens by
                // itself, a recognised one on its known setup, another in the wizard; once per pad and screen
                if (!p || p.connected === false || this.padsSeen.has(`${p.index}:${p.id}`)) continue;
                this.padsSeen.add(`${p.index}:${p.id}`);
                clearInterval(this.timer);
                void this.openFoundPad(p, gpRate);
                return;
            }
        }, 250);
    }

    /** A pad on the Gamepad API, as autoRoute sees it (its key, named by a known controller table or not). */
    private padNow(p?: Gamepad): PadSeenNow | null {
        const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
        const g = p ?? pads.find((x): x is Gamepad => !!x && x.connected !== false) ?? null;
        if (!g) return null;
        const info = { id: g.id, axes: { length: g.axes.length }, buttons: { length: g.buttons.length } };
        return { key: gamepadKey(g), known: !!recogniseSource('gamepad', { info: () => info } as never) };
    }

    /**
     * The pad watch found a pad. Review CN-4: an FPV radio shows on the Gamepad API by itself when it is plugged in, and
     * the same radio granted to this site over WebHID has its setup saved under its HID key: that route opens (check
     * screen), not a new gamepad wizard.
     */
    private async openFoundPad(p: Gamepad, gpRate: HTMLElement): Promise<void> {
        const gen = this.gen;
        const nav = (typeof navigator !== 'undefined' ? navigator : {}) as { hid?: { getDevices(): Promise<HIDDevice[]> } };
        const hidList = HidSource.supported() ? await nav.hid?.getDevices().catch(() => [] as HIDDevice[]) ?? [] : [];
        if (gen !== this.gen) return;
        const r = autoRoute({ pad: this.padNow(p), hid: hidList, saved: savedKeys() });
        if (r?.kind === 'hid' && this.hidStatusEl) { void this.connectHid(this.hidStatusEl, gpRate, hidList[r.index]); return; }
        this.bindPad(p);
        this.connectGamepad(gpRate);
    }

    /**
     * Point the screen's Gamepad API source at pad `p` (the pad watch found a recognised controller).
     * A source never switches pads once bound (GamepadSource.pad), so one bound to another pad (the
     * pilot picked "Gamepad" with an Xbox pad, then went Back) or the radio in use's own source is not
     * re-aimed: the recognised pad gets a new source, and one opened here is stopped. An unbound one
     * opened here is aimed at it.
     */
    private bindPad(p: Gamepad): void {
        const g = this.gp;
        if (g.index === p.index && g.id === p.id) return;
        const free = g !== this.current?.gamepad && g.index < 0 && !g.id;
        if (!free) {
            if (this.owned.has(g)) { g.onFrame = null; g.stop(); this.owned.delete(g); }
            this.gp = new GamepadSource();
        }
        this.gp.index = p.index;
        this.gp.id = p.id;
    }

    /** "Recalibrate" on the radio that is already in use. */
    private setupCurrent(cur: RadioChoice): void {
        const name = cur.profile?.deviceName ?? 'radio';
        if (cur.kind === 'hid' && cur.hid) {
            const d = cur.hid;
            this.hid = d;
            this.runWizard(d.key, name, (cb) => { d.onFrame = cb; }, rateOf(d), 'hid', recogniseDevice('hid', d));
        } else if (cur.kind === 'gamepad' && cur.gamepad) {
            const g = cur.gamepad;
            this.gp = g;
            this.runWizard(g.key, name, (cb) => { g.onFrame = cb; }, rateOf(g), 'gamepad', recogniseDevice('gamepad', g));
        }
    }

    /** "Reverse channels" on the radio in use: its setup on the check screen, where each line has a
     *  Reverse toggle. A copy: Close leaves the profile in use untouched, Fly saves the copy. */
    private checkCurrent(cur: RadioChoice): void {
        if (!cur.profile) return;
        const p = structuredClone(cur.profile);
        if (cur.kind === 'hid' && cur.hid) {
            const d = cur.hid;
            this.hid = d;
            this.mount(CalibrationWizard.resume(p), d.key, p.deviceName, (cb) => { d.onFrame = cb; }, rateOf(d), 'hid', p, { match: recogniseDevice('hid', d) });
        } else if (cur.kind === 'gamepad' && cur.gamepad) {
            const g = cur.gamepad;
            this.gp = g;
            this.mount(CalibrationWizard.resume(p), g.key, p.deviceName, (cb) => { g.onFrame = cb; }, rateOf(g), 'gamepad', p, { match: recogniseDevice('gamepad', g) });
        }
    }

    /** The offer's "Use the known setup" on the radio in use: the known setup on its check screen (Fly there saves it, as for a new controller). */
    private useKnownCurrent(cur: RadioChoice, offer: Profile, match: KnownMatch): void {
        const p = structuredClone(offer);
        const name = match.device.name;
        if (cur.kind === 'hid' && cur.hid) {
            const d = cur.hid;
            this.hid = d;
            this.mount(CalibrationWizard.resume(p), d.key, name, (cb) => { d.onFrame = cb; }, rateOf(d), 'hid', p, { match, fresh: true });
        } else if (cur.kind === 'gamepad' && cur.gamepad) {
            const g = cur.gamepad;
            this.gp = g;
            this.mount(CalibrationWizard.resume(p), g.key, name, (cb) => { g.onFrame = cb; }, rateOf(g), 'gamepad', p, { match, fresh: true });
        }
    }

    /** The offer's "Keep my setup" on the radio in use: saved with the device's table and id (keepOwnSetup: not offered again), flown at once. */
    private keepOwnCurrent(cur: RadioChoice, match: KnownMatch): void {
        if (!cur.profile) return;
        const p = keepOwnSetup(cur.profile, match);
        saveProfile(p);
        this.handed = this.curDev ?? null;
        this.done({ ...cur, profile: p });
    }

    /**
     * "Switches" on the radio in use: its channel functions, with its own frames lent to the view. Save
     * flies with the new profile (saved for this device); Cancel goes back to the device choice.
     */
    private openSwitches(cur: RadioChoice): void {
        const dev = cur.kind === 'hid' ? cur.hid : cur.kind === 'gamepad' ? cur.gamepad : undefined;
        if (!cur.profile || !dev || (cur.kind !== 'hid' && cur.kind !== 'gamepad')) return;
        this.leave();
        const gen = this.gen;
        const view = new SwitchesView({
            profile: structuredClone(cur.profile),
            kind: cur.kind,
            close: this.closeBtn(),
            onSave: (p) => {
                saveProfile(p);
                this.handed = dev;
                this.done({ ...cur, profile: p });
            },
            onCancel: () => this.choose()
        });
        this.root.setAttribute('aria-labelledby', 'radio-title');
        this.body.append(view.el);
        dev.onFrame = (f) => { if (gen === this.gen) view.frame(f); };
        const rate = rateOf(dev);
        const loop = (): void => {
            if (gen !== this.gen) return;
            drawFrame(rate, () => view.live());
            this.raf = requestAnimationFrame(loop);
        };
        this.raf = requestAnimationFrame(loop);
        view.el.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true });
    }

    /** `pre`: a device already chosen (the DJI RC 2 from the USB helper, lane rc2); left out, the WebHID chooser. */
    private async connectHid(status: HTMLElement, gpRate: HTMLElement, pre?: HIDDevice): Promise<boolean> {
        clearInterval(this.timer); // the pilot chose: the device choice's pad watch stops (watchPads())
        const gen = this.gen;
        const src = new HidSource();
        this.owned.add(src);
        try {
            const d = pre ?? await src.request();
            if (gen !== this.gen) return !!d;
            if (!d) { this.watchPads(gpRate); return false; } // the chooser closed with no device: back to the choice as it was
            await src.open(d);
            status.className = 'muted small radio-status';
            status.textContent = t('wizard.say.connect');
            // wait for the first report so the fingerprint includes the report length
            await new Promise<void>((res) => { src.onFrame = () => { src.onFrame = null; res(); }; setTimeout(res, 1500); });
            if (gen !== this.gen) return true;
            this.hid = src;
            // a recognised controller by its maker's name (Windows calls the DJI only "HID Interface")
            const match = recogniseDevice('hid', src);
            const name = match?.device.mapping ? match.device.name : hidDisplayName(d);
            const sub: Subscribe = (cb) => { src.onFrame = cb; };
            this.open(src.key, name, sub, rateOf(src), 'hid', match);
            return true;
        } catch (e) {
            if (gen !== this.gen) return true;
            status.className = 'error small radio-status';
            status.textContent = String((e as Error).message ?? e);
            this.watchPads(gpRate); // still on the choice: the same controller on the Gamepad API may work
            return true;
        }
    }

    private connectGamepad(rate: HTMLElement): void {
        clearInterval(this.timer); // the pilot chose: the device choice's pad watch stops (watchPads())
        const gp = this.gp;
        if (gp !== this.current?.gamepad) this.owned.add(gp);
        gp.start();
        rate.textContent = t('wizard.waiting');
        const gen = this.gen;
        let started = false;
        gp.onFrame = () => {
            if (gen !== this.gen) return;
            rate.textContent = t('radio.rate', { hz: Math.round(gp.rateHz) });
            if (started) return;
            started = true;
            const sub: Subscribe = (cb) => { gp.onFrame = cb; };
            const match = recogniseDevice('gamepad', gp);
            this.open(gp.key, match?.device.mapping ? match.device.name : gp.id || 'gamepad', sub, rateOf(gp), 'gamepad', match);
        };
    }

    /**
     * A device just connected: its saved setup shown for checking (never handed over blindly); else a
     * recognised controller's known setup on the same check screen (nothing to assign: the pilot moves
     * each control to confirm it and presses Fly); else the setup wizard (told about a controller
     * recognised by name only, as an EdgeTX radio).
     */
    private open(key: string, name: string, sub: Subscribe, rate: DeviceRate, kind: SourceKind, match: KnownMatch | null): void {
        // a game controller's saved sticks in the pilot's stick mode now (stick-mode.ts profileInMode), so the check screen draws what flies
        const stored = profileFor(key);
        const saved = stored ? profileInMode(stored, getStickMode()) : null;
        if (saved) { this.mount(CalibrationWizard.resume(saved), key, name, sub, rate, kind, saved, { match }); return; }
        const known = match ? knownProfile(match, key, name) : null;
        if (known && match) { this.mount(CalibrationWizard.resume(known), key, name, sub, rate, kind, known, { match, fresh: true }); return; }
        this.runWizard(key, name, sub, rate, kind, match);
    }

    /** Also used by tests with the simulated radio (fake HID device). `match`: a controller recognised by name, or with a channel table the wizard's profile keeps. */
    runWizard(key: string, name: string, subscribe: Subscribe, rate: DeviceRate, kind: SourceKind, match: KnownMatch | null = null): void {
        const known = match ? knownProfile(match, key, name) : null;
        const base = known?.channels ? { channels: known.channels, known: known.known } : match ? { known: match.device.id } : {};
        // Recalibrate keeps the pilot's throttle style of this controller (review m1)
        const style = profileFor(key)?.throttleStyle;
        const device = style ? { ...base, throttleStyle: style } : base;
        this.mount(new CalibrationWizard(key, name, device), key, name, subscribe, rate, kind, null, { match });
    }

    private finish(kind: SourceKind, p: Profile): void {
        const dev = kind === 'hid' ? this.hid : kind === 'gamepad' ? this.gp : null;
        this.handed = dev;
        this.done({ kind, profile: p, hid: kind === 'hid' ? this.hid : undefined, gamepad: kind === 'gamepad' ? this.gp : undefined });
    }

    private mount(wz: CalibrationWizard, key: string, name: string, subscribe: Subscribe, rate: DeviceRate, kind: SourceKind, saved: Profile | null, known: KnownOpts = {}): void {
        this.leave();
        const gen = this.gen;
        // Liftoff-style: the sticks move the wizard on, no Start / Next per step (Andrii 2026-09-27)
        wz.auto = true;
        this.wizard = wz;
        this.root.setAttribute('aria-labelledby', 'wz-title');
        const restart = (): void => this.runWizard(key, name, subscribe, rate, kind);
        const latch = new ArmLatch(); // live preview of a momentary arm button on the check screen
        const bad = this.hid as HidSource & { badReports?: number; lastBadLen?: number };
        const resumed = saved !== null; // a saved setup shown for checking: nothing before its check

        // ---- layout
        const stepEls = STEP_IDS.map((id, i) => h('li', { 'data-step': id },
            h('span', { class: 'n' }, h('span', { class: 'num' }, String(i + 1)), tickIcon()),
            h('span', { class: 'lbl' }, t(`wizard.steps.${id}`)),
            h('span', { class: 'visually-hidden' })));
        const title = h('h1', { id: 'wz-title', tabindex: -1 }, t('wizard.heading'));
        const modeBtn = h('button', { type: 'button', class: 'wz-mode', 'data-action': 'wizard-mode' });
        const say = h('p', { class: 'wz-say' });
        const sub = h('p', { class: 'wz-sub' });
        const art = radioArt();
        // over the drawing while nothing is measured yet: the move comes after the green button
        const chip = h('span', { class: 'wz-chip', 'aria-hidden': 'true', hidden: true }, t('wizard.pressStart'));
        const count = h('p', { class: 'wz-count muted' });
        const gaugeT = h('p', { class: 'wz-gauge-t', 'aria-live': 'off', hidden: true });
        const hint = h('p', { class: 'wz-hint', role: 'status', hidden: true });
        const extra = h('div', { class: 'wz-extra' });
        const chans = h('div', { class: 'wz-chans', hidden: true });
        const rateEl = h('p', { class: 'wz-rate muted small' });
        // how the reports arrive (interval, jitter, longest gap) and, for a slow or bunched link, the note about a cable (v0.9 lane E)
        const linkEl = h('p', { class: 'wz-link muted small', 'data-testid': 'link-line' });
        const linkNote = h('p', { class: 'wz-link-note warn small', 'data-testid': 'link-note', role: 'note', hidden: true });
        const actions = h('div', { class: 'wz-actions' });
        // a recognised controller (known-devices.ts): what it is and how to check it; one known by
        // name only (EdgeTX): why the wizard asks; a saved setup: that it is the saved one
        const kdev = known.match?.device ?? null;
        // a setup saved for a recognised controller before it was recognised (the wizard's): its known
        // setup is offered (knownOffer). Use: the known setup on this check screen; Keep: the saved one
        // takes the device's table and id (keepOwnSetup), is saved, and stays on this check screen;
        // Fly without either flies the saved one and the offer comes again next time
        const m0 = known.match;
        const offer = saved && m0 ? knownOffer(saved, m0) : null;
        const note = kdev?.mapping && known.fresh ? knownNote(kdev)
            : saved ? h('div', { class: 'wz-note' },
                h('p', {}, t('radio.saved', { name: saved.deviceName })),
                saved.wizard ? null : h('p', { class: 'warn small' }, t('wizard.oldProfile')),
                offer && m0 ? knownOfferBlock(m0.device, {
                    use: () => this.mount(CalibrationWizard.resume(offer), key, m0.device.name, subscribe, rate, kind, offer, { match: m0, fresh: true }),
                    keep: () => {
                        const kept = keepOwnSetup(wz.state.profile ?? saved, m0);
                        saveProfile(kept);
                        this.mount(CalibrationWizard.resume(kept), key, name, subscribe, rate, kind, kept, { match: m0 });
                    }
                }) : null)
                : kdev && !kdev.mapping ? knownNameNote(kdev) : null;
        const wzEl = h('div', { class: 'wz' },
            h('ol', { class: 'wz-steps' }, ...stepEls),
            h('div', { class: 'wz-main' },
                h('div', { class: 'wz-head' }, title, h('div', { class: 'wz-head-r' }, modeBtn, this.closeBtn())),
                h('div', { class: 'wz-live', 'aria-live': 'polite' }, say, sub),
                note,
                h('div', { class: 'wz-stage' }, art.el, chip, count, gaugeT),
                hint, extra, chans,
                h('div', { class: 'wz-foot' }, rateEl, linkEl, h('p', { class: 'wz-kbd muted small' }, t('wizard.kbd'))),
                linkNote,
                actions));
        this.body.append(wzEl);

        const stepsEl = wzEl.firstElementChild as HTMLElement;
        let lastCur = -1;
        let lastW = -1;
        const linkOut = new LinkReadout({ line: linkEl, note: linkNote }); // twice a second
        let sig = ''; // rebuild buttons and the extra panel only when this changes
        let stageKey = ''; // id|stage: a change is a new screen (focus, key guard, resets)
        let pickOpen = false;
        let thrFromEnd = true; // throttle push: the stick rests at an end (a radio), not in the middle
        let refusal: { hint: Hint; at: number } | null = null; // the answer to the last refused press
        let gaugeAt = 0;
        let last: RawFrame | null = null;
        let chCells: { cell: HTMLElement; cov: HTMLElement; v: HTMLElement; fn: HTMLElement }[] = [];
        let live: (() => void) | null = null; // per-frame update of the extra panel
        // check screen: each row seen done at least once. The drawing then shows the first row not
        // seen yet (throttle down, flip the switch, let go), so moving the sticks to try them does
        // not make the guidance flicker
        const seen = { thr: false, arm: false, cen: false };
        // Reverse is shown against the setup as it reached the check screen, per function and
        // channel: after Back and forward again a line stays reversed
        const baseRev = new Map<string, boolean>();
        // a result card's Reverse: pressed = reads the other way than detected on this visit
        const doneRev = new Map<string, boolean>();
        let armFlips = 0;

        const focusPrimary = (): void => {
            const p = this.primary;
            if (p && p.isConnected && !p.disabled) p.focus({ preventScroll: true });
            else title.focus({ preventScroll: true }); // Enter / Space still reach the key handler
        };

        /** Run a press; a refusal's hint is shown at once, with a nudge so a repeat is noticed. */
        const exec = (cmd: Cmd): void => {
            const v = cmd();
            // 'disabled' = pressed at the moment the stage changed under the finger: nothing to say
            if (v && typeof v === 'object' && !v.ok && v.hint.key !== 'wizard.hint.disabled') {
                refusal = { hint: v.hint, at: performance.now() };
                hint.classList.remove('flash');
                void hint.offsetWidth; // restart the animation on a repeated refusal
                hint.classList.add('flash');
            }
            render();
        };
        const goBack = (): void => {
            if (!wz.back()) { this.choose(); return; }
            render();
        };
        this.wzBack = goBack;
        /** Another per-frame update of the extra panel, next to the ones already set for it. */
        const addLive = (fn: () => void): void => {
            const prev = live;
            live = prev ? () => { prev(); fn(); } : fn;
        };

        // The stick mode is asked on the stir screen, before any stick step: a Mode 1 pilot who follows
        // a Mode 2 drawing pushes pitch where it says throttle, and no later screen can tell (the
        // channels look the same either way). Not blocking: the choice is remembered, so most see it
        // already answered.
        // the mode whose drawings the pilot followed while the axes were found (a saved setup: opened in this.mode); a mode
        // picked on the check screen leaves it, and Fly / Export move a game controller's sticks to the new mode (profileToSave)
        let axesMode: StickMode = this.mode;
        const pickMode = (m: StickMode): void => { if (wz.state.id !== 'check') axesMode = m; this.mode = m; setStickMode(m); setMode(); sig = ''; };
        // all four modes (lane w6-mode3), each named by what its left stick does; the header's button names the mode
        // short and steps to the next one; the setting's place (Settings, Controls, Stick mode) is said under the question
        const modeOpts = STICK_MODES.map((m) => h('button', { type: 'button', class: 'btn', 'data-action': `wizard-mode-${m}`, 'aria-pressed': 'false' }, t(`wizard.mode.${m}`)));
        modeOpts.forEach((b, i) => b.addEventListener('click', (ev) => { pickMode(STICK_MODES[i]); if (ev.detail > 0) focusPrimary(); }));
        const modeAsk = h('div', { class: 'wz-modeask', role: 'group', 'aria-labelledby': 'wz-modeask-q' },
            h('p', { id: 'wz-modeask-q' }, t('wizard.modeAsk')), h('div', { class: 'wz-modeask-btns' }, ...modeOpts), h('p', { class: 'wz-modewhere' }, t('wizard.modeWhere')));
        const setMode = (): void => {
            modeBtn.textContent = t(`set.input.stickMode.opt.${this.mode}`);
            modeBtn.setAttribute('aria-label', `${t('wizard.mode.change')}: ${t(`wizard.mode.${this.mode}`)}`);
            modeOpts.forEach((b, i) => b.setAttribute('aria-pressed', String(STICK_MODES[i] === this.mode)));
        };
        setMode();
        modeBtn.addEventListener('click', () => pickMode(STICK_MODES[STICK_MODES.indexOf(this.mode) + 1] ?? STICK_MODES[0]));

        const armLevel = (st: WizardState): boolean | null => {
            const p = st.profile;
            if (st.id === 'check' && p?.arm?.kind === 'button' && p.arm.toggle) return last ? latch.level(p.arm, last) : false;
            return st.id === 'arm' || st.id === 'check' ? st.mapped.arm : null;
        };

        /** The check screen's next unmet row, as a wizard-style target for the drawing. */
        const checkTarget = (): WizardState['target'] => {
            if (!seen.thr) return { what: 'throttle', dir: 'down' };
            if (!seen.arm) return { what: 'arm', dir: 'flip' };
            if (!seen.cen) return { what: 'sticks', dir: 'centre' };
            return null;
        };

        /** The throttle push starts where the throttle rests: a radio throttle at its bottom end, a
         *  gamepad's spring throttle in the middle (the knob is drawn from there). */
        const restsAtEnd = (st: WizardState): boolean => {
            for (const i of wz.freeChannels()) {
                const c = st.channels[i];
                if (c && c.kind === 'stick' && restOf(c) === 'end') return true;
            }
            return false;
        };

        /** Second line under the instruction: which physical stick and which way (by stick mode). */
        const subText = (st: WizardState): string => {
            const id = st.id;
            if (id === 'connect') return '';
            if (id === 'stir' || id === 'centre' || id === 'check') return t(`wizard.sub.${id}`);
            if (id === 'arm') {
                if (st.stage === 'ready') return t('wizard.sub.arm.ready');
                // ON has counted: now back to OFF (the say line says so too, calib.ts)
                if (st.stage === 'active') return t(st.armFlip?.phase === 'off' ? 'wizard.sub.arm.back' : 'wizard.sub.arm.on');
                return t(armKeyResult(st) ? 'wizard.sub.arm.key' : 'wizard.sub.arm.off');
            }
            if (!isFn(id)) return '';
            const side = sideOf(id, this.mode);
            const move = t(`wizard.sub.${side}.${id === 'throttle' || id === 'pitch' ? 'up' : 'right'}`);
            if (st.stage === 'active') return move;
            if (st.stage === 'done') return t(`wizard.sub.${side}.${st.target?.dir === 'down' ? 'down' : 'let'}`);
            if (id === 'throttle' && st.target?.dir === 'down') return t(`wizard.sub.${side}.down`);
            // ready: the move is only announced, it is measured after Start
            return t('wizard.sub.afterStart', { move: move.charAt(0).toLocaleLowerCase() + move.slice(1) });
        };

        const artState = (st: WizardState, label: string): ArtState => {
            const mode = this.mode;
            const onCheck = st.id === 'check';
            // skipped: no switch to point at (Space / the ARM button arm instead)
            const tg = onCheck ? checkTarget() : armKeyResult(st) ? null : st.target;
            let target: ArtTarget = null;
            let also: ArtState['also'] = null;
            if (tg) {
                if (tg.what === 'sticks') target = { side: 'both', dir: tg.dir === 'stir' ? 'stir' : 'centre' };
                // the arm step asks OFF (ready, done) or ON (active); the check asks the other position than now
                else if (tg.what === 'arm') target = { side: 'SW', dir: onCheck || tg.dir === 'flip' ? 'flip' : tg.dir === 'off' ? 'off' : 'on' };
                else target = { side: sideOf(tg.what, mode), dir: tg.dir === 'down' || tg.dir === 'right' || tg.dir === 'centre' ? tg.dir : 'up' };
                // "let go of both sticks" but the throttle stays down: that well shows down
                if (tg.what === 'sticks' && tg.dir === 'centre') also = { side: sideOf('throttle', mode), dir: 'down' };
            }
            const m = { roll: st.mapped.roll, pitch: st.mapped.pitch, throttle: st.mapped.throttle, yaw: st.mapped.yaw };
            const known = { L: false, R: false };
            for (const fn of FN4) if (st.assigned[fn] !== undefined) known[sideOf(fn, mode)] = true;
            const g = st.stage === 'active' ? st.gauge : null;
            // measuring a push: the channel is not known yet, so the knob of the asked stick moves
            // the asked way by how far the leading channel has gone (its sign is not known either)
            if (g && tg && isFn(tg.what)) {
                const f = Math.max(0, Math.min(1, g.frac));
                m[tg.what] = tg.what === 'throttle' && thrFromEnd ? -1 + 2 * f : f;
                known[sideOf(tg.what, mode)] = true;
            }
            const k = knobsFrom(m, mode);
            // the ghost keeps the other axis of that stick where it is: letting go of yaw with the
            // throttle down means the knob ends at the bottom, not in the middle of the well
            let home: [number, number] | null = null;
            let from: [number, number] | null = null;
            if (tg && isFn(tg.what)) {
                const kk = sideOf(tg.what, mode) === 'L' ? k.L : k.R;
                const sideways = tg.what === 'yaw' || tg.what === 'roll';
                home = sideways ? [0, kk[1]] : [kk[0], 0];
                // the throttle does not spring back: it is pushed up from the bottom and pulled down
                // from the top; a let-go springs back from where that stick was just pushed
                if (tg.what === 'throttle') from = tg.dir === 'up' ? (thrFromEnd ? [kk[0], -1] : null) : [kk[0], onCheck ? 0.5 : 1];
                else if (tg.dir === 'centre') from = sideways ? [1, kk[1]] : [kk[0], 1];
            }
            // arm/active: the lever as the flip seen so far reads (ON, or back at OFF once its ring
            // starts filling); nothing seen yet: grey, the wizard does not know the switch
            const fl = st.id === 'arm' && st.stage === 'active' ? st.armFlip : null;
            const sw = fl ? fl.phase === 'on' || fl.held <= 0 : armLevel(st);
            return {
                mode, target, also, home, from,
                knobL: known.L ? k.L : null,
                knobR: known.R ? k.R : null,
                hold: onCheck ? 0 : st.hold,
                ok: !onCheck && st.stage === 'done' && tg !== null,
                sw,
                swHold: fl ? fl.held : 0,
                tol: tg && tg.dir === 'centre' ? 0.2 : 0,
                dimOthers: !onCheck, // every stick is being tried on the check screen
                preview: !onCheck && st.preview,
                gauge: g ? { frac: g.frac, zone: g.zone } : null,
                label
            };
        };

        const btn = (label: string, action: string, onclick: () => void, o: { primary?: boolean; big?: boolean; disabled?: boolean; accent?: boolean } = {}): HTMLButtonElement => {
            const b = h('button', { type: 'button', class: `btn${o.primary || o.accent ? ' primary' : ''}${o.big ? ' big' : ''}`, 'data-action': action, 'data-primary': !!o.primary, disabled: !!o.disabled }, label);
            // a mouse or finger press leaves the focus on that button; Enter / Space belong to the
            // green button, so the focus goes back there (keyboard users keep theirs)
            b.addEventListener('click', (ev) => { onclick(); if (ev.detail > 0 && !o.primary && this.wizard === wz) focusPrimary(); });
            return b;
        };

        const buildActions = (st: WizardState): void => {
            clear(actions);
            this.primary = null;
            const can = st.can;
            const list: (HTMLElement | null)[] = [];
            let prim: HTMLButtonElement | null = null;
            if (st.id === 'check' && st.profile) {
                const p = st.profile;
                prim = btn(t('common.fly'), 'wizard-done', () => { const out = profileToSave(p, axesMode, this.mode); saveProfile(out); this.finish(kind, out); }, { primary: true, big: true, disabled: !can.fly });
            } else if (!wz.auto && st.stage === 'ready') {
                prim = btn(t('wizard.btn.start'), 'wizard-start', () => exec(() => wz.begin(performance.now())), { primary: true, big: true, disabled: !can.begin });
            } else if (!wz.auto && st.stage === 'active') {
                const label = st.id === 'stir' ? 'wizard.btn.done' : st.id === 'centre' ? 'wizard.btn.measure' : 'wizard.btn.next';
                prim = btn(t(label), 'wizard-next', () => exec(() => wz.next(performance.now())), { primary: true, big: true, disabled: !can.next });
            } else if (!wz.auto && st.stage === 'done') {
                prim = btn(t('wizard.btn.next'), 'wizard-next', () => exec(() => wz.next(performance.now())), { primary: true, big: true, disabled: !can.next });
            }
            // auto pacing: no button to press; the sticks move it on (Enter / Space still do the same)
            list.push(prim);
            // the escapes of this stage, then Back and Start again (every screen, rule 6)
            if (st.id === 'centre' && st.stage === 'active' && can.measureAnyway) list.push(btn(t('wizard.btn.measureAnyway'), 'wizard-measure-anyway', () => exec(() => wz.measureAnyway())));
            if (isFn(st.id) && st.stage === 'active' && can.pick) list.push(btn(t('wizard.btn.pick'), 'wizard-pick', () => { pickOpen = !pickOpen; sig = ''; render(); }));
            // every arm stage, also after a switch was found (the pilot may rather arm with Space)
            if (st.id === 'arm' && can.skipArm && !armKeyResult(st)) {
                const noSwitch = st.hint?.key === 'wizard.hint.arm.none';
                list.push(btn(t('wizard.btn.skipArm'), 'wizard-skip-arm', () => exec(() => wz.skipArm()), { accent: noSwitch }));
            }
            list.push(btn(t('wizard.btn.back'), 'wizard-back', goBack));
            list.push(btn(resumed && st.id === 'check' ? t('radio.recalibrate') : t('wizard.restart'), 'wizard-restart', restart));
            for (const el of list) if (el) actions.append(el);
            this.primary = prim;
        };

        /** Which way a function reads now, and the key it is compared under (function and channel). */
        const revOf = (p: Profile, f: Fn | 'arm'): { key: string; v: boolean } | null => {
            if (f !== 'arm') { const a = p.axes[f]; return a ? { key: `${f}@${a.index}`, v: a.invert } : null; }
            const a = p.arm;
            if (!a || a.kind === 'key') return null;
            return a.kind === 'axis' ? { key: `arm@ch${a.index}`, v: a.onAbove } : { key: `arm@b${a.bit}`, v: !!a.inverted };
        };
        const isReversed = (p: Profile, f: Fn | 'arm'): boolean => {
            const r = revOf(p, f);
            if (!r) return false;
            if (!baseRev.has(r.key)) baseRev.set(r.key, r.v);
            return baseRev.get(r.key) !== r.v;
        };
        /** Reverse as a toggle: pressed = this line now reads the other way than detected (or saved).
         *  It changes the capture at once, so the bar and the knob follow the new direction live. */
        const revToggle = (f: Fn | 'arm', pressed: () => boolean): HTMLButtonElement => {
            const b = h('button', { type: 'button', class: 'btn rev', 'data-action': `reverse-${f}`, 'aria-pressed': String(pressed()) },
                h('span', { class: 'mk', 'aria-hidden': 'true' }, tickIcon()), t('wizard.btn.reverse'));
            b.addEventListener('click', (ev) => {
                wz.reverse(f);
                if (f === 'arm') armFlips++;
                b.setAttribute('aria-pressed', String(pressed()));
                render();
                // a mouse press: Enter / Space belong to the green button again (it would flip back)
                if (ev.detail > 0) focusPrimary();
            });
            return b;
        };
        const checkRev = (f: Fn | 'arm'): HTMLButtonElement => revToggle(f, () => { const p = wz.state.profile; return !!p && isReversed(p, f); });

        const armNowEl = (): HTMLElement => h('div', { class: 'wz-armnow', role: 'status', 'data-on': '' });
        const setArmNow = (el: HTMLElement, on: boolean | null): void => {
            const v = String(on === true);
            // written on a change only: the status line is announced once per flip
            if (el.dataset.on !== v) { el.dataset.on = v; el.textContent = t(v === 'true' ? 'wizard.check.armNowOn' : 'wizard.check.armNowOff'); }
        };

        /** The result of a finished stage, live until the pilot presses Next (spec 5.5). */
        const resultCard = (st: WizardState, r: StepResult): HTMLElement => {
            const head = (text: string): HTMLElement => h('p', { class: 'wz-result-h' }, h('span', { class: 'mk', 'aria-hidden': 'true' }, tickIcon()), h('span', {}, text));
            const chList = (a: number[]): string => (a.length ? a.map((i) => `CH${i + 1}`).join(', ') : '-');
            const card = h('div', { class: `wz-result ${r.kind}`, 'data-result': r.kind });
            if (r.kind === 'stir') {
                card.append(head(t('wizard.result.stir', { list: chList(r.sticks) })), h('p', { class: 'muted' }, t('wizard.result.switches', { list: chList(r.switches) })));
            } else if (r.kind === 'centre') {
                const ul = h('ul', { class: 'wz-centres' });
                for (const c of r.centres) {
                    const txt = c.ch === r.end ? t('wizard.result.end', { ch: c.ch + 1 }) : `CH${c.ch + 1}: ${c.pct >= 0 ? '+' : ''}${c.pct.toFixed(1)} %`;
                    ul.append(h('li', {}, txt));
                }
                if (r.end >= 0 && !r.centres.some((c) => c.ch === r.end)) ul.append(h('li', {}, t('wizard.result.end', { ch: r.end + 1 })));
                card.append(head(t('wizard.result.centre')), ul);
            } else if (r.kind === 'fn') {
                const f = r.fn;
                const k = `${f}@${r.ch}`;
                if (!doneRev.has(k)) doneRev.set(k, !!st.inverted[f]);
                const inv = h('p', { class: 'wz-result-inv small', hidden: !st.inverted[f] }, t('wizard.result.inv'));
                const fill = h('i');
                const down = st.target?.dir === 'down';
                card.append(head(t('wizard.result.fn', { fn: t(`wizard.axis.${f}`), ch: r.ch + 1 })), inv,
                    h('div', { class: 'wz-fbar' }, h('span', {}, t(`wizard.axis.${f}`)), h('div', { class: `trk${f === 'throttle' ? '' : ' mid'}` }, fill),
                        st.can.reverse ? revToggle(f, () => !!wz.state.inverted[f] !== doneRev.get(k)) : h('span')),
                    h('p', { class: 'wz-result-next' }, t(down ? 'wizard.result.thrDown' : 'wizard.result.letGo')));
                addLive(() => {
                    const s = wz.state;
                    setBar(fill, s.mapped[f], f === 'throttle');
                    inv.hidden = !s.inverted[f];
                });
            } else {
                const src = r.source;
                card.append(head(t('wizard.result.arm', { src: armText(src) })));
                if (src.kind !== 'key') {
                    const now = armNowEl();
                    const canRev = st.can.reverse; // a level switch; a momentary button has no direction
                    card.append(h('div', { class: 'wz-fbar arm' }, h('span', {}, t('wizard.axis.arm')), now, canRev ? revToggle('arm', () => armFlips % 2 === 1) : h('span')));
                    // which channel was taken, as it reads now: the pilot sees it is the switch in hand
                    let lvl: (() => void) | null = null;
                    if (src.kind === 'ch') {
                        const fill = h('i');
                        const val = h('span', { class: 'val' });
                        card.append(h('div', { class: 'wz-fbar lvl' }, h('span', {}, `CH${src.n}`), h('div', { class: 'trk' }, fill), val));
                        lvl = () => { const c = wz.state.channels[src.n - 1]; const v = c ? c.v : NaN; setBar(fill, v, true); setText(val, levelText(v)); };
                    }
                    card.append(h('p', { class: 'wz-result-next' }, t('wizard.result.armTry')));
                    // a momentary button reads nothing by itself: it latches like in flight, and the
                    // tap that was just taken turned it ON
                    const tap = src.kind === 'button' && !canRev ? new ArmLatch() : null;
                    if (tap) tap.on = true;
                    const tapMap = src.kind === 'button' ? { kind: 'button' as const, bit: src.n - 1, toggle: true } : null;
                    addLive(() => { setArmNow(now, tap ? tap.level(tapMap, last) : wz.state.mapped.arm); lvl?.(); });
                } else card.append(h('p', { class: 'wz-result-next' }, t('wizard.result.armKey')));
            }
            return card;
        };

        /** The check (rule 5): one row per function with its channel, a live bar, Reverse and Set
         *  again; the arm row with its live ON / OFF. Then the checklist, summary and files. */
        const checkPanel = (st: WizardState, p: Profile): void => {
            const can = st.can;
            const armKind = p.arm?.kind === 'button' && p.arm.toggle ? 'toggle' : p.arm?.kind ?? 'key';
            const redo = (f: Fn | 'arm', label = t('wizard.btn.redo')): HTMLButtonElement | null =>
                (can.redo ? btn(label, `wizard-redo-${f}`, () => exec(() => wz.redo(f))) : null);
            const rows = h('div', { class: 'wz-rows' });
            const fills: [Fn, HTMLElement][] = [];
            for (const f of FN4) {
                const a = p.axes[f];
                const fill = h('i');
                fills.push([f, fill]);
                rows.append(h('div', { class: 'wz-row', 'data-fn': f },
                    h('span', { class: 'nm' }, t(`wizard.axis.${f}`)),
                    h('span', { class: 'ch' }, a ? `CH${a.index + 1}` : '-'),
                    h('div', { class: `trk${f === 'throttle' ? '' : ' mid'}` }, fill),
                    h('div', { class: 'acts' }, can.reverse ? checkRev(f) : null, redo(f))));
            }
            // arm: a big live ON / OFF instead of a bar, so a switch that reads the wrong way round is
            // seen here and not on the first try to arm
            let armNow: HTMLElement | null = null;
            if (armKind === 'key') {
                rows.append(h('div', { class: 'wz-row arm', 'data-fn': 'arm' },
                    h('span', { class: 'nm' }, t('wizard.axis.arm')), h('span', { class: 'ch wide' }, t('wizard.armSource.key')),
                    h('div', { class: 'acts' }, redo('arm', t('wizard.btn.redoArm')))));
            } else {
                armNow = armNowEl();
                const canRev = can.reverse && armKind !== 'toggle'; // a momentary button that latches has no direction
                rows.append(h('div', { class: 'wz-row arm', 'data-fn': 'arm' },
                    h('span', { class: 'nm' }, t('wizard.axis.arm')), h('span', { class: 'ch' }, armText(st.armSource)), armNow,
                    h('div', { class: 'acts' }, canRev ? checkRev('arm') : null, redo('arm'))));
            }
            // the radio's flight-mode switch: found by a flip, no press (mode-switch-row.ts); a radio
            // with channel functions (the Switches screen) takes its arm and mode from them instead
            const modeRow = modeSwitchRow(wz, (l, a, f) => btn(l, a, f), () => { sig = ''; render(); }, p.channels);
            if (p.switches) rows.append(h('p', { class: 'wz-row-note small warn', 'data-testid': 'switches-check-note' }, t('switches.checkNote')));
            else rows.append(modeRow.el);
            // the left stick's style the wizard detected, and the other one a press away (saved with the profile on Fly)
            const thrRow = throttleStyleRow(p, { save: false, throttle: () => wz.state.mapped.throttle });
            const row = (k: string, info = false): HTMLLIElement => h('li', { class: info ? 'info' : '' }, h('span', { class: 'mk' }, tickIcon()), h('span', {}, t(k)));
            const rThr = row('wizard.check.throttle');
            const rArm = armKind === 'key' ? row('wizard.check.armKey', true) : row(armKind === 'toggle' ? 'wizard.check.armToggle' : 'wizard.check.arm');
            const rCen = row('wizard.check.centre');
            // profile as a file: secondary, so outside the sticky bar that holds Fly
            const fileIn = h('input', { type: 'file', accept: 'application/json', class: 'visually-hidden', tabindex: -1, 'aria-hidden': 'true' }) as HTMLInputElement;
            fileIn.addEventListener('change', async () => {
                const txt = await fileIn.files?.[0]?.text();
                const loaded = txt ? parseProfile(txt) : null;
                if (loaded) { saveProfile(loaded); this.finish(kind, loaded); }
            });
            extra.append(rows, h('p', { class: 'wz-revhint muted small', hidden: !can.reverse }, t('wizard.reverseHint')));
            if (armKind !== 'key' && armKind !== 'toggle' && can.reverse) extra.append(h('p', { class: 'wz-armnow-hint small' }, t('wizard.check.armNowHint')));
            extra.append(
                thrRow.el,
                h('ul', { class: 'wz-checks', 'aria-live': 'off' }, rThr, rArm, rCen),
                h('p', { class: 'wz-summary' }, t('wizard.summary', { order: channelOrder(p), arm: armText(st.armSource) })),
                h('div', { class: 'wz-files' },
                    btn(t('wizard.export'), 'wizard-export', () => { downloadProfile(profileToSave(p, axesMode, this.mode)); }),
                    btn(t('wizard.import'), 'wizard-import', () => fileIn.click()), fileIn));
            // a recognised controller: every control of it, live, with where its layout comes from
            const m = known.match;
            const kp = m?.device.mapping && p.known === m.device.id ? knownPanel(m.device, (k) => resolveInput(k, m)) : null;
            if (kp) extra.append(kp.el);
            live = () => {
                const s = wz.state;
                const ck = s.checks;
                kp?.live(last);
                toggle(rThr, 'done', !!ck?.throttleLow);
                if (armKind !== 'key') toggle(rArm, 'done', armKind === 'toggle' ? armLevel(s) === true : !!ck?.armOn);
                toggle(rCen, 'done', !!ck?.centred);
                if (armNow) setArmNow(armNow, armLevel(s));
                for (const [f, fill] of fills) setBar(fill, s.mapped[f], f === 'throttle');
                modeRow.live();
                thrRow.live();
            };
        };

        /** arm/active: the two halves of the flip, ON then back OFF, and where it was seen. */
        const flipPanel = (): HTMLElement => {
            const stepOn = h('li', {}, h('span', { class: 'mk', 'aria-hidden': 'true' }, tickIcon()), h('span', {}, t('wizard.arm.flipOn')));
            const stepOff = h('li', {}, h('span', { class: 'mk', 'aria-hidden': 'true' }, tickIcon()), h('span', {}, t('wizard.arm.flipOff')));
            const src = h('p', { class: 'wz-flip-src' });
            const only = h('p', { class: 'wz-flip-only muted small', hidden: true });
            addLive(() => {
                const s = wz.state;
                const fl = s.armFlip;
                const back = fl?.phase === 'off';
                toggle(stepOn, 'done', back);
                toggle(stepOn, 'now', !back);
                toggle(stepOff, 'now', back);
                setText(src, fl ? t('wizard.arm.seen', { src: armText(fl.src) }) : t('wizard.arm.nothing'));
                only.hidden = s.picked === null;
                if (s.picked !== null) setText(only, t('wizard.arm.listening', { ch: s.picked + 1 }));
            });
            return h('div', { class: 'wz-flip' }, h('ol', { class: 'wz-flip-steps' }, stepOn, stepOff), src, only);
        };

        /** Every arm stage (Liftoff's clickable dots): each channel that is not a stick, live, to
         *  pick by hand. A pick listens to that channel only; the flip ON and OFF is still needed. */
        const armPickPanel = (st: WizardState): HTMLElement | null => {
            const list = wz.freeChannels();
            if (!st.can.pick || list.length === 0) return null;
            const rows: { i: number; b: HTMLButtonElement; fill: HTMLElement; val: HTMLElement }[] = [];
            const listEl = h('div', { class: 'wz-arm-list' });
            for (const i of list) {
                const fill = h('i');
                const val = h('span', { class: 'val' });
                const b = btn(`CH${i + 1}`, `pick-ch-${i + 1}`, () => exec(() => wz.pick(i, performance.now())));
                b.classList.add('wz-armch');
                b.append(h('span', { class: 'bar', 'aria-hidden': 'true' }, fill), val);
                listEl.append(b);
                rows.push({ i, b, fill, val });
            }
            const title = st.stage === 'done' ? (armKeyResult(st) ? 'wizard.arm.pickSwitch' : 'wizard.arm.pickOther') : 'wizard.arm.pickTitle';
            addLive(() => {
                const s = wz.state;
                const seen = s.armFlip?.src.kind === 'ch' ? s.armFlip.src.n - 1 : -1;
                const got = s.result?.kind === 'arm' && s.result.source.kind === 'ch' ? s.result.source.n - 1 : -1;
                for (const r of rows) {
                    const c = s.channels[r.i];
                    const v = c ? c.v : NaN;
                    setBar(r.fill, v, true);
                    setText(r.val, levelText(v));
                    toggle(r.b, 'seen', r.i === seen);
                    toggle(r.b, 'picked', r.i === s.picked);
                    toggle(r.b, 'taken', r.i === got);
                    const pressed = String(r.i === s.picked || r.i === got);
                    if (r.b.getAttribute('aria-pressed') !== pressed) r.b.setAttribute('aria-pressed', pressed);
                }
            });
            return h('div', { class: 'wz-pick arm' }, h('p', {}, t(title)), listEl, h('p', { class: 'muted small' }, t('wizard.arm.pickHint')));
        };

        const buildExtra = (st: WizardState): void => {
            clear(extra);
            live = null;
            const r = st.result;
            if (st.id === 'stir' && st.stage !== 'done') {
                extra.append(modeAsk);
            } else if (st.id === 'arm' && st.stage !== null) {
                if (st.stage === 'active') extra.append(flipPanel());
                else if (st.stage === 'done' && r) extra.append(resultCard(st, r));
                const pick = armPickPanel(st);
                if (pick) extra.append(pick);
                if (st.stage !== 'done' && st.hint?.key === 'wizard.hint.arm.none') {
                    extra.append(h('div', { class: 'wz-howto' },
                        h('h3', {}, t('wizard.howto.title')),
                        h('ol', {}, h('li', {}, t('wizard.howto.1')), h('li', {}, t('wizard.howto.2')), h('li', {}, t('wizard.howto.3'))),
                        h('p', { class: 'muted' }, t('wizard.howto.skip'))));
                }
            } else if (isFn(st.id) && st.stage === 'active' && pickOpen && st.can.pick) {
                const fn = st.id;
                const bars: [number, HTMLElement][] = [];
                const listEl = h('div', { class: 'wz-pick-list' });
                for (const i of wz.freeChannels()) {
                    const fill = h('i');
                    bars.push([i, fill]);
                    listEl.append(btn(`CH${i + 1}`, `pick-ch-${i + 1}`, () => { pickOpen = false; sig = ''; exec(() => wz.pick(i)); }));
                    listEl.lastElementChild?.append(h('span', { class: 'mini', 'aria-hidden': 'true' }, fill));
                }
                extra.append(h('div', { class: 'wz-pick' }, h('p', {}, t('wizard.pick.title', { fn: t(`wizard.axis.${fn}`) })), listEl));
                live = () => {
                    for (const [i, fill] of bars) {
                        const c = wz.state.channels[i];
                        if (c) fill.style.width = pct((c.v + 1) / 2);
                    }
                };
            } else if (st.stage === 'done' && r) {
                extra.append(resultCard(st, r));
            } else if (st.id === 'check' && st.profile) {
                checkPanel(st, st.profile);
            }
        };

        const buildChans = (n: number): void => {
            clear(chans);
            chCells = [];
            chans.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
            for (let i = 0; i < n; i++) {
                const cov = h('i', { class: 'cov' });
                const v = h('i', { class: 'v' });
                const fn = h('span', { class: 'fn' });
                const cell = h('div', { class: 'wz-ch' }, h('div', { class: 'trk' }, cov, v), h('span', {}, `CH${i + 1} `), fn, h('span', { class: 'dot', 'aria-hidden': 'true' }));
                chans.append(cell);
                chCells.push({ cell, cov, v, fn });
            }
        };

        /** The hint line: the answer to a refused press first, then what the wizard says. */
        const hintOf = (st: WizardState, now: number): string => {
            let hn: Hint | null = st.hint;
            if (refusal && (!hn || hn.key === refusal.hint.key || now - refusal.at < REFUSAL_MS)) hn = hn && hn.key === refusal.hint.key ? hn : refusal.hint;
            if (kind === 'hid' && st.id === 'connect' && (bad.badReports ?? 0) > 0) return t('wizard.hint.badReport', { len: bad.lastBadLen ?? 0 });
            if (!hn) return '';
            // the gauge line under the drawing already says "two channels move"
            if (hn.key === 'wizard.hint.push.two' && st.stage === 'active' && st.gauge?.zone === 'two') return '';
            // one stick already stirred to its edges and the other not yet: stirring one at a time is
            // not a USB mode problem, so that is said last
            if (hn.key === 'wizard.hint.stir.few' && st.sticksDone >= 1) return t('wizard.hint.stir.other');
            return hintText(hn);
        };

        const render = (): void => {
            if (gen !== this.gen) return;
            const st = wz.state;
            const now = performance.now();
            // Skip on arm/done replaces the switch with the key without leaving the stage: a new result
            const rs = st.result?.kind === 'arm' ? armText(st.result.source) : '';
            const sk = `${st.id}|${st.stage ?? ''}|${rs}`;
            const changed = sk !== stageKey;
            if (changed) {
                stageKey = sk;
                this.guardUntil = now + KEY_GUARD_MS;
                pickOpen = false;
                refusal = null;
                gaugeAt = 0;
                doneRev.clear();
                armFlips = 0;
                seen.thr = seen.arm = seen.cen = false;
                if (st.id === 'throttle' && st.stage === 'active') thrFromEnd = restsAtEnd(st);
            }
            if (st.id === 'check') {
                const ck = st.checks;
                const arm = st.profile?.arm;
                if (ck?.throttleLow) seen.thr = true;
                if (!arm || arm.kind === 'key' || armLevel(st) === true) seen.arm = true;
                if (ck?.centred) seen.cen = true;
            }
            // steps list: a step gets its tick when its result is shown or it lies behind
            const cur = STEP_IDS.indexOf(st.id);
            const armIdx = STEP_IDS.indexOf('arm');
            const checkIdx = STEP_IDS.indexOf('check');
            const armSkipped = st.armSource?.kind === 'key' && st.id !== 'arm';
            if (cur !== lastCur || stepsEl.clientWidth !== lastW) {
                lastCur = cur;
                lastW = stepsEl.clientWidth;
                // phones show the steps as a row that scrolls sideways: keep the current one in view
                const li = stepEls[cur];
                if (li && stepsEl.scrollWidth > stepsEl.clientWidth) {
                    const a = stepsEl.getBoundingClientRect();
                    const b = li.getBoundingClientRect();
                    stepsEl.scrollLeft += b.left - a.left - (a.width - b.width) / 2;
                }
            }
            stepEls.forEach((li, i) => {
                // setting one step again from the check: every other step keeps its capture
                const behind = i < cur || (st.redoing && i !== cur && i < checkIdx);
                const skipped = armSkipped && i === armIdx && behind;
                const done = !skipped && (behind || (i === cur && st.stage === 'done'));
                toggle(li, 'done', done);
                toggle(li, 'skipped', skipped);
                if (i === cur) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
                setText(li.lastElementChild as HTMLElement, done ? ` (${t('wizard.steps.done')})` : '');
            });
            // instruction and drawing
            const sayText = t(armKeyResult(st) ? 'wizard.say.arm.key' : st.message);
            const sText = subText(st);
            setText(say, sayText);
            setText(sub, sText);
            art.set(artState(st, `${sayText} ${sText}`.trim()));
            chip.hidden = wz.auto || st.stage !== 'ready';
            count.hidden = st.id !== 'stir' || st.stage === 'done';
            if (!count.hidden) setText(count, t('wizard.stir.count', { n: st.sticksDone }));
            // how far the push has gone, in words beside the gauge
            const g = st.stage === 'active' && isFn(st.id) ? st.gauge : null;
            gaugeT.hidden = !g;
            if (g && now - gaugeAt >= GAUGE_TEXT_MS) {
                gaugeAt = now;
                const p = Math.round(Math.max(0, Math.min(1, g.frac)) * 100);
                const txt = g.zone === 'two' ? hintText({ key: 'wizard.hint.push.two', params: { a: g.ch + 1, b: g.other + 1 } })
                    : g.zone === 'enough' ? t('wizard.gauge.hold')
                        : g.zone === 'rest' ? t('wizard.gauge.wait') : t('wizard.gauge.further', { pct: p });
                setText(gaugeT, txt);
                for (const z of ['rest', 'tiny', 'almost', 'enough', 'two']) toggle(gaugeT, `z-${z}`, g.zone === z);
            }
            // hint: what is wrong, in numbers
            const hs = hintOf(st, now);
            setText(hint, hs);
            hint.hidden = hs === '';
            // raw channel bars: the live feedback while the mapping is not known yet
            const chs = st.channels;
            const measuring = st.stage === 'ready' || st.stage === 'active';
            // arm: the pick list under the drawing shows the channels (live, clickable) instead
            chans.hidden = chs.length === 0 || st.id === 'arm' || !(st.id === 'stir' || (measuring && st.id !== 'check'));
            if (!chans.hidden) {
                if (chs.length !== chCells.length) buildChans(chs.length);
                const onCentre = st.id === 'centre';
                toggle(chans, 'dots', onCentre);
                const lead = g && g.zone !== 'rest' ? g.ch : -1;
                for (let i = 0; i < chs.length; i++) {
                    const c = chs[i];
                    const cc = chCells[i];
                    cc.v.style.top = pct(1 - (c.v + 1) / 2);
                    const covered = Number.isFinite(c.lo) && Number.isFinite(c.hi) && c.hi >= c.lo;
                    cc.cov.style.display = covered ? '' : 'none';
                    if (covered) { cc.cov.style.top = pct(1 - (c.hi + 1) / 2); cc.cov.style.bottom = pct((c.lo + 1) / 2); }
                    toggle(cc.cell, 'ok', c.kind === 'stick' && c.cover >= TUNING.STIR_COVER);
                    toggle(cc.cell, 'sw', c.kind === 'switch');
                    toggle(cc.cell, 'still', c.still);
                    // centre: amber while it moves, red when a stick stays between its middle and its end
                    toggle(cc.cell, 'park', onCentre && c.kind === 'stick' && c.still && restOf(c) === 'parked');
                    toggle(cc.cell, 'lead', i === lead);
                    setText(cc.fn, c.fn ? FN_LETTER[c.fn] : '');
                }
            }
            setText(rateEl, chs.length ? t('radio.rate', { hz: Math.round(rate.hz()) }) : ''); // nothing to count before the first report
            linkOut.update(rate, now, chs.length > 0); // how the reports arrive

            // buttons and the extra panel
            const can = st.can;
            const s2 = [sk, st.hint?.key === 'wizard.hint.arm.none', can.begin, can.next, can.back, can.pick, can.skipArm, can.measureAnyway, can.fly, can.reverse, can.redo,
                st.result?.kind ?? '', st.redoing, pickOpen, this.mode, !!st.profile, modeRowKey(st)].join('|');
            if (s2 !== sig) {
                sig = s2;
                const had = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                const hadFocus = !!had && (actions.contains(had) || extra.contains(had));
                buildExtra(st);
                buildActions(st);
                // a new screen: the focus on its green button, so Enter / Space press it
                if (changed) focusPrimary();
                // keep keyboard users inside: on the same control when it is back (the mode question)
                else if (hadFocus) { if (had?.isConnected) had.focus({ preventScroll: true }); else focusPrimary(); }
            } else if (changed) focusPrimary();
            toggle(wzEl, 'is-check', st.id === 'check');
            toggle(wzEl, 'is-ready', st.stage === 'ready');
            live?.();
        };

        subscribe((f) => {
            if (gen !== this.gen) return;
            last = f;
            wz.feed(f);
        });
        if (!saved) wz.start(performance.now());
        const loop = (): void => {
            if (gen !== this.gen) return;
            drawFrame(rate, render); // a report the pad published since the polling loop's last look is in this frame, not the next
            this.raf = requestAnimationFrame(loop);
        };
        render();
        this.raf = requestAnimationFrame(loop);
        this.timer = window.setInterval(() => { if (gen === this.gen) wz.tick(performance.now()); }, 250);
        if (!saved && !this.primary) title.focus({ preventScroll: true });
    }

    remove(): void {
        this.leave();
        removeEventListener('keydown', this.onKey, { capture: true });
        // the radio in use may have lent its frames to Recalibrate / Reverse channels. Closed with
        // nothing chosen: they go back to whoever had them, or the flight would get no more input
        // from it. Another source chosen: it stops feeding the flight next to the new one
        const cd = this.curDev;
        if (cd && this.handed !== cd) cd.onFrame = this.chosen ? null : this.curOnFrame;
        for (const d of this.owned) {
            if (d === this.handed) continue;
            d.onFrame = null;
            if (d instanceof HidSource) d.close();
            else d.stop();
        }
        this.owned.clear();
        this.root.remove();
    }
}
