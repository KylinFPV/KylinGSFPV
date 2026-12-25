// The goggles' head tracking in the FPV view (the owner's message 86, 2026-12-06): Shramko Goggles Link sends the pilot's
// head pose to the page as window events 'shramko-headpose' (the contract in play/head-look.ts), and the view turns with
// the head relative to the drone. The switch is Settings, Camera, camera.headLook, on by default; with the switch on and
// no events (no goggles, another browser) nothing changes. Render only: the flight never sees the head.
//
// For a live check in the goggles: the F3 line shows the pose as it arrives; window.__gsfpv.headLook() the same numbers.
//
// The phone's own gyro (deviceorientation) is NOT a source (decision of 2026-12-06): on a phone the screen is in the
// pilot's hands and both thumbs fly the touch sticks, so every move of the hands would turn the view; and two sources
// would fight over one view. Goggles Link's events are the one source.
import { t } from '../../i18n';
import { HeadLookFilter, readHeadPose } from '../../play/head-look';
import type { HeadAngles } from '../../play/head-look';
import type { FlightSession } from '../../session';
import type { Feature } from '../context';

/** The event's name (the contract with Shramko Goggles Link). */
export const HEAD_EVENT = 'shramko-headpose';

// window.__gsfpv.headLook: the numbers of the F3 line and the camera's look direction, for probes
declare module '../test-hook' {
    interface TestHook {
        headLook?: () => {
            on: boolean;
            tracking: boolean;
            events: number;
            rate: number;
            last: { yawDeg: number; pitchDeg: number; rollDeg: number; t: number | null; ageMs: number } | null;
            share: number;
            view: HeadAngles | null;
            forward: [number, number, number];
            up: [number, number, number];
            told: boolean;
        };
    }
}

function deg(v: number): string {
    return `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`;
}

/** The F3 line: the switch, the event rate and the last pose, or that none came. */
export function headLine(f: HeadLookFilter, on: boolean, now: number, tr: typeof t): string {
    const l = f.latest(now);
    if (!l) return tr('headlook.f3.none');
    const state = !on ? tr('headlook.state.off') : f.tracking(now) ? tr('headlook.state.on') : tr('headlook.state.lost');
    return tr('headlook.f3', { state, rate: String(f.rate(now)), yaw: deg(l.pose.yawDeg), pitch: deg(l.pose.pitchDeg), roll: deg(l.pose.rollDeg), age: String(Math.round(l.ageMs)) });
}

export const headLook: Feature = {
    id: 'head-look',
    install(ctx) {
        const filter = new HeadLookFilter();
        let on = ctx.prefs.get<boolean>('camera.headLook');
        let lastT: number | null = null;
        let view: HeadAngles | null = null;
        // the one line that tells a pilot what turns the view and where the switch is: once a page, the first pose with the switch on
        let told = false;

        const onPose = (e: Event): void => {
            const p = readHeadPose((e as CustomEvent<unknown>).detail);
            if (!p) return;
            filter.push(p, performance.now());
            lastT = p.t;
            if (on && !told) {
                told = true;
                ctx.hud.flash(t('headlook.on'), 6000);
            }
        };
        window.addEventListener(HEAD_EVENT, onPose);

        const sample = (): HeadAngles | null => (view = filter.sample(performance.now(), on));
        const attach = (s: FlightSession): void => { s.headLook = sample; };
        attach(ctx.session);
        // a scene switched in the page: the new session gets the head too (the head stays where it is)
        const offSession = ctx.events.on('session', () => attach(ctx.session));
        const offPrefs = ctx.prefs.onChange((c) => {
            if (c.id === 'camera.headLook') on = ctx.prefs.get<boolean>('camera.headLook');
        });

        // F3: four times a second, only while the F3 block is on screen
        const timer = setInterval(() => {
            if (ctx.hud.frameStatsShown) ctx.hud.setHeadLine(headLine(filter, on, performance.now(), t));
        }, 250);

        ctx.hook.headLook = () => {
            const now = performance.now();
            const l = filter.latest(now);
            const fw = ctx.renderer.camera.forward, cu = ctx.renderer.camera.up;
            return {
                on, tracking: filter.tracking(now), events: filter.count, rate: filter.rate(now),
                last: l ? { ...l.pose, t: lastT, ageMs: l.ageMs } : null,
                share: filter.share, view, forward: [fw.x, fw.y, fw.z], up: [cu.x, cu.y, cu.z], told
            };
        };

        return () => {
            window.removeEventListener(HEAD_EVENT, onPose);
            clearInterval(timer);
            offSession();
            offPrefs();
            if (ctx.session.headLook === sample) ctx.session.headLook = null;
            ctx.hook.headLook = undefined;
        };
    }
};
