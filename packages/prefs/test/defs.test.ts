import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DRONE_IDS, RATE_BOUNDS, RATE_TYPES, SCHEMA, actionsOf, bindingOf, defineSettings, isCuratedRef, isPresetRef, validateFolder, validatePid, validateRates, validateThrottle, validateTransform } from '../src';
import type { EnumDef, NumDef, SettingDef } from '../src';
import { RATE_BOUNDS as SIM_RATE_BOUNDS, RATES_TYPES as SIM_RATES_TYPES } from '../../sim-core/src/rates';
import { MAIN_SETTINGS, PRESETS, REPO, V02_SETTINGS } from './helpers';

/** Settings a v0.3 wave shipped with its feature (the agent that flips one adds it here). */
const V03_SHIPPED = [
    // W3-5 recording (recording.folder stays planned: it is picked on the recording bar, not in Settings)
    'recording.fps', 'recording.resolution', 'recording.auto', 'recording.splitMin',
    // W3-1 scene rotation (E.3-E.5): Settings -> Scenes
    'scenes.autoSwitch', 'scenes.rotation', 'scenes.order', 'scenes.allowNoWalls',
    // W3-3 scene size around the drone (E.7): the summary panel row, [ ], Settings -> Scenes
    'scene.transform',
    // W4-2 phantom walls (G.3): Settings -> Walls and voxel grid, admin default in showcase.json
    'scene.dropFloaters',
    // v0.5 (owner's message 16): angle mode's strength, tilt limit and horizon strength, advanced rows of Flight
    'level.angleLimitDeg', 'level.strength', 'level.horizonStrength',
    // v0.7 lane R (owner's message 18, item 1): SuperSplat's stochastic drawing, Settings -> Display
    'display.drawing',
    // v0.9 lane R (owner's message 22, item 13): the pilot's splat budget next to Render, Settings -> Display
    'display.budget',
    // v0.10 lane R (owner's message 23, item 3): the class of device the drawing presets use, Settings -> Display
    'display.deviceClass',
    // train 3 lane loadq G6 (owner's message 59): more detail at rest, Settings -> Display
    'display.stillDetail',
    // train 4 lane menu4 (the owner's three kinds of new pilot): the menu level, asked in Before you fly, Settings -> Display
    'ui.menuLevel',
    // train 5 lane p-start: the pilot's own start on a scan (the pause menu's Start here)
    'scene.start',
    // v0.7 lane E (owner's message 18 item 10): the wind of the place and the collision ceiling
    'wind.mode', 'wind.fromDeg', 'wind.speed', 'wind.gust', 'scene.ceiling', 'scene.ceilingM',
    // v0.7 D1 (docs/wip/v07-d1.md): the crosshair (Display), the motor sound (Sound), the scan author notice (Recording)
    'crosshair.shape', 'crosshair.size', 'crosshair.color', 'crosshair.opacity', 'sound.motors', 'sound.volume', 'recording.authorNotice',
    // v0.8 lane D (docs/wip/v08-d.md): prop wash of the 5-inch and cinelifter presets, Settings -> Drone & physics
    'physics.propWash',
    // v0.8 lane A (docs/wip/v08-a.md): easy play for touch and keyboard, Settings -> Controls
    'input.play', 'input.altitudeHelp', 'input.haptics',
    // v0.9 lane B (docs/wip/v09-b.md): the game scheme's mouse and speed, Settings -> Controls
    'input.mouseSensitivity', 'input.mouseInvertY', 'input.gameSpeed',
    // v0.9 lane D (docs/wip/v09-d.md): the cinelifter's camera load, chosen on the drone picker's 3D stage
    'drone.payload',
    // v0.10 lane K (docs/wip/v10-k.md): the "How to fly" card shown when a scan opens, Settings -> Controls
    'input.howToFly',
    // lane center-throttle (docs/wip/center-throttle.md): a radio's or gamepad's left stick, in the centre or from zero
    'input.throttleStyle',
    // lane course4 (lead decision S4): the lap's time shown large when a lap ends, Settings -> Display
    'course.lapSplash',
    // train 5 lane w2-pilot: a touch of the ground crashes from its own, softer speed
    'physics.vCrashGround',
    // lane w6-latency (a pilot's ask, 2026-11-28): the FPV link's video and control delay, Settings -> Camera
    'camera.fpvLink', 'camera.linkVideoMs', 'camera.linkControlMs',
    // lane n-route (t7 plan Part C 2): the light path of the route and the arrows, Settings -> Display
    'course.lightPath', 'course.arrows',
    // lane head-look (the owner's message 86): the goggles' head tracking turns the view, Settings -> Camera
    'camera.headLook'
];

