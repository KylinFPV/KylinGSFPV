// Framing mode (取景模式): entered from the pause menu header (beside the close cross), hides every
// flight UI element and shows only a FOV slider (30..360 degrees; from 135 degrees on the pure
// PlayCanvas fisheye, 360 is the little-planet view) plus an exit button. The flight stays paused at
// the current camera pose. Mouse: hold the left button and drag to turn the view direction (yaw
// around the world up / horizon, pitch around the camera's right axis), hold the right button and
// drag to rotate the view around its axis (roll). Leaving restores the pilot's FOV and view and
// returns to the pause menu. Esc or P leaves.
import { FOV_MAX_DEG, FOV_MIN_DEG, LITTLE_PLANET_FOV_DEG, Quat, Vec3 } from '@gsfpv/render-pc';
import { createFramingObjects } from './framing-objects';
import { h } from '../../ui/dom';
import { t } from '../../i18n';
import type { Feature, FlightContext } from '../context';
import './framing.css';

/** Degrees of view turn per pixel dragged with the left button. */
const LOOK_DEG_PER_PX = 0.16;
/** Degrees of roll per pixel dragged with the right button. */
const ROLL_DEG_PER_PX = 0.2;
/** FOV degrees per wheel pixel (a 100 px notch = 2°). */
const WHEEL_FOV_PER_PX = 0.02;

