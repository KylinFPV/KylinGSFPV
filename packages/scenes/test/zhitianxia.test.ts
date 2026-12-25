import { describe, expect, it } from 'vitest';
import { parseZtxId, pickZtxSogFile, resolveZtxSog, fetchZtxSog, ztxSogUrl, ztxModelRotation, ztxDefaultCamera, ZtxError } from '../src/index';
import type { FetchLike } from '../src/zhitianxia';

const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const ready = (over: Record<string, unknown> = {}) => [
    { kind: 'splat', status: 'done', size: 34.9, url: 'https://modelres.explorerglobal.cn/models/a.splat' },
    { kind: 'playcanvas_lod', status: 'done', size: 26.1, csign: 'E1.1.lod' },
    { kind: 'sog', status: 'done', size: 12.7, csign: 'E1.1.sog', ...over },
];

const doc = (files = ready()) => ({ succ: true, data: { name: '报恩寺塔', ready_files: files } });
const decode = (env: string) => {
    if (env === 'E1.1.sog') return { u: 'https://modelres.explorerglobal.cn/models/x.sog?auth_key=1', c: 'P1.xxx', exp: Math.floor(Date.now() / 1000) + 3600 };
    throw new Error('bad envelope');
};

describe('parseZtxId', () => {
    it('parses bare ids and model links, lower-cased, wrapped or with query', () => {
        expect(parseZtxId('jlg97gxq')).toBe('jlg97gxq');
        expect(parseZtxId('  JLg97gXq  ')).toBe('jlg97gxq');
        expect(parseZtxId('<https://3d.explorerglobal.cn/model/jlg97gxq>')).toBe('jlg97gxq');
        expect(parseZtxId('3d.explorerglobal.cn/model/jlg97gxq?type=xr')).toBe('jlg97gxq');
        expect(parseZtxId('https://explorerglobal.cn/model/jlg97gxq/')).toBe('jlg97gxq');
    });
    it('rejects author pages, other hosts, super splat links and wrong lengths', () => {
        expect(parseZtxId('https://3d.explorerglobal.cn/models/author/jlg97gxq')).toBeNull();
        expect(parseZtxId('https://superspl.at/scene/jlg97gxq')).toBeNull();
        expect(parseZtxId('jlg97gx')).toBeNull();
        expect(parseZtxId('jlg97gxqq')).toBeNull();
        expect(parseZtxId('jlg97g-x')).toBeNull();
        expect(parseZtxId('')).toBeNull();
    });
});

describe('pickZtxSogFile', () => {
    it('picks only done sog with a non-empty csign', () => {
        expect(pickZtxSogFile(ready())?.kind).toBe('sog');
        expect(pickZtxSogFile([{ kind: 'sog', status: 'pending', csign: 'E1.1.sog' }])).toBeNull();
        expect(pickZtxSogFile([{ kind: 'sog', status: 'done', csign: '  ' }])).toBeNull();
        expect(pickZtxSogFile(null)).toBeNull();
    });
});

describe('resolveZtxSog', () => {
    it('resolves id, name, url, csign and filename from the API', async () => {
        const f: FetchLike = async (u) => {
            expect(u).toBe('https://model-api.explorerglobal.cn/api/public/models/jlg97gxq?view_kind=view');
            return json(doc());
        };
        const r = await resolveZtxSog('jlg97gxq', { fetchFn: f, decodeCsign: decode });
        expect(r).toMatchObject({
            id: 'jlg97gxq',
            name: '报恩寺塔',
            url: 'https://modelres.explorerglobal.cn/models/x.sog?auth_key=1',
            csign: 'P1.xxx',
            filename: 'jlg97gxq.sog',
            size: 12.7,
        });
    });
    it('fails cleanly on invalid id, 404, no sog, expired csign and bad envelope', async () => {
        const ok = async () => json(doc());
        await expect(resolveZtxSog('bad', { fetchFn: ok, decodeCsign: decode })).rejects.toMatchObject({ code: 'invalid-link' });
        await expect(resolveZtxSog('jlg97gxq', { fetchFn: async () => json({ succ: false }, 404), decodeCsign: decode })).rejects.toMatchObject({ code: 'not-found' });
        await expect(resolveZtxSog('jlg97gxq', { fetchFn: async () => json(doc([{ kind: 'splat', status: 'done' }])), decodeCsign: decode })).rejects.toMatchObject({ code: 'unsupported' });
        await expect(resolveZtxSog('jlg97gxq', { fetchFn: ok, decodeCsign: () => ({ u: 'x', c: 'y', exp: 1 }) })).rejects.toMatchObject({ code: 'expired' });
        await expect(resolveZtxSog('jlg97gxq', { fetchFn: ok, decodeCsign: decode2 })).rejects.toMatchObject({ code: 'broken' });
    });
});

