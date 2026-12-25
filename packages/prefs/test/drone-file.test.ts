// Lane p-drone (item R-20261115-0001): one drone to a file and back. The file has the settings file's shape with
// only that drone inside; loading it touches that drone only, on this computer or an empty one; a drone brought in
// from Betaflight (its tune entries) travels whole; a file of all settings and a broken file say what they are; the
// pilot's own values that a file would change are named before anything is written.
import { describe, expect, it } from 'vitest';
import { DRONE_FILE_KIND, MemoryBackend, droneConflicts, droneFileName, droneFileOf, fileKindOf } from '../src';
import { T0, mkStore } from './helpers';

const PRO = 'pavo20pro-3s';
const OTHER = 'air65-1s';
const PID = { roll: [54, 111, 44, 0], pitch: [68, 139, 60, 0], yaw: [54, 111, 0, 0] };

/** A pilot's profile: own values for PRO (the camera angle 0, a field of view, a crash threshold, a Betaflight PID), for OTHER, and a global one. */
function profile() {
    const s = mkStore();
    s.set('camera.uptiltDeg', 0, { drone: PRO });
    s.set('camera.fovDeg', 100, { drone: PRO });
    s.set('physics.vCrash', 7, { drone: PRO });
    s.set('tune.pid', PID, { drone: PRO });
    s.set('camera.uptiltDeg', 30, { drone: OTHER });
    s.set('display.hud', false);
    return s;
}
/** JSON text and back, as the file on disk is. */
const disk = (v: unknown): unknown => JSON.parse(JSON.stringify(v, null, 2));

