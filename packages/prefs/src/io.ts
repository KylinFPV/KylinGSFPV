// Import planning (A.4): pure functions from (current document, file, mode) to the next document
// and the report the preview shows. The store applies the plan; nothing here touches storage.

import { boundsOf, canonicalJson, checkValue } from './schema';
import type { PresetResolver, Schema, Scope } from './schema';
import { COLLECTION_IDS, clone, isReservedKey, normalizeDoc, own, parseDocInput, sortHistory, validateCollection } from './doc';
import type { CollectionId, Collections, LibraryEntry, PrefsDoc, PrefsFile, PrefsSettings } from './doc';
import { runMigrations } from './migrate';

export interface ImportChange { id: string; key: string | null; from: unknown; to: unknown }
export interface ImportReport {
    ok: boolean;
    fromVersion: number;
    changes: ImportChange[];
    clamped: string[];
    dropped: { id: string; why: string }[];
    unknown: string[];
    collections: Record<CollectionId, { added: number; changed: number }>;
    error?: 'not-a-settings-file' | 'newer-version' | 'corrupt';
}
export type ImportMode = 'replace' | 'merge';
export interface ImportPlan { doc: PrefsDoc | null; report: ImportReport }

/** One stored value: where it sits and what it is. key is the drone or scene id, null for global. */
export interface Entry { scope: Scope; key: string | null; id: string; value: unknown }

export function entriesOf(s: PrefsSettings): Entry[] {
    const out: Entry[] = [];
    for (const [id, value] of Object.entries(s.global)) out.push({ scope: 'global', key: null, id, value });
    for (const scope of ['drone', 'scene'] as const) {
        for (const [key, m] of Object.entries(s[scope])) for (const [id, value] of Object.entries(m)) out.push({ scope, key, id, value });
    }
    return out;
}

/** Own values only: an inherited name (toString, constructor) is never an entry. */
export function entryAt(s: PrefsSettings, scope: Scope, key: string | null, id: string): unknown {
    if (scope === 'global') return own(s.global, id);
    if (key === null) return undefined;
    const m = own(s[scope], key);
    return m === undefined ? undefined : own(m, id);
}

/**
 * Sets (or with `undefined` removes) one entry. A reserved id or key (RESERVED_KEYS) is never
 * written: the maps are plain objects, and '__proto__' or 'constructor' would reach a prototype
 * or a built-in (review must-fix 3). Callers refuse those earlier; this is the last guard.
 */
export function putEntry(s: PrefsSettings, scope: Scope, key: string | null, id: string, value: unknown): void {
    if (isReservedKey(id) || (key !== null && isReservedKey(key))) return;
    if (value === undefined) {
        if (scope === 'global') delete s.global[id];
        else if (key !== null) {
            const m = own(s[scope], key);
            if (!m) return;
            delete m[id];
            if (!Object.keys(m).length) delete s[scope][key];
        }
        return;
    }
    if (scope === 'global') s.global[id] = value;
    else if (key !== null) {
        const m = own(s[scope], key) ?? (s[scope][key] = {});
        m[id] = value;
    }
}

const emptyCounts = (): Record<CollectionId, { added: number; changed: number }> => ({
    radioProfiles: { added: 0, changed: 0 },
    sceneLibrary: { added: 0, changed: 0 },
    stats: { added: 0, changed: 0 },
    ui: { added: 0, changed: 0 },
    sonic: { added: 0, changed: 0 }
});

function fail(error: NonNullable<ImportReport['error']>, fromVersion = 0): ImportPlan {
    return { doc: null, report: { ok: false, fromVersion, changes: [], clamped: [], dropped: [], unknown: [], collections: emptyCounts(), error } };
}

/**
 * Checks every incoming value against its def: out of range is clamped and reported, a wrong type
 * or option is dropped and reported, an unknown id is kept (it may belong to a newer version).
 */