const decode2 = () => { throw new Error('bad'); };

describe('fetchZtxSog', () => {
    const info = { id: 'jlg97gxq', name: 'x', url: 'https://modelres.explorerglobal.cn/models/x.sog?auth_key=1', csign: 'P1.xxx', filename: 'jlg97gxq.sog', rotation: [1, 0, 0] as [number, number, number], camera: null };
    it('puts csign in the URL query and downloads with no-referrer, no custom headers', async () => {
        expect(ztxSogUrl(info)).toBe('https://modelres.explorerglobal.cn/models/x.sog?auth_key=1&csign=P1.xxx');
        const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer;
        let seenUrl = '';
        let seenInit: RequestInit | undefined;
        const f: FetchLike = async (u, init) => {
            seenUrl = u;
            seenInit = init;
            return new Response(bytes, { status: 200 });
        };
        const out = await fetchZtxSog(info, { fetchFn: f });
        expect(seenUrl).toBe(ztxSogUrl(info));
        expect(seenInit?.referrerPolicy).toBe('no-referrer');
        expect(seenInit?.headers).toBeUndefined();
        expect(new Uint8Array(out)).toEqual(new Uint8Array(bytes));
    });
    it('throws network on non-ok', async () => {
        const f: FetchLike = async () => new Response('no', { status: 403 });
        await expect(fetchZtxSog(info, { fetchFn: f })).rejects.toBeInstanceOf(ZtxError);
    });
});

describe('ztxModelRotation', () => {
    it('uses showing_detail.info.modelRotate, the rotation the Zhitianxia viewer applies', () => {
        expect(ztxModelRotation({ showing_detail: { info: { modelRotate: [1, 0, 0] } } })).toEqual([1, 0, 0]);
        expect(ztxModelRotation({ showing_detail: { info: { modelRotate: [0, 53.38403937693687, 0] } } })).toEqual([0, 53.38403937693687, 0]);
        expect(ztxModelRotation({ showing_detail: { info: { modelRotate: [0, 0, 180] } } })).toEqual([0, 0, 180]);
    });
    it('falls back to the SOG voxel_params.world_rotate, then to [0, 0, user upload ? 180 : 0]', () => {
        expect(ztxModelRotation({ ready_files: [{ kind: 'sog', status: 'done', voxel_params: { world_rotate: [0, 0, 180] } }] })).toEqual([0, 0, 180]);
        // a user-uploaded point cloud (source_file) without any rotation: upside down by default
        expect(ztxModelRotation({ shooting_detail: { source_file: 'ply', upload_channel: 'web' }, ready_files: [{ kind: 'sog', status: 'done' }] })).toEqual([0, 0, 180]);
        // captured on site (pano / photos) and no recorded rotation: upright
        expect(ztxModelRotation({ shooting_detail: { raw_data: 'insv', upload_channel: 'pcadmin' }, ready_files: [{ kind: 'sog', status: 'done' }] })).toEqual([0, 0, 0]);
        // edited by hand: user upload whatever the capture looks like
        expect(ztxModelRotation({ showing_detail: { info: { user_has_edited_point_cloud: true } }, ready_files: [{ kind: 'sog', status: 'done' }] })).toEqual([0, 0, 180]);
        // unusable values never throw
        expect(ztxModelRotation(null)).toEqual([0, 0, 0]);
        expect(ztxModelRotation({ showing_detail: { info: { modelRotate: ['x', 0, 0] } } })).toEqual([0, 0, 0]);
    });
    it('resolveZtxSog carries the rotation of the model', async () => {
        const f: FetchLike = async () =>
            json({ succ: true, data: { name: '报恩寺塔', ready_files: ready(), showing_detail: { info: { modelRotate: [1, 0, 0] } } } });
        const r = await resolveZtxSog('jlg97gxq', { fetchFn: f, decodeCsign: decode });
        expect(r.rotation).toEqual([1, 0, 0]);
    });
});

