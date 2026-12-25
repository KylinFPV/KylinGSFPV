// What each stick does, in words, by the pilot's stick mode (lane w6-mode3; the layout itself is @gsfpv/input
// stick-mode.ts STICK_LAYOUT). One place for every text that names a stick: the touch hint (devices/touch.ts), the
// controls card's pads and its radio row (controls-card-logic.ts), the arm line that says which pad to slide down
// (ui/hud.ts) and the drawn wells' labels (ui/radio-art.ts). Pure: the page's t() comes in.

import { STICK_LAYOUT, sideOf } from '@gsfpv/input';
import type { StickMode, StickSide } from '@gsfpv/input';

type T = (key: string, params?: Record<string, string | number>) => string;

/**
 * What the stick on `side` does, short: "throttle (it stays) and turn". `climb`: the throttle stick flies easy play's
 * altitude help (up / down, it springs back) instead of a throttle that stays.
 */
export function stickText(t: T, mode: StickMode, side: StickSide, climb = false): string {
    const p = STICK_LAYOUT[mode][side];
    const y = p.y === 'throttle' && climb ? 'climb' : p.y;
    return t(`stick.pair.${y}.${p.x}`);
}

/** Both sticks in one line: "Left stick: ... Right stick: ...". */
export function sticksLine(t: T, mode: StickMode, climb = false): string {
    return t('stick.line', { l: stickText(t, mode, 'L', climb), r: stickText(t, mode, 'R', climb) });
}

/** A drawn well's label, the functions' names: "Throttle · Yaw" (up/down first, as the wizard names them). */
export function wellLabel(t: T, mode: StickMode, side: StickSide): string {
    const p = STICK_LAYOUT[mode][side];
    return `${t(`wizard.axis.${p.y}`)} · ${t(`wizard.axis.${p.x}`)}`;
}

/** The touch arm line when the throttle is not down: slide the pad that carries the throttle down. */
export function throttleDownText(t: T, mode: StickMode, btn: string): string {
    return t(sideOf('throttle', mode) === 'L' ? 'arm.blocked.throttleTouch' : 'arm.blocked.throttleTouchRight', { btn });
}