/**
 * docs/architecture-v03.md A.8, row by row, brought up to what main ships (the voxel grid and the
 * walls switch landed before prefs was wired, see defs/voxels.ts and defs/scene.ts): id, group,
 * scope, type, default, apply. 'preset:<field>' = the drone preset's field; 'curated:<field>|x' =
 * the admin's value per scan in showcase.json, else x; null = the preset's own tune.
 */
const A8: [string, string, string, string, unknown, string][] = [
    ['flight.mode', 'flight', 'global', 'enum', 'angle', 'live'],
    ['level.angleLimitDeg', 'flight', 'drone', 'number', 60, 'life'],
    ['level.strength', 'flight', 'drone', 'number', 50, 'life'],
    ['level.horizonStrength', 'flight', 'drone', 'number', 75, 'life'],
    ['crash.enabled', 'crash', 'global', 'bool', true, 'life'],
    ['physics.vCrash', 'crash', 'drone', 'number', 'preset:v_crash_ms', 'life'],
    ['physics.vCrashGround', 'crash', 'drone', 'number', 7, 'life'],
    ['respawn.auto', 'crash', 'global', 'bool', true, 'live'],
    ['respawn.delayS', 'crash', 'global', 'number', 2, 'live'],
    ['respawn.target', 'crash', 'global', 'enum', 'rewind', 'live'],
    ['respawn.rewindS', 'crash', 'global', 'number', 5, 'live'],
    ['respawn.platform', 'crash', 'global', 'bool', true, 'live'],
    ['respawn.keepArmed', 'crash', 'global', 'bool', true, 'live'],
    ['respawn.unstuck', 'crash', 'global', 'bool', true, 'live'],
    ['respawn.showPad', 'crash', 'global', 'bool', false, 'live'],
    ['battery.refill', 'crash', 'global', 'enum', 'start', 'live'],
    ['camera.fovDeg', 'camera', 'drone', 'number', 'preset:camera_fov_deg', 'live'],
    ['camera.uptiltDeg', 'camera', 'drone', 'number', 'preset:camera_uptilt_deg', 'live'],
    ['camera.fpvLink', 'camera', 'global', 'enum', 'off', 'live'],
    ['camera.linkVideoMs', 'camera', 'global', 'number', 0, 'live'],
    ['camera.linkControlMs', 'camera', 'global', 'number', 0, 'live'],
    ['camera.headLook', 'camera', 'global', 'bool', true, 'live'],
    ['display.hud', 'display', 'global', 'bool', true, 'live'],
    ['display.units', 'display', 'global', 'enum', 'metric', 'live'],
    ['display.quality', 'display', 'global', 'number', 1, 'live'],
    ['display.governor', 'display', 'global', 'bool', true, 'live'],
    ['display.latencyGuard', 'display', 'global', 'bool', true, 'live'],
    ['display.drawing', 'display', 'global', 'enum', 'auto', 'live'],
    ['display.budget', 'display', 'global', 'enum', 'auto', 'live'],
    ['display.deviceClass', 'display', 'global', 'enum', 'auto', 'live'],
    ['display.stillDetail', 'display', 'global', 'bool', true, 'live'],
    ['display.reducedMotion', 'display', 'global', 'enum', 'system', 'live'],
    ['display.frameStats', 'display', 'global', 'bool', false, 'live'],
    ['stats.onDisarm', 'display', 'global', 'bool', true, 'live'],
    ['course.lapSplash', 'display', 'global', 'enum', 'large', 'live'],
    ['course.level', 'display', 'global', 'enum', 'beginner', 'live'],
    ['course.gaps', 'display', 'global', 'json', null, 'live'],
    ['course.spread', 'display', 'global', 'enum', 'compact', 'live'],
    ['course.lightPath', 'display', 'global', 'enum', 'lap', 'live'],
    ['course.arrows', 'display', 'global', 'bool', false, 'live'],
    ['ui.language', 'display', 'global', 'enum', 'browser', 'reload'],
    // train 4 lane menu4 (docs/wip/menu-plan.md 2.1): how much of the menus a pilot sees, first row of Display
    ['ui.menuLevel', 'display', 'global', 'enum', 'expert', 'live'],
    ['crosshair.shape', 'display', 'global', 'enum', 'off', 'live'],
    ['crosshair.size', 'display', 'global', 'number', 4, 'live'],
    ['crosshair.color', 'display', 'global', 'enum', 'green', 'live'],
    ['crosshair.opacity', 'display', 'global', 'number', 0.8, 'live'],
    ['sound.motors', 'sound', 'global', 'bool', true, 'live'],
    ['sound.volume', 'sound', 'global', 'number', 15, 'live'],
    ['input.stickMode', 'input', 'global', 'enum', '2', 'live'],
    // v0.8 lane A: easy play (touch and keyboard)
    ['input.play', 'input', 'global', 'enum', 'easy', 'live'],
    ['input.altitudeHelp', 'input', 'global', 'bool', true, 'live'],
    ['input.haptics', 'input', 'global', 'bool', true, 'live'],
    // v0.9 lane B: the game scheme
    ['input.mouseSensitivity', 'input', 'global', 'number', 1, 'live'],
    ['input.mouseInvertY', 'input', 'global', 'bool', false, 'live'],
    ['input.gameSpeed', 'input', 'global', 'enum', 'normal', 'live'],
    // v0.10 lane K: the How to fly card
    ['input.howToFly', 'input', 'global', 'bool', true, 'live'],
    // lane center-throttle: the throttle style of the controller in use
    ['input.throttleStyle', 'input', 'global', 'enum', 'auto', 'live'],
    ['drone.current', 'drone', 'global', 'enum', 'pavo20pro-3s', 'life'],
    ['physics.gravity', 'drone', 'global', 'number', 9.81, 'life'],
    ['physics.gravityMode', 'drone', 'global', 'enum', 'honest', 'life'],
    ['physics.twr', 'drone', 'drone', 'number', 'preset:twr', 'life'],
    ['physics.tauMs', 'drone', 'drone', 'number', 'preset:motor_tau_ms', 'life'],
    ['physics.dragScale', 'drone', 'drone', 'number', 1, 'life'],
    ['physics.ductDrag', 'drone', 'drone', 'number', 'preset:rotor_drag_per_s', 'life'],
    ['physics.propInertia', 'drone', 'drone', 'number', 1, 'life'],
    ['physics.propWash', 'drone', 'drone', 'number', 1, 'life'],
    ['drone.payload', 'drone', 'drone', 'enum', 'komodo', 'life'],
    ['physics.idlePct', 'drone', 'drone', 'number', 'preset:motor_idle', 'life'],
    ['tune.pid', 'tune', 'drone', 'json', null, 'life'],
    ['tune.rates', 'tune', 'drone', 'json', null, 'life'],
    ['tune.throttle', 'tune', 'drone', 'json', null, 'life'],
    ['scenes.autoSwitch', 'scenes', 'global', 'bool', false, 'live'],
    ['scenes.rotation', 'scenes', 'global', 'enum', 'curated', 'live'],
    ['scenes.order', 'scenes', 'global', 'enum', 'sequential', 'live'],
    ['scenes.allowNoWalls', 'scenes', 'global', 'bool', false, 'live'],
    ['scene.transform', 'scenes', 'scene', 'json', null, 'live'],
    ['scene.start', 'scenes', 'scene', 'json', null, 'live'],
    ['scene.dropFloaters', 'voxels', 'scene', 'number', 'curated:dropFloaters|0', 'life'],
    ['scene.walls', 'voxels', 'global', 'enum', 'curated:walls|on', 'life'],
    // v0.7 lane E: the collision ceiling (the admin's catalogue ceilingM per scan; 10 000 m ignores nothing)
    ['scene.ceiling', 'voxels', 'scene', 'enum', 'scene', 'live'],
    ['scene.ceilingM', 'voxels', 'scene', 'number', 'curated:ceilingM|10000', 'live'],
    // v0.7 lane E: the wind of the place, beside gravity
    ['wind.mode', 'drone', 'global', 'enum', 'scene', 'life'],
    ['wind.fromDeg', 'drone', 'scene', 'number', 270, 'life'],
    ['wind.speed', 'drone', 'scene', 'number', 4, 'life'],
    ['wind.gust', 'drone', 'scene', 'number', 2, 'life'],
    ['voxels.show', 'voxels', 'global', 'enum', 'off', 'live'],
    ['voxels.opacity', 'voxels', 'global', 'number', 0.55, 'live'],
    ['voxels.opacityOnly', 'voxels', 'global', 'number', 1, 'live'],
    ['voxels.style', 'voxels', 'global', 'enum', 'wire', 'live'],
    ['voxels.radiusM', 'voxels', 'global', 'number', 20, 'live'],
    ['recording.fps', 'recording', 'global', 'enum', '60', 'live'],
    ['recording.resolution', 'recording', 'global', 'enum', '1080p', 'live'],
    ['recording.auto', 'recording', 'global', 'bool', false, 'live'],
    ['recording.folder', 'recording', 'global', 'json', null, 'live'],
    ['recording.splitMin', 'recording', 'global', 'number', 10, 'live'],
    ['recording.authorNotice', 'recording', 'global', 'bool', true, 'live']
];

