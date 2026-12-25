// Local scenes: a folder (SuperSplat project export: meta.json + WebP images, scene.compressed.ply or a
// single .sog / .ply, optionally settings.json, scene.voxel.json/.bin and skybox.*) or one .sog / .ply
// file picked in the browser. The files never leave the machine: the engine reads them through object
// URLs or in-memory Responses, and a placeholder same-origin URL carrying the real file name only
// tells the PlayCanvas parsers which format they are looking at (nothing is fetched from it).
import { fileSceneKey, offerLegacyCopy, remoteSceneKey } from './scene-session.js';
import { readSceneCamera } from '@gsfpv/scenes';
import type { ResolvedScene, SceneCamera } from '@gsfpv/scenes';
import type { LoadSplatOptions } from '@gsfpv/render-pc';

export type LocalSceneErrorCode = 'local-empty' | 'local-unsupported' | 'local-read';

export class LocalSceneError extends Error {
    readonly code: LocalSceneErrorCode;
    constructor(code: LocalSceneErrorCode, message: string) {
        super(message);
        this.code = code;
        this.name = 'LocalSceneError';
    }
}

export interface PreparedLocalScene {
    /** folder name or file name shown in the UI */
    name: string;
    scene: ResolvedScene;
    /** how the renderer opens the one content file */
    load: LoadSplatOptions & { filename: string };
    /** scene.voxel.json + scene.voxel.bin from the folder, when both were there */
    walls?: { json: Uint8Array; bin: Uint8Array };
    /** skybox.hdr / skybox.webp / skybox.png / skybox.jpg beside the scene, when present */
    skybox?: File;
    /** free the object URLs made for the SOG images */
    release(): void;
}

export const isLocalSceneId = (id: string): boolean => id.startsWith('local-');

interface Entry {
    file: File;
    /** path inside the picked folder, with forward slashes and no leading folder name */
    rel: string;
    dir: string;
    name: string;
}

function fnv1a(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

function localId(seed: string): string {
    return `local-${fnv1a(seed)}`;
}

const splitRel = (p: string): { dir: string; name: string } => {
    const i = p.lastIndexOf('/');
    return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
};

function folderEntries(files: File[]): Entry[] {
    const raw = files.map((file) => ({ file, path: (file.webkitRelativePath || file.name).replace(/\\/g, '/') }));
    const first = raw[0]?.path.split('/')[0] ?? '';
    const shared = raw.length > 0 && raw.every((x) => x.path.includes('/') && x.path.split('/')[0] === first);
    return raw.map(({ file, path }) => {
        const rel = shared ? path.slice(first.length + 1) : path;
        const { dir, name } = splitRel(rel);
        return { file, rel, dir, name };
    });
}

/** The shallowest file with this name (a folder may wrap the scene in one more directory). */
function shallowest(entries: Entry[], test: (e: Entry) => boolean): Entry | undefined {
    return entries
        .filter(test)
        .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel))[0];
}

function filesInMeta(meta: Record<string, unknown>): string[] {
    const out = new Set<string>();
    const visit = (v: unknown): void => {
        if (Array.isArray(v)) {
            for (const x of v) if (typeof x === 'string' && /\.(webp|png|jpg|jpeg)$/i.test(x)) out.add(x);
            return;
        }
        if (v && typeof v === 'object') for (const x of Object.values(v)) visit(x);
    };
    visit(meta);
    return [...out];
}

