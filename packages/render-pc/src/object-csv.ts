// 3D reference objects: the plain data model and the CSV interchange format shared with KylinGSstage
// (the SplatScout project's `src/store.js` objectsToCsv). Both projects write the same columns in
// the same order, the same type names and the same four-decimal rounding, and both read the other's
// file back, so a CSV exported by one project imports into the other at the same position and size.
// Pure: no DOM, no PlayCanvas.

export type ObjectType = 'box' | 'sphere' | 'cylinder' | 'cone' | 'capsule' | 'plane' | 'axes';

export const OBJECT_TYPES: readonly ObjectType[] = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'axes'];

/** Type names written to CSV (KylinGSstage's TYPES labels; kept Chinese in every UI language for file parity). */
export const OBJECT_TYPE_LABELS: Record<ObjectType, string> = {
    box: '立方体',
    sphere: '球体',
    cylinder: '圆柱',
    cone: '圆锥',
    capsule: '胶囊',
    plane: '平面',
    axes: '三轴标尺'
};

/** Palette shared with KylinGSstage (the same hex strings are written to CSV). */
export const OBJECT_PALETTE = ['#ff5252', '#ffb74d', '#ffe066', '#69f0ae', '#4fc3f7', '#b388ff', '#ffffff'];

export type Vec3Tuple = [number, number, number];

export interface SceneObject {
    id: string;
    type: ObjectType;
    name: string;
    /** Position in the scan's own coordinates (PlayCanvas app.root frame, the same as KylinGSstage's CSV). */
    position: Vec3Tuple;
    /** Euler angles in degrees, PlayCanvas XYZ order. */
    rotation: Vec3Tuple;
    /** Per-axis scale of the unit primitive (PlayCanvas render component primitive size 1). */
    scale: Vec3Tuple;
    /** CSS hex colour, e.g. #ff5252. */
    color: string;
    /** 0..1 */
    opacity: number;
}

export const CSV_COLUMNS = ['场景', 'ID', '名称', '类型', '位置X', '位置Y', '位置Z', '旋转X', '旋转Y', '旋转Z', '缩放X', '缩放Y', '缩放Z', '颜色', '不透明度'] as const;

const round4 = (v: number): number => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0);

function csvCell(v: unknown): string {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** KylinGSstage's type label for a type id (what CSV writes). */
export function typeLabel(type: ObjectType): string {
    return OBJECT_TYPE_LABELS[type];
}

/** Type id from a CSV cell: KylinGSstage's Chinese label or the type id itself. */
export function parseObjectType(text: string): ObjectType | null {
    const t = text.trim();
    if ((OBJECT_TYPES as readonly string[]).includes(t)) return t as ObjectType;
    for (const id of OBJECT_TYPES) if (OBJECT_TYPE_LABELS[id] === t) return id;
    const lower = t.toLowerCase();
    for (const id of OBJECT_TYPES) {
        if (id === lower) return id;
        if (OBJECT_TYPE_LABELS[id].toLowerCase() === lower) return id;
    }
    return null;
}

/** Serialise objects exactly as KylinGSstage's objectsToCsv (header, column order, CRLF, 4 decimals). */
export function objectsToCsv(list: readonly SceneObject[], sceneName = ''): string {
    const rows = list.map((o) => {
        const pos = o.position ?? [0, 0, 0];
        const rot = o.rotation ?? [0, 0, 0];
        const scl = o.scale ?? [1, 1, 1];
        return [
            sceneName,
            o.id ?? '',
            o.name ?? '',
            OBJECT_TYPE_LABELS[o.type] ?? o.type,
            round4(pos[0]), round4(pos[1]), round4(pos[2]),
            round4(rot[0]), round4(rot[1]), round4(rot[2]),
            round4(scl[0]), round4(scl[1]), round4(scl[2]),
            o.color ?? '',
            round4(o.opacity ?? 1)
        ];
    });
    return [Array.from(CSV_COLUMNS), ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** RFC 4180 rows (quoted fields may hold commas, quotes and line breaks). */
function parseRows(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
            } else cell += c;
            continue;
        }
        if (c === '"') { quoted = true; continue; }
        if (c === ',') { row.push(cell); cell = ''; continue; }
        if (c === '\r' || c === '\n') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            row.push(cell);
            cell = '';
            if (row.some((x) => x.trim() !== '')) rows.push(row);
            row = [];
            continue;
        }
        cell += c;
    }
    row.push(cell);
    if (row.some((x) => x.trim() !== '')) rows.push(row);
    return rows;
}

