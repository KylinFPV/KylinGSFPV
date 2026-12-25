// Display (A.8). Owner: W2-1. hud, quality, reduced motion, F3 frame stats and the language are
// v0.2 controls; units, the governor and the latency guard have none (units is hard-coded metric,
// the governor and the guard URL-only), so they stay planned until their rows exist.
import type { SettingDef } from '../schema';

export const DISPLAY_DEFS: readonly SettingDef[] = [
    { id: 'display.hud', group: 'display', scope: 'global', type: 'bool', default: true, apply: 'live', shown: ['settings', 'key'], action: 'hud.toggle', status: 'shipped', since: 1, items: [20] },
    { id: 'display.units', group: 'display', scope: 'global', type: 'enum', options: ['metric', 'imperial'], default: 'metric', apply: 'live', shown: ['settings'], status: 'planned', since: 1, items: [12] },
    // 1.0 is what v0.2 actually flew with; its panel showed 0.7 (D-b)
    { id: 'display.quality', group: 'display', scope: 'global', type: 'number', min: 0, max: 1, step: 0.05, default: 1, apply: 'live', shown: ['settings'], advanced: true, status: 'shipped', since: 1, items: [20] },
    { id: 'display.governor', group: 'display', scope: 'global', type: 'bool', default: true, apply: 'live', shown: ['settings', 'url'], url: 'governor', advanced: true, status: 'planned', since: 1, items: [12] },
    // main's latency guard (render-pc LatencyGuard): it measures rAF -> presentation and, when
    // Chrome's compositor runs frames behind, holds the render loop briefly so Chrome leaves that
    // slow state. URL-only on main (?guard=0: measure, never skip), like the governor: planned
    // until a row exists.
    { id: 'display.latencyGuard', group: 'display', scope: 'global', type: 'bool', default: true, apply: 'live', shown: ['settings', 'url'], url: 'guard', advanced: true, status: 'planned', since: 1 },
    // v0.7 (the owner's item 1, lane R): how the scan is drawn. 'auto' does what the scene's link
    // (superspl.at/scene/<id>?budget=8&stochastic) or the catalogue asks; 'stochastic' is SuperSplat's
    // sort-free beta, 'sorted' the classic drawing. Desktop WebGPU only: phones, tablets and WebGL keep
    // the sorted drawing with a note (packages/render-pc drawing.ts). ?drawing= for a load (benches).
    { id: 'display.drawing', group: 'display', scope: 'global', type: 'enum', options: ['auto', 'stochastic', 'sorted'], default: 'auto', apply: 'live', shown: ['settings', 'url'], url: 'drawing', status: 'shipped', since: 2 },
    // v0.9 (message 22, item 13): stochastic is the DEFAULT on a desktop WebGPU browser now, so 'auto' above is
    // "what the link / the owner / the device decides" and this is the pilot's splat budget on top of it:
    // 'auto' = the link's, the owner's scene entry, else the device's (render-pc drawing.ts BUDGET_OPTIONS,
    // millions of splats). Link > these two settings > the owner's entry > the device's default.
    { id: 'display.budget', group: 'display', scope: 'global', type: 'enum', options: ['auto', '1', '2', '4', '8', '16', '32'], default: 'auto', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // v0.10 (message 23, item 3, lane R): the class of device the site's drawing presets treat this one as. 'auto' =
    // recognised from the browser (render-pc classifyDevice: WebGPU adapter, memory, cores, touch, screen); the
    // others name the class by hand, for a wrong guess. The class picks the preset (drawing, splat budget, top
    // render scale) that 'auto' in Render and Splat budget stands for; the owner edits the presets in the admin.
    { id: 'display.deviceClass', group: 'display', scope: 'global', type: 'enum', options: ['auto', 'desktop-strong', 'desktop-weak', 'tablet', 'phone'], default: 'auto', apply: 'live', shown: ['settings'], status: 'shipped', since: 2 },
    // train 3 lane loadq G6 (owner's message 59): more detail while the craft is still or the flight paused (app/builtin/still.ts)
    { id: 'display.stillDetail', group: 'display', scope: 'global', type: 'bool', default: true, apply: 'live', shown: ['settings'], advanced: true, status: 'shipped', since: 2 },
    // 'system' follows prefers-reduced-motion; v0.2 re-read the OS on every panel open (D-b)
    { id: 'display.reducedMotion', group: 'display', scope: 'global', type: 'enum', options: ['system', 'on', 'off'], default: 'system', apply: 'live', shown: ['settings'], status: 'shipped', since: 1, items: [20] },
    { id: 'display.frameStats', group: 'display', scope: 'global', type: 'bool', default: false, apply: 'live', shown: ['key'], action: 'frameStats.toggle', status: 'shipped', since: 1, items: [12] },
    // kept in the NEXT_LOCALE cookie the landing reads (A.5); 'browser' = no cookie, the page's own language
    { id: 'ui.language', group: 'display', scope: 'global', type: 'enum', options: ['browser', 'en', 'es', 'pl', 'ru', 'zh'], default: 'browser', apply: 'reload', shown: ['settings'], status: 'shipped', since: 1, items: [12] }
];