function parseSettings(text: string): Record<string, unknown> {
    try {
        const v = JSON.parse(text) as unknown;
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch (e) {
        throw new LocalSceneError('local-read', `settings.json is not valid JSON: ${String((e as Error)?.message ?? e)}`);
    }
}

function baseScene(id: string, name: string, settings: Record<string, unknown>, camera: SceneCamera | null): ResolvedScene {
    const bg = (settings.background as { color?: number[] } | undefined)?.color;
    return {
        id,
        version: 1,
        settings,
        camera,
        contentUrl: '',
        contentKind: 'meta',
        content: [],
        collisionUrl: null,
        background: Array.isArray(bg) && bg.length >= 3 && bg.every((x) => typeof x === 'number') ? bg : undefined,
        tonemapping: typeof settings.tonemapping === 'string' ? settings.tonemapping : undefined
    };
}

function fakeUrl(id: string, filename: string): string {
    const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost';
    return `${origin}/__local/${id}/${encodeURIComponent(filename)}`;
}

/** File bytes, decompressing gzip (CDN-style scene.voxel.bin copies saved with curl --compressed are plain, raw ones gzip). */
async function fileBytes(file: File): Promise<Uint8Array> {
    const raw = new Uint8Array(await file.arrayBuffer());
    if (raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return raw;
}

async function singleFile(file: File, settings: Record<string, unknown>, camera: SceneCamera | null, ztxId?: string, current?: () => boolean): Promise<PreparedLocalScene> {
    const lower = file.name.toLowerCase();
    const kind = lower.endsWith('.sog') ? 'sog' : lower.endsWith('.ply') ? 'ply' : null;
    if (!kind) throw new LocalSceneError('local-unsupported', `${file.name}: only .sog and .ply files open directly`);
    // Downloaded Files get a new lastModified on every visit. Use the provider ID instead.
    const id = ztxId ? 'local-' + remoteSceneKey('ztx', ztxId) : await fileSceneKey(file, current ?? (() => true));
    if (id === null || (current && !current())) throw new DOMException('Scene superseded', 'AbortError');
    if (!ztxId) {
        const previous = localId(`${file.name}|${file.size}|${file.lastModified}`);
        offerLegacyCopy(['kylingsfpv.objects.v1.'], previous, id,
            `Import previously saved objects for ${file.name}? The old record will be preserved.`);
    }
    const url = fakeUrl(id, file.name);
    const scene = baseScene(id, file.name, settings, camera);
    scene.contentUrl = url;
    scene.contentKind = kind;
    scene.content = [{ url, kind, verified: true }];
    return {
        name: file.name,
        scene,
        load: { filename: file.name, contents: new Response(file, { headers: { 'content-length': String(file.size) } }) },
        release: () => undefined
    };
}

/**
 * Build the scene inputs from files the user picked. `name`: the folder or file name shown in the UI.
 * Throws LocalSceneError with a code the picker translates.
 */
export async function prepareLocalScene(files: File[], name: string, ztxId?: string, current?: () => boolean): Promise<PreparedLocalScene> {
    if (files.length === 0) throw new LocalSceneError('local-empty', 'no files were selected');
    const first = files[0]!;
    const fromFolder = files.length > 1 || !!first.webkitRelativePath;
    if (!fromFolder) return singleFile(first, {}, null, ztxId, current);

    const entries = folderEntries(files);
    const print = entries.find((e) => e.name.toLowerCase() === 'scene.compressed.ply');
    const meta = shallowest(entries, (e) => e.name.toLowerCase() === 'meta.json');
    const lod = shallowest(entries, (e) => e.name.toLowerCase() === 'lod-meta.json');
    const sog = shallowest(entries, (e) => e.name.toLowerCase().endsWith('.sog'));
    const ply = shallowest(entries, (e) => e.name.toLowerCase().endsWith('.ply'));
    const chosen = meta ?? print ?? sog ?? ply;
    if (!chosen) {
        if (lod) throw new LocalSceneError('local-unsupported', 'a streamed lod-meta.json folder cannot be opened locally: export it as a .sog or a meta.json folder');
        throw new LocalSceneError('local-empty', 'the folder has no meta.json, scene.compressed.ply, .sog or .ply');
    }
    const baseDir = chosen.dir;
    const at = (fname: string): Entry | undefined => entries.find((e) => e.rel.toLowerCase() === `${baseDir}${fname}`.toLowerCase());
    const settingsEntry = at('settings.json') ?? entries.find((e) => e.rel.toLowerCase() === 'settings.json');
    let settings: Record<string, unknown> = {};
    if (settingsEntry) settings = parseSettings(await settingsEntry.file.text());
    const camera = readSceneCamera(settings);
    const seed = `${name}|${entries.length}|${entries.reduce((n, e) => n + e.file.size, 0)}|${settingsEntry?.file.lastModified ?? 0}`;
    const id = localId(seed);
    const scene = baseScene(id, name, settings, camera);

    const under = entries.filter((e) => e.dir === baseDir);
    const blobUrls: string[] = [];
    const release = (): void => {
        for (const u of blobUrls.splice(0)) URL.revokeObjectURL(u);
    };
    const byRel = new Map<string, File>();
    const byName = new Map<string, File>();
    for (const e of entries) {
        const sub = e.rel.slice(baseDir.length);
        byRel.set(sub.toLowerCase(), e.file);
        if (!byName.has(e.name.toLowerCase())) byName.set(e.name.toLowerCase(), e.file);
    }

    let load: PreparedLocalScene['load'];
    if (chosen === meta) {
        let data: Record<string, unknown>;
        try {
            const v = JSON.parse(await chosen.file.text()) as unknown;
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
            data = v as Record<string, unknown>;
        } catch (e) {
            throw new LocalSceneError('local-read', `meta.json is not valid JSON: ${String((e as Error)?.message ?? e)}`);
        }
        const names = filesInMeta(data);
        for (const f of names) {
            const key = f.replace(/^\.\//, '').replace(/\\/g, '/').toLowerCase();
            if (!byRel.has(key) && !byName.has(key)) throw new LocalSceneError('local-read', `meta.json names ${f}, but the folder does not hold it`);
        }
        const urlFor = new Map<string, string>();
        const mapUrl = (filename: string): string => {
            const key = filename.replace(/^\.\//, '').replace(/\\/g, '/').toLowerCase();
            const hit = urlFor.get(key);
            if (hit) return hit;
            const file = byRel.get(key) ?? byName.get(key);
            if (!file) return filename;
            const url = URL.createObjectURL(file);
            blobUrls.push(url);
            urlFor.set(key, url);
            return url;
        };
        const url = fakeUrl(id, 'meta.json');
        scene.contentUrl = url;
        scene.contentKind = 'meta';
        scene.content = [{ url, kind: 'meta', verified: true }];
        load = { filename: 'meta.json', data, mapUrl };
    } else {
        const lower = chosen.name.toLowerCase();
        const kind = chosen === print || lower.endsWith('.ply') ? 'ply' : 'sog';
        const url = fakeUrl(id, chosen.name);
        scene.contentUrl = url;
        scene.contentKind = kind;
        scene.content = [{ url, kind, verified: true }];
        load = { filename: chosen.name, contents: new Response(chosen.file, { headers: { 'content-length': String(chosen.file.size) } }) };
    }

    const voxelJson = under.find((e) => e.name.toLowerCase() === 'scene.voxel.json');
    const voxelBin = under.find((e) => e.name.toLowerCase() === 'scene.voxel.bin');
    let walls: PreparedLocalScene['walls'];
    if (voxelJson && voxelBin) {
        try {
            walls = { json: await fileBytes(voxelJson.file), bin: await fileBytes(voxelBin.file) };
        } catch (e) {
            console.warn('local scene: the voxel walls could not be read', e);
        }
    }
    const skybox = under.find((e) => /^skybox\.(hdr|webp|png|jpe?g)$/i.test(e.name))?.file;
    return { name, scene, load, walls, skybox, release };
}