function sanitize(raw: PrefsSettings, schema: Schema, presets: PresetResolver, currentDrone: string | undefined, r: ImportReport): PrefsSettings {
    const out: PrefsSettings = { global: {}, drone: {}, scene: {} };
    const unknown = new Set<string>();
    for (const e of entriesOf(raw)) {
        const def = schema.byId.get(e.id);
        if (!def) {
            unknown.add(e.id);
            putEntry(out, e.scope, e.key, e.id, clone(e.value));
            continue;
        }
        if (def.scope !== e.scope) {
            r.dropped.push({ id: e.id, why: `stored as ${e.scope}, but it is a ${def.scope} setting` });
            continue;
        }
        if (def.persist === false) {
            // lasts for one page load (schema.ts persist); a file never sets it
            r.dropped.push({ id: e.id, why: 'not-stored' });
            continue;
        }
        const bounds = def.type === 'number' ? boundsOf(def, presets, e.scope === 'drone' ? (e.key ?? undefined) : currentDrone) : undefined;
        const c = checkValue(def, e.value, bounds);
        if (!c.ok) {
            r.dropped.push({ id: e.id, why: c.reason });
            continue;
        }
        if (c.clamped) r.clamped.push(e.key === null ? e.id : `${e.id}@${e.key}`);
        putEntry(out, e.scope, e.key, e.id, c.value);
    }
    r.unknown = [...unknown].sort();
    return out;
}

/** Merge rules (A.4): profiles by device key, favourites as a union, history by id with the
 * latest lastFlown. Where the design is silent the rule is idempotent: merging a file twice
 * equals merging it once (stats take the larger total, the warning flag stays set). */
export function mergeCollection<K extends CollectionId>(k: K, cur: Collections[K], inc: Collections[K]): Collections[K] {
    switch (k) {
        case 'radioProfiles': {
            const a = cur as Collections['radioProfiles'], b = inc as Collections['radioProfiles'];
            return { v: 1, items: { ...clone(a.items), ...clone(b.items) }, last: clone(b.last ?? a.last) } as Collections[K];
        }
        case 'sceneLibrary': {
            const a = cur as Collections['sceneLibrary'], b = inc as Collections['sceneLibrary'];
            const byId = new Map<string, LibraryEntry>();
            for (const e of a.history) byId.set(e.id, e);
            for (const e of b.history) {
                const had = byId.get(e.id);
                if (!had || e.lastFlown >= had.lastFlown) byId.set(e.id, e);
            }
            const versions = { ...a.versions };
            for (const [id, v] of Object.entries(b.versions)) versions[id] = Math.max(v, own(versions, id) ?? 1);
            return clone({ v: 1, history: sortHistory([...byId.values()]), favourites: [...a.favourites, ...b.favourites.filter((f) => !a.favourites.includes(f))], filter: b.filter, versions }) as Collections[K];
        }
        case 'stats': {
            const a = cur as Collections['stats'], b = inc as Collections['stats'];
            const byDrone = clone(a.byDrone);
            for (const [id, t] of Object.entries(b.byDrone)) {
                const o = own(byDrone, id);
                byDrone[id] = o ? { flights: Math.max(o.flights, t.flights), airtimeS: Math.max(o.airtimeS, t.airtimeS), distanceM: Math.max(o.distanceM, t.distanceM), crashes: Math.max(o.crashes, t.crashes) } : { ...t };
            }
            return { v: 1, byDrone } as Collections[K];
        }
        case 'ui': {
            const a = cur as Collections['ui'], b = inc as Collections['ui'];
            return { v: 1, warned: a.warned || b.warned } as Collections[K];
        }
        case 'sonic': {
            // per lesson the later visit wins (the same file twice changes nothing); the file's sound settings and lesson win
            const a = cur as Collections['sonic'], b = inc as Collections['sonic'];
            const progress = clone(a.progress);
            for (const [id, p] of Object.entries(b.progress)) {
                const had = own(progress, id);
                const later = !had || Date.parse(p.lastAt) > Date.parse(had.lastAt) || (Date.parse(p.lastAt) === Date.parse(had.lastAt) && p.attempts >= had.attempts);
                if (later) progress[id] = clone(p);
            }
            return { v: 1, prefs: clone(b.prefs ?? a.prefs), progress, current: b.current ?? a.current } as Collections[K];
        }
    }
    return clone(inc);
}

