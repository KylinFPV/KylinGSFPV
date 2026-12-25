import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, OBJECT_PALETTE, OBJECT_TYPE_LABELS, objectsToCsv, parseObjectType, parseObjectsCsv } from '../src/object-csv';
import type { SceneObject } from '../src/object-csv';

const sample: SceneObject[] = [
    { id: 'a1', type: 'box', name: '测试箱', position: [0.5, 1.25, -2.5], rotation: [10, 20, 30], scale: [0.4, 0.6, 0.8], color: '#4fc3f7', opacity: 1 },
    { id: 'b2', type: 'sphere', name: '球, 带逗号 "x"', position: [-1.2, 0.8, -3.1], rotation: [0, 45, 0], scale: [0.35, 0.35, 0.35], color: '#ff5252', opacity: 0.5 },
    { id: 'c3', type: 'axes', name: '三轴', position: [0, 0, 0], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5], color: '#69f0ae', opacity: 1 }
];

describe('3D object CSV (SceneScout parity)', () => {
    it('writes the exact SceneScout header, type labels, CRLF and four-decimal rounding', () => {
        const csv = objectsToCsv([{ ...sample[0], position: [0.123456, -1, 2.00004] }], 'scene.sog');
        const lines = csv.split('\r\n');
        expect(lines[0]).toBe(Array.from(CSV_COLUMNS).join(','));
        expect(lines[0]).toBe('场景,ID,名称,类型,位置X,位置Y,位置Z,旋转X,旋转Y,旋转Z,缩放X,缩放Y,缩放Z,颜色,不透明度');
        expect(lines[1]).toBe('scene.sog,a1,测试箱,立方体,0.1235,-1,2,10,20,30,0.4,0.6,0.8,#4fc3f7,1');
    });

    it('round-trips quoted names, commas, quotes, colours, opacity, rotation and scale', () => {
        const csv = objectsToCsv(sample, 'scene.sog');
        expect(csv).toContain('"球, 带逗号 ""x"""');
        const parsed = parseObjectsCsv(csv);
        expect(parsed).toEqual(sample);
    });

    it('accepts type ids and Chinese labels, ignores the scene column and fills defaults', () => {
        const text = '场景,ID,名称,类型,位置X,位置Y,位置Z,缩放X,缩放Y,缩放Z\nscene.sog,id1,,box,1,2,3,4,5,6\nscene.sog,,自定义,三轴标尺,7,8,9,1,1,1\n';
        const parsed = parseObjectsCsv(text);
        expect(parsed).toHaveLength(2);
        expect(parsed[0]).toMatchObject({ id: 'id1', type: 'box', name: '立方体', position: [1, 2, 3], rotation: [0, 0, 0], scale: [4, 5, 6], color: OBJECT_PALETTE[0], opacity: 1 });
        expect(parsed[1]).toMatchObject({ id: 'csv_2', type: 'axes', name: '自定义', position: [7, 8, 9], rotation: [0, 0, 0], scale: [1, 1, 1] });
    });

    it('rejects malformed numbers, unknown types and missing columns with a clear error', () => {
        expect(() => parseObjectsCsv('场景,ID\n1,2')).toThrow(/缺少/);
        expect(() => parseObjectsCsv('类型,位置X,位置Y,位置Z,缩放X,缩放Y,缩放Z\n火星,1,2,3,1,1,1')).toThrow(/类型无法识别/);
        expect(() => parseObjectsCsv('类型,位置X,位置Y,位置Z,缩放X,缩放Y,缩放Z\nbox,abc,2,3,1,1,1')).toThrow(/位置X/);
    });

    it('parses every type label and id', () => {
        for (const [id, label] of Object.entries(OBJECT_TYPE_LABELS)) {
            expect(parseObjectType(id)).toBe(id);
            expect(parseObjectType(label)).toBe(id);
            expect(parseObjectType(` ${label} `)).toBe(id);
        }
        expect(parseObjectType('unknown')).toBeNull();
    });
});