/**
 * The fly dictionaries merged as apps/fly/src/i18n.ts merges them (the flat file, then every
 * namespace): a setting's owner may keep its texts in its own namespace (docs 1.3, J.0).
 */
function flyDicts(): Record<string, string>[] {
    const fly = join(REPO, 'packages', 'i18n', 'locales', 'fly');
    const ns = readdirSync(fly).filter((n) => statSync(join(fly, n)).isDirectory());
    return ['en', 'es', 'pl', 'ru'].map((l) => {
        const d = JSON.parse(readFileSync(join(fly, `${l}.json`), 'utf8')) as Record<string, string>;
        for (const n of ns) Object.assign(d, JSON.parse(readFileSync(join(fly, n, `${l}.json`), 'utf8')));
        return d;
    });
}

/**
 * New settings (not in v0.2) that are shipped but lack set.<id> / set.<id>.help in a language of
 * the merged fly dictionaries: the wave that ships a setting adds its text first (I.1 fails without it).
 */
function untranslatedNewShipped(defs: readonly SettingDef[], dicts: Record<string, string>[] = flyDicts()): string[] {
    return defs.filter((d) => d.status === 'shipped' && !V02_SETTINGS.includes(d.id) && dicts.some((t) => !t[`set.${d.id}`] || !t[`set.${d.id}.help`])).map((d) => d.id);
}