/** What a collection change amounts to for the preview ("1 radio, 3 favourites"). */
function countCollection(k: CollectionId, before: unknown, after: unknown): { added: number; changed: number } {
    const diffMaps = (a: Record<string, unknown>, b: Record<string, unknown>) => {
        let added = 0, changed = 0;
        for (const [id, v] of Object.entries(b)) {
            if (!Object.hasOwn(a, id)) added++;
            else if (canonicalJson(a[id]) !== canonicalJson(v)) changed++;
        }
        for (const id of Object.keys(a)) if (!Object.hasOwn(b, id)) changed++;
        return { added, changed };
    };
    switch (k) {
        case 'radioProfiles': {
            const a = before as Collections['radioProfiles'], b = after as Collections['radioProfiles'];
            const r = diffMaps(a.items, b.items);
            if (canonicalJson(a.last) !== canonicalJson(b.last)) r.changed++;
            return r;
        }
        case 'sceneLibrary': {
            const a = before as Collections['sceneLibrary'], b = after as Collections['sceneLibrary'];
            const r = diffMaps(Object.fromEntries(a.history.map((e) => [e.id, e])), Object.fromEntries(b.history.map((e) => [e.id, e])));
            r.added += b.favourites.filter((f) => !a.favourites.includes(f)).length;
            r.changed += a.favourites.filter((f) => !b.favourites.includes(f)).length;
            if (canonicalJson(a.filter) !== canonicalJson(b.filter)) r.changed++;
            if (canonicalJson(a.versions) !== canonicalJson(b.versions)) r.changed++;
            return r;
        }
        case 'stats':
            return diffMaps((before as Collections['stats']).byDrone, (after as Collections['stats']).byDrone);
        case 'ui':
            return { added: 0, changed: canonicalJson(before) === canonicalJson(after) ? 0 : 1 };
        case 'sonic': {
            const a = before as Collections['sonic'], b = after as Collections['sonic'];
            const r = diffMaps(a.progress, b.progress);
            if (canonicalJson(a.prefs) !== canonicalJson(b.prefs)) r.changed++;
            if (a.current !== b.current) r.changed++;
            return r;
        }
    }
    return { added: 0, changed: 0 };
}

// ---------------------------------------------------------------- the file of one drone (lane p-drone)

/** The marker of a file of one drone: a settings file (same format, same version) with only that drone inside. */
export const DRONE_FILE_KIND = 'drone';

/**
 * A file of one drone: the shape of the settings file (an old page reads it as one), with every entry of scope
 * 'drone' for `drone` and nothing else; `kind`, `drone` and `droneName` say what it is. A drone brought in from
 * Betaflight's `diff all` is that drone's tune.rates / tune.pid / tune.throttle entries, so it travels whole.
 */
export interface DroneFile extends Omit<PrefsFile, 'collections'> {
    kind: typeof DRONE_FILE_KIND;
    drone: string;
    droneName: string;
    collections: Record<string, never>;
}

/** The file of one drone, cut from a whole export (`store.exportFile()`): the drone's own entries only. */
export function droneFileOf(all: PrefsFile, drone: string, droneName: string): DroneFile {
    const own_ = own(all.settings.drone, drone);
    return {
        format: all.format, version: all.version, app: all.app, savedAt: all.savedAt,
        kind: DRONE_FILE_KIND, drone, droneName,
        settings: { global: {}, drone: own_ ? { [drone]: clone(own_) } : {}, scene: {} },
        collections: {},
        exportedAt: all.exportedAt, origin: all.origin
    };
}

/** `gsfpv-drone-<drone name>-YYYY-MM-DD.json` (UTC, like exportFileName): letters and digits of the name, the rest a dash. */
export function droneFileName(droneName: string, nowMs: number): string {
    const slug = droneName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'drone';
    return `gsfpv-drone-${slug}-${new Date(nowMs).toISOString().slice(0, 10)}.json`;
}

/** The drone a parsed file is about, when it is a file of one drone (a reserved or empty id is not). */
function droneOfRaw(raw: Record<string, unknown>): string | null {
    return raw.kind === DRONE_FILE_KIND && typeof raw.drone === 'string' && raw.drone !== '' && !isReservedKey(raw.drone) ? raw.drone : null;
}

/** What a chosen file is, for the Drones page's message: a drone file, a file of all settings, or neither. */
export type FileKind =
    | { kind: 'drone'; drone: string; droneName: string }
    | { kind: 'settings' }
    | { kind: 'other'; error: 'not-a-settings-file' | 'newer-version' | 'corrupt' };

export function fileKindOf(file: unknown): FileKind {
    const p = parseDocInput(file);
    if (!p.ok) return { kind: 'other', error: p.error };
    const drone = droneOfRaw(p.raw);
    if (drone === null) return { kind: 'settings' };
    return { kind: 'drone', drone, droneName: typeof p.raw.droneName === 'string' ? p.raw.droneName : drone };
}

