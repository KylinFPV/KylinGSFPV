import { afterEach, expect, it, vi } from 'vitest';
import { prepareLocalScene } from '../../../apps/fly/src/local-scene';
import { fileSceneKey, offerLegacyCopy, remoteSceneKey, sceneFileUrl, sceneRequests, selectScene } from '../../../apps/fly/src/scene-session.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function file(time: number, data = '123', name = 'scene.sog') {
    return new File([data], name, { lastModified: time });
}

it('uses a stable Zhitianxia scene ID across downloads, independent of timestamps and filenames', async () => {
    const a = await prepareLocalScene([file(1)], 'a', 'jlg97gxq');
    const b = await prepareLocalScene([file(2, '456', 'b.sog')], 'b', 'jlg97gxq');
    expect(a.scene.id).toBe(b.scene.id);
    expect(a.scene.id).toBe('local-' + remoteSceneKey('ztx', 'JLG97GXQ'));
    expect(a.scene.id).not.toBe('local-' + remoteSceneKey('ztx', '8lyp4mzl'));
});

it('isolates same-name files, including a difference in a middle block, and recognizes a renamed copy', async () => {
    const bytes = new Uint8Array(9 * 1024 * 1024);
    const a = new File([bytes], 'scene.ply', { lastModified: 9 });
    bytes[5 * 1024 * 1024] = 1;
    const b = new File([bytes], 'scene.ply', { lastModified: 9 });
    expect(await fileSceneKey(a)).not.toBe(await fileSceneKey(b));
    expect(await fileSceneKey(file(1))).toBe(await fileSceneKey(file(2, '123', 'new.sog')));
    expect((await prepareLocalScene([file(1)], 'a')).scene.id).toBe(await fileSceneKey(file(1)));
});

it('removes stale provider links on local or SuperSplat choices without losing unrelated options', () => {
    const q = new URLSearchParams('ztx=bad&scene=123&webgl=1&content=old&contentFilename=a');
    selectScene(q, 'supersplat', '8743cdef');
    expect(q.toString()).toBe('webgl=1&scene=8743cdef');
    selectScene(q, 'ztx', 'jlg97gxq');
    expect(q.toString()).toBe('webgl=1&ztx=jlg97gxq');
    selectScene(q, 'local');
    expect(q.toString()).toBe('webgl=1');
});

it('copies old annotations only by consent and never overwrites new data', () => {
    const map = new Map([['cp.file', '[1]'], ['obj.file', '[2]']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v) });
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    const copy = () => offerLegacyCopy(['cp.', 'obj.'], 'file', 'new', 'copy?');
    copy();
    expect(map.has('cp.new')).toBe(false);
    copy();
    expect([map.get('cp.new'), map.get('obj.new'), map.get('obj.file')]).toEqual(['[1]', '[2]', '[2]']);
    map.set('obj.new', '[]');
    copy();
    expect(map.get('obj.new')).toBe('[]');
    expect(confirm).toHaveBeenCalledTimes(2);
});

it('releases only owned URLs exactly once on replacement and disposal', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const slot = sceneFileUrl();
    const a = slot.replace(file(1));
    const b = slot.replace(file(2));
    expect(revoke.mock.calls).toEqual([[a]]);
    slot.replace(null);
    const c = slot.replace(file(3));
    slot.release();
    slot.release();
    expect(revoke.mock.calls).toEqual([[a], [b], [c]]);
});

it('prevents a superseded request from taking over and serializes pending viewer creation', async () => {
    const requests = sceneRequests();
    const first = requests.begin();
    const log: string[] = [];
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const old = requests.run(first, async () => {
        log.push('creating');
        await wait;
        log.push(first() ? 'old' : 'destroy');
        return first();
    });
    await Promise.resolve();
    const current = requests.begin();
    const latest = requests.run(current, async () => { log.push('new'); return true; });
    expect(await fileSceneKey(file(1), first)).toBeNull();
    finish();
    expect(await old).toBe(false);
    expect(await latest).toBe(true);
    expect(await requests.run(first, async () => true)).toBe(false);
    expect(log).toEqual(['creating', 'destroy', 'new']);
});
