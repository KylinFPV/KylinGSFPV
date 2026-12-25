/** Initial skybox for a scan. Local project file, published source, then the bundled default.
 * A missing/broken skybox must not stop the scan itself from opening.
 */
interface SkyboxTarget {
    setSkyboxFromBlob(blob: Blob, label?: string, signal?: AbortSignal): Promise<void>;
    setSkyboxFromUrl(url: string, label?: string, signal?: AbortSignal): Promise<void>;
}

export async function loadSceneSkybox(renderer: SkyboxTarget, local: File | null | undefined,
    source: string | undefined, fallback: string, signal?: AbortSignal): Promise<void> {
    const tryLoad = async (load: () => Promise<void>): Promise<boolean> => {
        if (signal?.aborted) return false;
        try {
            await load();
            return !signal?.aborted;
        } catch (e) {
            if (!signal?.aborted) console.warn('skybox could not be loaded', e);
            return false;
        }
    };
    // Both remote and fallback loads have bounded fetches. The session cancel always wins.
    const withTimeout = (): AbortSignal => signal
        ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
        : AbortSignal.timeout(12000);
    if (local && await tryLoad(() => renderer.setSkyboxFromBlob(local, local.name, signal))) return;
    if (source && await tryLoad(() => renderer.setSkyboxFromUrl(source, source, withTimeout()))) return;
    await tryLoad(() => renderer.setSkyboxFromUrl(fallback, 'partly_cloudy.webp', withTimeout()));
}