/**
 * The pilot's own values a drone file would change or remove (the owner's rule: anything that deletes the
 * pilot's work asks first). Empty when the pilot had no own value for the drone, or the file brings the same.
 */
export function droneConflicts(report: ImportReport, drone: string): ImportChange[] {
    return report.changes.filter((c) => c.key === drone && c.from !== undefined);
}

/**
 * Plans an import. replace (the default, for moving computers): the file's settings replace all
 * settings, and each collection the file carries replaces ours. merge: the file's values win
 * setting by setting, and collections merge by the rules above. A file of one drone (DRONE_FILE_KIND)
 * touches that drone only: replace swaps that drone's entries for the file's, merge puts the file's
 * over them; every other setting and every collection stays as it is.
 */
export function planImport(current: PrefsDoc, file: unknown, mode: ImportMode, schema: Schema, presets: PresetResolver, currentDrone: string | undefined, app?: string): ImportPlan {
    const p = parseDocInput(file);
    if (!p.ok) return fail(p.error, p.version ?? 0);
    // reserved keys ('__proto__', 'constructor', 'prototype') are dropped where the maps are built,
    // and reported here: a file must not change anything the preview does not show (A.4)
    const reserved: string[] = [];
    const incoming = p.version < schema.version ? runMigrations(p.raw, p.version, { app, dropped: reserved }) : normalizeDoc(p.raw, app, reserved);
    const report: ImportReport = { ok: true, fromVersion: p.version, changes: [], clamped: [], dropped: [], unknown: [], collections: emptyCounts() };
    const settings = sanitize(incoming.settings, schema, presets, currentDrone, report);

    const next = clone(current);
    const drone = droneOfRaw(p.raw);
    if (drone !== null) {
        // a drone file: its drone's entries only; anything else inside is reported and left out
        for (const e of entriesOf(settings)) if (e.scope !== 'drone' || e.key !== drone) report.dropped.push({ id: e.key === null ? e.id : `${e.id}@${e.key}`, why: 'not this drone' });
        if (mode === 'replace') delete next.settings.drone[drone];
        for (const [id, v] of Object.entries(own(settings.drone, drone) ?? {})) putEntry(next.settings, 'drone', drone, id, v);
        for (const path of new Set(reserved)) report.dropped.push({ id: path, why: 'reserved key' });
        return { doc: next, report: withChanges(report, current, next, schema) };
    }

    const rawCols = (p.raw.collections ?? {}) as Record<string, unknown>;
    if (mode === 'replace') next.settings = settings;
    else for (const e of entriesOf(settings)) putEntry(next.settings, e.scope, e.key, e.id, e.value);

    for (const k of COLLECTION_IDS) {
        if (!Object.hasOwn(rawCols, k) || rawCols[k] === undefined) continue;
        const inc = validateCollection(k, rawCols[k], reserved);
        if (!inc) {
            report.dropped.push({ id: `collection.${k}`, why: 'type' });
            continue;
        }
        const merged = mode === 'replace' ? inc : mergeCollection(k, current.collections[k], inc);
        report.collections[k] = countCollection(k, current.collections[k], merged);
        (next.collections as unknown as Record<string, unknown>)[k] = merged;
    }
    // a collection's reserved keys are seen twice (the document, then the collection itself)
    for (const path of new Set(reserved)) report.dropped.push({ id: path, why: 'reserved key' });
    return { doc: next, report: withChanges(report, current, next, schema) };
}

/** The preview's list of changed settings: known settings only; unknown ids are reported on their own. */
function withChanges(report: ImportReport, current: PrefsDoc, next: PrefsDoc, schema: Schema): ImportReport {
    const seen = new Set<string>();
    for (const e of [...entriesOf(current.settings), ...entriesOf(next.settings)]) {
        const k = JSON.stringify([e.scope, e.key, e.id]);
        if (seen.has(k) || !schema.byId.has(e.id)) continue;
        seen.add(k);
        const from = entryAt(current.settings, e.scope, e.key, e.id);
        const to = entryAt(next.settings, e.scope, e.key, e.id);
        if (canonicalJson(from) !== canonicalJson(to)) report.changes.push({ id: e.id, key: e.key, from: clone(from), to: clone(to) });
    }
    return report;
}