/**
 * Shipped in wave 2, each with its settings screen row or control working end to end:
 * W2-1 the H rows (TWR, duct drag, prop inertia, idle), built into the flight model by the app
 * (apps/fly app/prefs.ts overridesFor; tools/bench/test/app-settings.test.ts proves each changes it);
 * W2-3 the flight mode (the mode chip and M); W2-2 crashes and respawn.
 */
const WAVE2_SETTINGS = [
    'physics.twr', 'physics.ductDrag', 'physics.propInertia', 'physics.idlePct',
    'flight.mode',
    // W2-2 respawn: crashes and respawn (C.4-C.8; respawn.showPad stays planned)
    'crash.enabled', 'respawn.auto', 'respawn.delayS', 'respawn.target', 'respawn.rewindS', 'respawn.platform', 'respawn.keepArmed', 'respawn.unstuck', 'battery.refill'
];

describe('SCHEMA is the A.8 table', () => {
    it('has the 96 settings (with the pilot\'s own start of lane p-start; the distance between gates of lane m90-gen; the goggles head look of lane head-look; the light path and arrows of lane n-route; the FPV link latency three of lane w6-latency; the ground-touch threshold of lane w2-pilot; the menu level of lane menu4; the course level and spread of lane gen4b; the lap time on screen of lane course4; the throttle style of lane center-throttle; train 3 lane loadq more detail at rest;the A.8 table of 53, the voxel opacity with the scan hidden, the walls switch, the latency guard, the v0.7 drawing, wind and ceiling, the v0.7 D1 seven, the v0.8 prop wash and lane A three, the v0.9 lane R splat budget, lane B three and lane D camera load, the v0.10 lane R device class and lane K How to fly card), each with its group, scope, type, default and apply', () => {
        expect(SCHEMA.defs).toHaveLength(96);
        const got = SCHEMA.defs.map((d) => [d.id, d.group, d.scope, d.type, isPresetRef(d.default) ? `preset:${d.default.preset}` : isCuratedRef(d.default) ? `curated:${d.default.curated}|${String(d.default.fallback)}` : d.default, d.apply]);
        // order inside a group follows the def files, not the table's rows
        const byId = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));
        expect([...got].sort(byId)).toEqual([...A8].sort(byId));
        expect([...new Set(got.map((r) => r[1]))]).toEqual([...new Set(A8.map((r) => r[1]))]);
    });

    it('existing (v0.2) settings are shipped; a new one ships only with its text in all four languages', () => {
        const shipped = SCHEMA.defs.filter((d) => d.status === 'shipped').map((d) => d.id);
        for (const id of V02_SETTINGS) expect(shipped, id).toContain(id);
        expect(untranslatedNewShipped(SCHEMA.defs)).toEqual([]);
        expect(SCHEMA.defs.every((d) => d.status === 'shipped' || d.status === 'planned')).toBe(true);
    });

    it('what a pilot can change on the live site today is shipped, and nothing else (v0.2 plus main\'s walls switch and voxel grid)', () => {
        // plus what wave 2 ships, each agent's own list (WAVE2_SETTINGS)
        const shipped = SCHEMA.defs.filter((d) => d.status === 'shipped').map((d) => d.id);
        expect([...shipped].sort()).toEqual([...V02_SETTINGS, ...MAIN_SETTINGS, ...WAVE2_SETTINGS, ...V03_SHIPPED].sort());
    });

    it('control: flipping a new setting to shipped before its translations exist is caught', () => {
        const flipped = SCHEMA.defs.map((d) => (d.id === 'respawn.auto' ? { ...d, status: 'shipped' as const } : d));
        const dicts = flyDicts();
        for (const d of dicts) delete d['set.respawn.auto.help'];
        expect(untranslatedNewShipped(flipped, dicts)).toContain('respawn.auto');
    });

    it('the ranges of A.8', () => {
        const range = (id: string) => {
            const d = SCHEMA.byId.get(id) as NumDef;
            return [d.min, d.max];
        };
        expect(range('physics.vCrash')).toEqual([2, 10]);
        expect(range('camera.fovDeg')).toEqual([30, 360]);
        expect(range('respawn.rewindS')).toEqual([1, 30]);
        expect(range('respawn.delayS')).toEqual([0.5, 10]);
        expect(range('level.angleLimitDeg')).toEqual([10, 85]);
        expect(range('physics.idlePct')).toEqual([0, 15]);
        // v0.8: the race quad's 12.5:1 and the cinelifter's 50 ms motors fit; prop wash 0 (off) to 2x
        expect(range('physics.twr')).toEqual([2, 16]);
        expect(range('physics.tauMs')).toEqual([8, 80]);
        expect(range('physics.propWash')).toEqual([0, 2]);
        expect(range('scene.dropFloaters')).toEqual([0, 64]);
        // main's: the test hook clamps the radius to 2-60 m, the opacity slider runs 5-100 %
        expect(range('voxels.radiusM')).toEqual([2, 60]);
        expect(range('voxels.opacity')).toEqual([0.05, 1]);
        expect(range('voxels.opacityOnly')).toEqual([0.05, 1]);
        expect(range('recording.splitMin')).toEqual([1, 30]);
        expect(range('crosshair.size')).toEqual([1, 20]);
        expect(range('crosshair.opacity')).toEqual([0.1, 1]);
        expect(range('sound.volume')).toEqual([0, 100]);
    });

    it('only the voxel view lasts one page load, and the throttle style is the controller profile value (kept in the radio profile); nothing else opts out of storage', () => {
        expect(SCHEMA.defs.filter((d) => d.persist === false).map((d) => d.id).sort()).toEqual(['input.throttleStyle', 'voxels.show']);
    });

    it('drone.current lists exactly the preset files in sim-core', () => {
        const files = readdirSync(join(REPO, 'packages', 'sim-core', 'presets')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
        expect([...DRONE_IDS].sort()).toEqual(files.sort());
        expect(PRESETS.map((p) => p.id).sort()).toEqual(files.sort());
    });

    it('every preset default resolves inside its range on every drone (only fields W1-3 adds may be missing)', () => {
        const missing = new Set<string>();
        for (const d of SCHEMA.defs) {
            if (d.type !== 'number' || !isPresetRef(d.default)) continue;
            for (const p of PRESETS) {
                const f = p.fields[d.default.preset];
                if (typeof f?.value !== 'number') {
                    missing.add(d.default.preset);
                    continue;
                }
                const v = f.value * (d.default.scale ?? 1);
                expect(v, `${d.id} on ${p.id}`).toBeGreaterThanOrEqual(d.min as number);
                expect(v, `${d.id} on ${p.id}`).toBeLessThanOrEqual(d.max as number);
            }
        }
        expect([...missing].filter((f) => f !== 'rotor_drag_per_s')).toEqual([]);
    });

    it('key actions exist in the keymap: M, H, F3, [ ], C and V', () => {
        const withKeys = SCHEMA.defs.filter((d) => actionsOf(d).length).map((d) => [d.id, actionsOf(d)]);
        expect(withKeys).toEqual([
            ['flight.mode', ['mode.cycle']],
            ['display.hud', ['hud.toggle']],
            ['display.frameStats', ['frameStats.toggle']],
            ['input.throttleStyle', ['throttle.style']], // J, lane center-throttle
            ['scene.transform', ['scale.down', 'scale.up']],
            ['scene.walls', ['walls.toggle']], // C, shipped on main; its row showed no key until review C13
            ['voxels.show', ['voxels.cycle']]
        ]);
        for (const [, acts] of withKeys) for (const a of acts as string[]) expect(bindingOf(a)).toBeDefined();
    });

    it('legacy URL parameters: v0.2\'s ?g= ?gm= ?drone= ?governor=, main\'s ?guard= and its this-load switches ?walls= ?voxels= ?vstyle= ?vradius=', () => {
        expect(Object.fromEntries(SCHEMA.defs.filter((d) => d.url).map((d) => [d.url, d.id]))).toEqual({
            governor: 'display.governor', guard: 'display.latencyGuard', drone: 'drone.current', g: 'physics.gravity', gm: 'physics.gravityMode',
            walls: 'scene.walls', voxels: 'voxels.show', vstyle: 'voxels.style', vradius: 'voxels.radiusM',
            drawing: 'display.drawing', // v0.7 lane R: ?drawing=auto|stochastic|sorted for one load (benches)
            payload: 'drone.payload' // v0.9 lane D: ?payload=komodo|bmpcc6kpro|gopro13|none, the cinelifter's camera load
        });
    });
});

