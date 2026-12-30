// The page's environment, read once when the page loads: the URL as it was opened (the scene link
// later rewrites ?scene=, nothing else reads it again) and what the browser can do.
import { h } from '../ui/dom';

export const q = new URLSearchParams(location.search);

/**
 * The query string as it is now, for a feature that rewrites its own parameter with history.replaceState and reads it
 * back later in the same page (the courses' `course=`, dropped on a scene switch). Everything else reads `q`.
 */
export const liveSearch = (): string => location.search;

/** A bare /fly/ would start the default scan again. Keep a cancelled load out of Back history. */
export function returnToPicker(): void {
    location.replace('?home=1');
}

export const hasWebGPU = typeof navigator !== 'undefined' && !!(navigator as Navigator & { gpu?: unknown }).gpu;
export const hasHid = typeof navigator !== 'undefined' && 'hid' in navigator;
export const isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

// Public candidate: no usage counters or analytics requests.
export function beacon(_e: string, _p: Record<string, string | number | boolean> = {}, _ga: Record<string, string | number | boolean | undefined> = {}): void { }

/** A note along the top edge (no WebGPU, no WebHID); ui/hud.ts stacks them under each other. */
export function banner(ui: HTMLElement, text: string, kind: string): void {
    ui.append(h('div', { class: 'banner', role: 'note', 'data-testid': 'banner', 'data-kind': kind }, text));
}