describe('ztxDefaultCamera', () => {
    it('reads showing_detail.info.camera: position, lookat and fov (8lyp4mzl / 4l1qyr02)', () => {
        const cam = { fov: 60, position: [-16.76, 2.43, 12.58], lookat: [2.85, 2.13, 4.29], eulerAngles: [4.95, -66.7, 0] };
        expect(ztxDefaultCamera({ showing_detail: { info: { camera: cam } } })).toEqual({
            position: [-16.76, 2.43, 12.58],
            target: [2.85, 2.13, 4.29],
            fov: 60,
        });
    });
    it('looks at rotateCenter / origin when the camera has only a position (jlg97gxq)', () => {
        const cam = { position: [1.43, 0.36, -1.39] };
        expect(ztxDefaultCamera({ showing_detail: { info: { camera: cam, rotateCenter: [0, 0, 0] } } })).toEqual({
            position: [1.43, 0.36, -1.39],
            target: [0, 0, 0],
            fov: 60,
        });
    });
    it('takes the target from eulerAngles when there is no lookat (PlayCanvas XYZ)', () => {
        const c = ztxDefaultCamera({ showing_detail: { info: { camera: { position: [0, 0, 10], eulerAngles: [0, 90, 0], fov: 75 } } } });
        expect(c).not.toBeNull();
        // yaw 90: forward is -X
        expect(c!.target[0]).toBeCloseTo(-10, 6);
        expect(c!.target[1]).toBeCloseTo(0, 6);
        expect(c!.target[2]).toBeCloseTo(10, 6);
        expect(c!.fov).toBe(75);
    });
    it('falls back to openingCameras of the default control type and shifts by rotateCenter / modelPosition', () => {
        const walk = { fov: 60, position: [-16.76, 2.43, 12.58], lookat: [2.85, 2.13, 4.29] };
        const orbit = { fov: 60, position: [10, 20, 30], lookat: [0, 0, 0] };
        const r = ztxDefaultCamera({ showing_detail: { info: { defaultControlType: 'walk', openingCameras: { walk, orbit } } } });
        expect(r?.position).toEqual(walk.position);
        // r = [0, -2*rotateCenter.y, 0] - modelPosition
        const s = ztxDefaultCamera({
            showing_detail: { info: { camera: { position: [1, 2, 3], lookat: [4, 5, 6] }, rotateCenter: [0, 10, 0], modelPosition: [1, 1, 1] } },
        });
        expect(s?.position).toEqual([0, -19, 2]);
        expect(s?.target).toEqual([3, -16, 5]);
        expect(ztxDefaultCamera({ showing_detail: { info: { camera: { position: [2, 2, 2] }, rotateCenter: [0, 0, 0], modelPosition: [0, 0, 0] } } })?.target).toEqual([0, 0, 0]);
    });
    it('returns null when the model carries no usable camera', () => {
        expect(ztxDefaultCamera(null)).toBeNull();
        expect(ztxDefaultCamera({})).toBeNull();
        expect(ztxDefaultCamera({ showing_detail: { info: { modelRotate: [1, 0, 0] } } })).toBeNull();
        expect(ztxDefaultCamera({ showing_detail: { info: { camera: { position: ['x', 0, 0], lookat: [0, 0, 0] } } } })).toBeNull();
    });
    it('resolveZtxSog carries the default camera of the model', async () => {
        const cam = { fov: 60, position: [1.43, 0.36, -1.39], lookat: [0, 0, 0] };
        const f: FetchLike = async () =>
            json({ succ: true, data: { name: '报恩寺塔', ready_files: ready(), showing_detail: { info: { camera: cam } } } });
        const r = await resolveZtxSog('jlg97gxq', { fetchFn: f, decodeCsign: decode });
        expect(r.camera).toEqual({ position: [1.43, 0.36, -1.39], target: [0, 0, 0], fov: 60 });
    });
});