const HEADER_ALIASES: Record<string, readonly string[]> = {
    id: ['id'],
    name: ['名称', 'name'],
    type: ['类型', 'type'],
    px: ['位置x', 'posx', 'x'],
    py: ['位置y', 'posy', 'y'],
    pz: ['位置z', 'posz', 'z'],
    rx: ['旋转x', 'rotx'],
    ry: ['旋转y', 'roty'],
    rz: ['旋转z', 'rotz'],
    sx: ['缩放x', 'scalex'],
    sy: ['缩放y', 'scaley'],
    sz: ['缩放z', 'scalez'],
    color: ['颜色', 'color'],
    opacity: ['不透明度', 'opacity']
};

function headerIndex(header: string[], key: keyof typeof HEADER_ALIASES): number {
    const names = HEADER_ALIASES[key];
    for (let i = 0; i < header.length; i++) {
        const h = header[i].replace(/^\uFEFF/, '').trim().toLowerCase();
        if (names.includes(h)) return i;
    }
    return -1;
}

/**
 * Parse a KylinGSstage-compatible objects CSV into objects. The scene column is ignored, the ID is
 * kept when present, rotation defaults to 0 and opacity to 1. Throws an Error with the row number
 * on malformed numbers/types or when the required columns are missing.
 */
export function parseObjectsCsv(text: string): SceneObject[] {
    const rows = parseRows(text.replace(/^\uFEFF/, ''));
    if (rows.length === 0) throw new Error('CSV 为空');
    const header = rows[0];
    const col = Object.fromEntries((Object.keys(HEADER_ALIASES) as (keyof typeof HEADER_ALIASES)[]).map((k) => [k, headerIndex(header, k)])) as Record<keyof typeof HEADER_ALIASES, number>;
    for (const k of ['type', 'px', 'py', 'pz', 'sx', 'sy', 'sz'] as const) {
        if (col[k] < 0) throw new Error(`CSV 缺少 ${HEADER_ALIASES[k][0]} 列`);
    }
    const num = (row: string[], idx: number, label: string, line: number, fallback?: number): number => {
        if (idx < 0) return fallback ?? 0;
        const raw = (row[idx] ?? '').trim();
        if (raw === '' && fallback !== undefined) return fallback;
        const v = Number(raw);
        if (!Number.isFinite(v)) throw new Error(`CSV 第 ${line} 行的${label}不是有效数字：${raw}`);
        return v;
    };
    const out: SceneObject[] = [];
    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const line = i + 1;
        const type = parseObjectType(row[col.type] ?? '');
        if (!type) throw new Error(`CSV 第 ${line} 行的类型无法识别：${(row[col.type] ?? '').trim()}`);
        const name = col.name >= 0 ? (row[col.name] ?? '').trim() : '';
        const color = (col.color >= 0 ? (row[col.color] ?? '').trim() : '') || OBJECT_PALETTE[0];
        const opacityRaw = num(row, col.opacity, '不透明度', line, 1);
        out.push({
            id: (col.id >= 0 ? (row[col.id] ?? '').trim() : '') || `csv_${i}`,
            type,
            name: name || OBJECT_TYPE_LABELS[type],
            position: [num(row, col.px, '位置X', line), num(row, col.py, '位置Y', line), num(row, col.pz, '位置Z', line)],
            rotation: [num(row, col.rx, '旋转X', line, 0), num(row, col.ry, '旋转Y', line, 0), num(row, col.rz, '旋转Z', line, 0)],
            scale: [num(row, col.sx, '缩放X', line), num(row, col.sy, '缩放Y', line), num(row, col.sz, '缩放Z', line)],
            color,
            opacity: Math.min(1, Math.max(0, opacityRaw))
        });
    }
    if (out.length === 0) throw new Error('CSV 中没有可导入的 3D 物体');
    return out;
}