describe('the file of one drone', () => {
    it('holds that drone and every one of its own settings, nothing else; its name has the drone name and the date', () => {
        const s = profile();
        const f = droneFileOf(s.exportFile(), PRO, 'Pavo20 Pro');
        expect(f.kind).toBe(DRONE_FILE_KIND);
        expect(f.drone).toBe(PRO);
        expect(f.format).toBe(s.exportFile().format);
        expect(Object.keys(f.settings.drone)).toEqual([PRO]);
        expect(f.settings.drone[PRO]).toEqual({ 'camera.uptiltDeg': 0, 'camera.fovDeg': 100, 'physics.vCrash': 7, 'tune.pid': PID });
        expect(f.settings.global).toEqual({});
        expect(f.collections).toEqual({});
        expect(droneFileName('Pavo20 Pro', T0)).toBe('gsfpv-drone-pavo20-pro-2026-10-02.json');
    });

    it('saved, changed, loaded with Replace: every value is back and nothing else moves', () => {
        const s = profile();
        const file = disk(droneFileOf(s.exportFile(), PRO, 'Pavo20 Pro'));
        s.set('camera.uptiltDeg', 40, { drone: PRO });
        s.reset('physics.vCrash', { drone: PRO });
        s.set('physics.vCrashGround', 9, { drone: PRO });
        s.set('tune.pid', { roll: [1, 1, 1, 0], pitch: [1, 1, 1, 0], yaw: [1, 1, 0, 0] }, { drone: PRO });
        s.set('display.hud', true);
        const r = s.importFile(file, 'replace');
        expect(r.ok).toBe(true);
        expect(s.get('camera.uptiltDeg', { drone: PRO })).toBe(0);
        expect(s.get('camera.fovDeg', { drone: PRO })).toBe(100);
        expect(s.get('physics.vCrash', { drone: PRO })).toBe(7);
        expect(s.get('tune.pid', { drone: PRO })).toEqual(PID);
        // a value the file does not have is the drone's own no more (Replace is the drone as it was saved)
        expect(s.explicitList({ drone: PRO }).some((e) => e.id === 'physics.vCrashGround')).toBe(false);
        // another drone and the global settings stay (a file of one drone never wipes the rest)
        expect(s.get('camera.uptiltDeg', { drone: OTHER })).toBe(30);
        expect(s.get('display.hud')).toBe(true);
    });

    it('Merge puts the file over the drone and keeps the drone\'s other own values', () => {
        const s = profile();
        const file = disk(droneFileOf(s.exportFile(), PRO, 'Pavo20 Pro'));
        s.set('camera.uptiltDeg', 40, { drone: PRO });
        s.set('physics.vCrashGround', 9, { drone: PRO });
        s.importFile(file, 'merge');
        expect(s.get('camera.uptiltDeg', { drone: PRO })).toBe(0);
        expect(s.get('physics.vCrashGround', { drone: PRO })).toBe(9);
    });

    it('loaded into an EMPTY profile (another computer): the drone is there with all its settings, the brought-in PID whole', () => {
        const file = disk(droneFileOf(profile().exportFile(), PRO, 'Pavo20 Pro'));
        const fresh = mkStore(new MemoryBackend());
        expect(fresh.explicitList().length).toBe(0);
        const preview = fresh.previewImport(file, 'replace');
        expect(preview.ok).toBe(true);
        expect(droneConflicts(preview, PRO)).toEqual([]);
        expect(preview.changes.map((c) => c.id).sort()).toEqual(['camera.fovDeg', 'camera.uptiltDeg', 'physics.vCrash', 'tune.pid']);
        fresh.importFile(file, 'replace');
        expect(fresh.get('camera.uptiltDeg', { drone: PRO })).toBe(0);
        expect(fresh.get('tune.pid', { drone: PRO })).toEqual(PID);
        expect(fresh.explicitList().filter((e) => e.scope !== 'drone')).toEqual([]);
    });

    it('a drone file that carries other entries (edited by hand) changes its drone only and reports the rest', () => {
        const file = disk(droneFileOf(profile().exportFile(), PRO, 'Pavo20 Pro')) as { settings: { global: Record<string, unknown>; drone: Record<string, Record<string, unknown>> } };
        file.settings.global['display.hud'] = false;
        file.settings.drone[OTHER] = { 'camera.uptiltDeg': 5 };
        const fresh = mkStore();
        const r = fresh.importFile(file, 'replace');
        expect(fresh.get('display.hud')).toBe(true);
        expect(fresh.get('camera.uptiltDeg', { drone: OTHER })).not.toBe(5);
        expect(r.dropped.map((d) => d.why)).toEqual(['not this drone', 'not this drone']);
    });

    it('says what a file is: a drone file, a file of all settings, a broken file, someone else\'s JSON', () => {
        const s = profile();
        expect(fileKindOf(disk(droneFileOf(s.exportFile(), PRO, 'Pavo20 Pro')))).toEqual({ kind: 'drone', drone: PRO, droneName: 'Pavo20 Pro' });
        expect(fileKindOf(disk(s.exportFile()))).toEqual({ kind: 'settings' });
        expect(fileKindOf('{ not json')).toEqual({ kind: 'other', error: 'corrupt' });
        expect(fileKindOf({ hello: 'world' })).toEqual({ kind: 'other', error: 'not-a-settings-file' });
        expect(fileKindOf({ ...(disk(s.exportFile()) as object), kind: 'drone', drone: '__proto__' })).toEqual({ kind: 'settings' });
    });

    it('a drone the pilot already has own values for asks first: the values that would change are named', () => {
        const s = profile();
        const file = disk(droneFileOf(s.exportFile(), PRO, 'Pavo20 Pro'));
        s.set('camera.uptiltDeg', 40, { drone: PRO });
        s.set('physics.vCrashGround', 9, { drone: PRO });
        const c = droneConflicts(s.previewImport(file, 'replace'), PRO);
        expect(c.map((x) => [x.id, x.from, x.to])).toEqual([['camera.uptiltDeg', 40, 0], ['physics.vCrashGround', 9, undefined]]);
        // Merge keeps vCrashGround: only the angle would change
        expect(droneConflicts(s.previewImport(file, 'merge'), PRO).map((x) => x.id)).toEqual(['camera.uptiltDeg']);
        // the same values: nothing to ask
        s.set('camera.uptiltDeg', 0, { drone: PRO });
        s.reset('physics.vCrashGround', { drone: PRO });
        expect(droneConflicts(s.previewImport(file, 'replace'), PRO)).toEqual([]);
    });
});