describe('defineSettings: a per-scan default and a setting that is never stored', () => {
    const walls = SCHEMA.byId.get('scene.walls') as EnumDef;
    const show = SCHEMA.byId.get('voxels.show') as EnumDef;
    const withDef = (d: SettingDef) => SCHEMA.defs.map((x) => (x.id === d.id ? d : x));

    it('control: the real schema with both passes', () => {
        expect(() => defineSettings(SCHEMA.defs)).not.toThrow();
    });

    it('a curated default on a scene or global setting (never per drone), with a valid fallback and a plain field name', () => {
        expect(() => defineSettings(withDef({ ...walls, scope: 'scene' }))).not.toThrow();
        expect(() => defineSettings(withDef({ ...walls, scope: 'drone' }))).toThrow(/scene\.walls: a curated default needs scope 'scene' or 'global'/);
        expect(() => defineSettings(withDef({ ...walls, default: { curated: 'walls', fallback: 'maybe' } }))).toThrow(/scene\.walls: default 'maybe' is not an option/);
        expect(() => defineSettings(withDef({ ...walls, default: { curated: 'walls.admin', fallback: 'on' } }))).toThrow(/curated field 'walls\.admin' is not a plain name/);
    });

    it('a setting that is never stored must be global, and persist is only ever false', () => {
        expect(() => defineSettings(withDef({ ...show, scope: 'scene' }))).toThrow(/voxels\.show: a setting that is not stored needs scope 'global'/);
        expect(() => defineSettings(withDef({ ...show, persist: true as unknown as false }))).toThrow(/voxels\.show: persist is false or absent/);
    });
});