export const framing: Feature = {
    id: 'framing',
    install(ctx: FlightContext) {
        let on = false;
        let prev: { fov: number; uptilt: number; override: boolean } | null = null;
        let offBlock: (() => void) | null = null;
        let drag: { id: number; button: number; x: number; y: number } | null = null;
        const qTmp = new Quat();

        const range = h('input', { type: 'range', class: 'frame-fov', min: FOV_MIN_DEG, max: FOV_MAX_DEG, step: 1, value: Math.round(ctx.session.cameraFovDeg), 'aria-label': t('framing.fov'), 'data-action': 'framing-fov' }) as HTMLInputElement;
        const out = h('output', { class: 'frame-out', for: 'frame-fov', 'data-testid': 'framing-fov' });
        const planet = h('button', { type: 'button', class: 'btn frame-planet', 'data-action': 'framing-planet', onclick: () => setFov(LITTLE_PLANET_FOV_DEG) }, t('framing.planet'));
        const exit = h('button', { type: 'button', class: 'btn frame-exit', 'data-action': 'framing-exit', 'aria-keyshortcuts': 'Escape', title: `${t('framing.exit')} (Esc)`, onclick: () => leave() }, t('framing.exit'));
        const frameObjs = createFramingObjects(ctx);
        const bar = h('div', { class: 'frame-bar interactive', role: 'dialog', 'aria-label': t('framing.title'), 'data-testid': 'framing-bar', hidden: true },
            h('span', { class: 'frame-label' }, t('framing.fov')), range, out, frameObjs.button, planet, exit);
        const hint = h('div', { class: 'frame-hint', 'data-testid': 'framing-hint', hidden: true }, t('framing.hint'));
        ctx.ui.append(bar, hint);

        const paint = (): void => {
            const v = Math.round(ctx.session.cameraFovDeg);
            range.value = String(v);
            out.textContent = `${v}°`;
        };
        // Reuse the framing controls as a non-interactive readout during flight.
        let fade: Animation | undefined;
        function hidePreview(): void {
            fade?.cancel();
            fade = undefined;
            if (!bar.inert) return;
            bar.hidden = true;
            bar.inert = false;
        }
        function showPreview(): void {
            fade?.cancel();
            bar.inert = true;
            bar.hidden = false;
            const animation = bar.animate([{ opacity: 1 }, { opacity: 0 }], {
                delay: 2000, duration: 300, fill: 'forwards'
            });
            fade = animation;
            animation.onfinish = () => { if (fade === animation) hidePreview(); };
        }
        function setFov(v: number): void {
            const f = Math.max(FOV_MIN_DEG, Math.min(FOV_MAX_DEG, Math.round(v)));
            if (f === ctx.session.cameraFovDeg) return;
            ctx.session.setCamera(f, ctx.session.cameraUptiltDeg);
            paint();
            if (!on) showPreview();
        }
        range.addEventListener('input', () => setFov(Number(range.value)));
        // Keep wheel zoom local to this view. Do not change the saved pilot preset.
        let paused = false;
        let remainder = 0;
        ctx.events.on('pause', ({ on: active }) => { paused = active; remainder = 0; if (active) hidePreview(); });
        ctx.events.on('session', () => { remainder = 0; hidePreview(); });
        const onWheel = (e: WheelEvent): void => {
            if (e.defaultPrevented || e.ctrlKey || e.metaKey || !e.deltaY) return;
            if (on ? (e.target as Element | null)?.closest?.('.frame-objects') : paused || e.target !== ctx.canvas) return;
            e.preventDefault();
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
            const delta = remainder + Math.max(-20, Math.min(20, e.deltaY * unit * WHEEL_FOV_PER_PX));
            const step = Math.trunc(delta);
            remainder = delta - step;
            if (step) setFov(ctx.session.cameraFovDeg + step);
        };
        addEventListener('wheel', onWheel, { passive: false });

        // ---- mouse look: left drag turns the view direction, right drag rolls around the view axis ----
        const cam = () => ctx.renderer.camera.getRotation();
        function look(dx: number, dy: number): void {
            // yaw around the world up (the horizon), pre-multiplied: left/right always turns along the
            // horizon whatever the camera roll or pitch, never around the aircraft's own axes.
            // pitch around the camera's local right axis, post-multiplied: drag down looks down.
            const q = cam().clone();
            qTmp.setFromAxisAngle(Vec3.UP, -dx * LOOK_DEG_PER_PX);
            qTmp.mul(q);
            q.copy(qTmp);
            qTmp.setFromAxisAngle(Vec3.RIGHT, -dy * LOOK_DEG_PER_PX);
            q.mul(qTmp);
            ctx.renderer.camera.setRotation(q);
        }
        function roll(dx: number, dy: number): void {
            const q = cam().clone();
            // roll around the view axis (-Z): drag right rotates clockwise as seen through the camera
            qTmp.setFromAxisAngle(Vec3.FORWARD, dx * ROLL_DEG_PER_PX);
            q.mul(qTmp);
            ctx.renderer.camera.setRotation(q);
        }
        const onPointerDown = (e: PointerEvent): void => {
            if (!on || e.target !== ctx.canvas) return;
            if (e.button === 0 && frameObjs.pointerDown(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (e.button !== 0 && e.button !== 2) return;
            e.preventDefault();
            e.stopPropagation();
            drag = { id: e.pointerId, button: e.button, x: e.clientX, y: e.clientY };
            document.body.classList.add('framing-drag');
        };
        const onPointerMove = (e: PointerEvent): void => {
            if (!on) return;
            if (frameObjs.pointerMove(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (!drag || e.pointerId !== drag.id) return;
            const dx = e.clientX - drag.x;
            const dy = e.clientY - drag.y;
            if (!dx && !dy) return;
            e.preventDefault();
            e.stopPropagation();
            drag.x = e.clientX;
            drag.y = e.clientY;
            if (drag.button === 0) look(dx, dy);
            else roll(dx, dy);
        };
        const endDrag = (e: PointerEvent): void => {
            if (frameObjs.pointerUp(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (!drag || e.pointerId !== drag.id) return;
            drag = null;
            document.body.classList.remove('framing-drag');
        };
        const cancelDrag = (e: PointerEvent): void => {
            frameObjs.pointerCancel(e);
            if (!drag || e.pointerId !== drag.id) return;
            drag = null;
            document.body.classList.remove('framing-drag');
        };
        const onContextMenu = (e: Event): void => {
            if (on) e.preventDefault();
        };

        const onKey = (e: KeyboardEvent): void => {
            if (!on) return;
            if (frameObjs.handleKey(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (e.key === 'Escape' || e.code === 'KeyP') {
                e.preventDefault();
                e.stopPropagation();
                leave();
            }
        };
        function cleanup(): void {
            bar.hidden = true;
            hint.hidden = true;
            drag = null;
            document.body.classList.remove('framing', 'framing-drag');
            frameObjs.leave();
            removeEventListener('keydown', onKey, true);
            ctx.canvas.removeEventListener('pointerdown', onPointerDown, true);
            removeEventListener('pointermove', onPointerMove, true);
            removeEventListener('pointerup', endDrag, true);
            removeEventListener('pointercancel', cancelDrag, true);
            ctx.canvas.removeEventListener('contextmenu', onContextMenu, true);
            offBlock?.();
            offBlock = null;
        }
        function leave(): void {
            if (!on) return;
            on = false;
            cleanup();
            if (prev) {
                // hand the view back to the session (the drone's pose) and restore the pilot's FOV
                ctx.session.cameraOverride = prev.override;
                ctx.session.setCamera(prev.fov, prev.uptilt);
                prev = null;
            }
            // back to the pause menu, still paused
            if (!ctx.session.disposed) {
                ctx.menu.open();
                ctx.resume('frame');
            }
        }
        function enter(): void {
            if (on) return;
            hidePreview();
            on = true;
            prev = { fov: ctx.session.cameraFovDeg, uptilt: ctx.session.cameraUptiltDeg, override: ctx.session.cameraOverride };
            ctx.session.cameraOverride = true;
            ctx.pause('frame');
            // the flight's keys stay quiet while framing; Esc / P are read by onKey above
            offBlock = ctx.keys.block(() => on);
            addEventListener('keydown', onKey, true);
            ctx.canvas.addEventListener('pointerdown', onPointerDown, true);
            // move / up on the window: the drag goes on when the pointer leaves the canvas
            addEventListener('pointermove', onPointerMove, true);
            addEventListener('pointerup', endDrag, true);
            addEventListener('pointercancel', cancelDrag, true);
            ctx.canvas.addEventListener('contextmenu', onContextMenu, true);
            document.body.classList.add('framing');
            frameObjs.enter();
            bar.hidden = false;
            hint.hidden = false;
            paint();
            range.focus({ preventScroll: true });
        }
        ctx.events.on('session', () => {
            if (!on) return;
            on = false;
            cleanup();
            prev = null;
            ctx.resume('frame');
        });
        ctx.menu.add({ id: 'pause.frame', action: null, labelKey: 'framing.menu', order: 25, section: 'flight', header: true, run: () => enter() });
        return () => { hidePreview(); removeEventListener('wheel', onWheel); };
    }
};
