import { expect, it, vi } from 'vitest';
import { readSceneSkybox } from '../../../packages/scenes/src/index';
import { loadSceneSkybox } from '../../../apps/fly/src/session/skybox';

const base = 'https://example.com/id/v3/settings.json';
it('resolves published source URLs relative to the versioned settings', () => {
    expect(readSceneSkybox({ background: { skyboxUrl: 'sky.webp' } }, base)).toBe('https://example.com/id/v3/sky.webp');
    expect(readSceneSkybox({ background: { skybox: { url: 'https://cdn.example.com/sky.hdr', projection: 'box' } } }, base)).toBe('https://cdn.example.com/sky.hdr');
});
it('does not accept missing, unsupported projection or unsafe metadata', () => {
    for (const bg of [{}, { skyboxUrl: 'javascript:alert(1)' }, { skyboxUrl: 'https://x:y@example.com/sky.webp' },
        { skybox: { url: 'sky.webp', projection: 'dome' } }, { skyboxUrl: 123 }, { skyboxUrl: ' ' }]) {
        expect(readSceneSkybox({ background: bg }, base)).toBeUndefined();
    }
});
const renderer = () => ({
    setSkyboxFromBlob: vi.fn(async (_blob: Blob, _label?: string, _signal?: AbortSignal) => {}),
    setSkyboxFromUrl: vi.fn(async (_url: string, _label?: string, _signal?: AbortSignal) => {})
});
it('uses a local folder skybox before the published source or default', async () => {
    const r = renderer();
    const f = new File(['sky'], 'skybox.webp');
    await loadSceneSkybox(r, f, 'source', 'default');
    expect(r.setSkyboxFromBlob).toHaveBeenCalledTimes(1);
    expect(r.setSkyboxFromUrl).not.toHaveBeenCalled();
});
it('uses a source image, then the default if missing or broken', async () => {
    const r = renderer();
    await loadSceneSkybox(r, null, 'source', 'default');
    expect(r.setSkyboxFromUrl.mock.calls.map(a => a[0])).toEqual(['source']);
    r.setSkyboxFromUrl.mockClear().mockRejectedValueOnce(new Error('403'));
    await loadSceneSkybox(r, null, 'source', 'default');
    expect(r.setSkyboxFromUrl.mock.calls.map(a => a[0])).toEqual(['source', 'default']);
    r.setSkyboxFromUrl.mockClear();
    await loadSceneSkybox(r, null, undefined, 'default');
    expect(r.setSkyboxFromUrl.mock.calls.map(a => a[0])).toEqual(['default']);
});
it('a broken local skybox uses the default, and a cancelled source never applies a fallback', async () => {
    const r = renderer();
    r.setSkyboxFromBlob.mockRejectedValueOnce(new Error('invalid'));
    await loadSceneSkybox(r, new File(['bad'], 'skybox.webp'), undefined, 'default');
    expect(r.setSkyboxFromUrl.mock.calls.map(a => a[0])).toEqual(['default']);
    const c = new AbortController();
    r.setSkyboxFromUrl.mockClear().mockImplementationOnce(async () => { c.abort(); throw new Error('cancelled'); });
    await loadSceneSkybox(r, null, 'source', 'default', c.signal);
    expect(r.setSkyboxFromUrl.mock.calls.map(a => a[0])).toEqual(['source']);
});
