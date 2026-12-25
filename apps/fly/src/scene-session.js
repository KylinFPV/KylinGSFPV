// Shared by KylinGSFPV and KylinGSstage. Keep this module browser-only and dependency-free.
// Stage's offline bundle and the FPV client must use exactly the same scene conventions.
export function remoteSceneKey(kind, id) {
    return (kind === 'ztx' ? 'zhitianxia_' : 'supersplat_') + id.toLowerCase();
}

export function selectScene(params, kind, id) {
    for (const key of ['scene', 'ztx', 'content', 'contentFilename']) params.delete(key);
    if (id) params.set(kind === 'ztx' ? 'ztx' : 'scene', id);
}

// Read bounded blocks, including the middle of large scans. The fixed block size is part
// of the persisted format. No file data leaves the browser.
export async function fileSceneKey(file, current = () => true) {
    const block = 4 * 1024 * 1024;
    const subtle = globalThis.crypto?.subtle;
    const digests = new Uint8Array(Math.ceil(file.size / block) * 32);
    // Plain HTTP on a LAN can lack Web Crypto. Keep such origins usable with a separate key space.
    let a = 2166136261, b = 5381;
    for (let pos = 0; pos < file.size; pos += block) {
        if (!current()) return null;
        const bytes = await file.slice(pos, pos + block).arrayBuffer();
        if (subtle) {
            digests.set(new Uint8Array(await subtle.digest('SHA-256', bytes)), (pos / block) * 32);
        } else {
            for (const byte of new Uint8Array(bytes)) {
                a = Math.imul(a ^ byte, 16777619);
                b = Math.imul(b, 33) ^ byte;
            }
        }
    }
    if (!current()) return null;
    const ext = file.name.split('.').pop().toLowerCase();
    const prefix = 'local-v2-' + ext + '-' + file.size + '-';
    if (!subtle) return prefix + 'http-' + (a >>> 0) + '-' + (b >>> 0);
    const id = new Uint8Array(await subtle.digest('SHA-256', digests));
    return prefix + Array.from(id, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Never guess which of several files owned old annotations. Copy only on explicit consent,
// never overwrite a new record and leave the old data available for manual recovery.
export function offerLegacyCopy(prefixes, oldId, newId, message) {
    if (!oldId || oldId === newId) return;
    try {
        const storage = globalThis.localStorage;
        if (!storage) return;
        if (prefixes.some(p => storage.getItem(p + newId) !== null)) return;
        const records = prefixes.map(p => [p, storage.getItem(p + oldId)])
            .filter(([, raw]) => raw && raw !== '[]');
        if (!records.length || !globalThis.confirm(message)) return;
        for (const [prefix, raw] of records) {
            if (storage.getItem(prefix + newId) === null) storage.setItem(prefix + newId, raw);
        }
    } catch (error) {
        console.warn('Could not import legacy annotations', error);
    }
}

// A newer choice invalidates every pending continuation. Serialize viewer construction
// because two engine instances must never attach to the same canvas concurrently.
export function sceneRequests() {
    let generation = 0;
    let tail = Promise.resolve();
    return {
        begin() {
            const token = ++generation;
            return () => token === generation;
        },
        run(current, task) {
            const result = tail.then(() => current() ? task() : false);
            tail = result.catch(() => false);
            return result;
        }
    };
}

export function sceneFileUrl() {
    let owned = null;
    function release() {
        if (owned) URL.revokeObjectURL(owned);
        owned = null;
    }
    return {
        replace(file) {
            const next = file ? URL.createObjectURL(file) : null;
            release();
            owned = next;
            return next;
        },
        release
    };
}