describe('JSON validators', () => {
    it('rate bounds and types equal sim-core RATE_BOUNDS / RATES_TYPES', () => {
        expect(RATE_BOUNDS).toEqual(SIM_RATE_BOUNDS);
        expect(RATE_TYPES).toEqual(SIM_RATES_TYPES);
    });

    it('rates: QUICK is stored with quickrates_rc_expo; other types never carry it', () => {
        const ax = { rcRate: 100, rate: 230, expo: 20 };
        const q = validateRates({ type: 'QUICK', roll: ax, pitch: ax, yaw: ax, rateLimit: 1998, quickRcExpo: true });
        expect(q?.roll).toEqual({ rcRate: 100, rate: 200, expo: 20 }); // Quick's max rate limit 200 (2000 deg/s)
        expect(q?.quickRcExpo).toBe(true);
        expect(validateRates({ type: 'QUICK', roll: ax, pitch: ax, yaw: ax, rateLimit: 1998, quickRcExpo: 'yes' })?.quickRcExpo).toBe(false);
        expect(validateRates({ type: 'ACTUAL', roll: ax, pitch: ax, yaw: ax, rateLimit: 1998, quickRcExpo: true })).not.toHaveProperty('quickRcExpo');
    });

    it('pid: clamps into 0-250, refuses a missing F term or a string', () => {
        expect(validatePid({ roll: [260, -1, 40, 120], pitch: [1, 2, 3, 4], yaw: [1, 2, 0, 4] })).toEqual({ roll: [250, 0, 40, 120], pitch: [1, 2, 3, 4], yaw: [1, 2, 0, 4] });
        expect(validatePid({ roll: [1, 2, 3], pitch: [1, 2, 3, 4], yaw: [1, 2, 3, 4] })).toBeNull();
        expect(validatePid({ roll: ['1', 2, 3, 4], pitch: [1, 2, 3, 4], yaw: [1, 2, 3, 4] })).toBeNull();
    });

    it('rates: bounds per curve type; an unknown type is refused', () => {
        const r = validateRates({ type: 'KISS', roll: { rcRate: 300, rate: 150, expo: 50 }, pitch: { rcRate: 1, rate: 1, expo: 1 }, yaw: { rcRate: 1, rate: 1, expo: 1 }, rateLimit: 5000 });
        expect(r?.roll).toEqual({ rcRate: 255, rate: 99, expo: 50 });
        expect(r?.rateLimit).toBe(1998);
        expect(validateRates({ type: 'FOO', roll: {}, pitch: {}, yaw: {}, rateLimit: 1998 })).toBeNull();
    });

    it('throttle, transform and folder', () => {
        expect(validateThrottle({ mid: 65, expo: 120 })).toEqual({ mid: 65, expo: 100 });
        expect(validateTransform({ s: 9, t: [0.3, 0, -1.2], v: 2 })).toEqual({ s: 9, t: [0.3, 0, -1.2], v: 2 }); // x9 is in range since x100
        expect(validateTransform({ s: 250, t: [0.3, 0, -1.2], v: 2 })).toEqual({ s: 100, t: [0.3, 0, -1.2], v: 2 });
        expect(validateTransform({ s: 0.1, t: [0, 0, 0] })?.s).toBe(0.25);
        expect(validateTransform({ s: 1.5, t: [0, 0] })).toBeNull();
        expect(validateTransform({ s: 1.5, t: [0, 0, 0] })).toEqual({ s: 1.5, t: [0, 0, 0], v: 0 });
        expect(validateFolder({ name: 'GSFPV' })).toEqual({ name: 'GSFPV' });
        expect(validateFolder({ name: '' })).toBeNull();
    });
});
