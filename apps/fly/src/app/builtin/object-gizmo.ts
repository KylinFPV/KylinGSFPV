// Three-axis transform handle (gizmo) for the selected custom 3D object while framing mode is up:
// a transparent overlay canvas (CSS pixels, DPR <= 2) that projects the object's wireframe, the
// translate arrows / scale squares / rotate rings and the view helpers (XYZ compass, scale bar,
// off-screen direction arrow) every frame through the flight camera.
//
// Ported from KylinGSstage src/gizmo.js to the PlayCanvas camera: all geometry lives in the scan
// frame (raw object coordinates) and the host projects raw points through the camera
// (SceneObjects.projectRaw), so the handle matches the object at every rectilinear FOV (up to 120°;
// the host hides the overlay while the fisheye lens is active).
import { Quat, Vec3 } from '@gsfpv/render-pc';
import type { SceneObject, Vec3Tuple } from '@gsfpv/render-pc';
import { t } from '../../i18n';

/** Handle modes: move along the axes / rotate around them / scale along them. */
export type GizmoMode = 'translate' | 'rotate' | 'scale';

export interface GizmoProjection {
    /** CSS pixels from the canvas' top-left */
    x: number;
    y: number;
    /** distance ahead of the camera along its forward axis (negative = behind) */
    ahead: number;
}

export interface GizmoRay {
    origin: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
}

export interface GizmoHost {
    /** overlay container (fixed full-viewport layer, pointer-events none) */
    parent: HTMLElement;
    /** selected object in the scan frame, null when nothing is selected */
    getSelected(): SceneObject | null;
    getMode(): GizmoMode;
    getUniform(): boolean;
    /** false hides the whole overlay (not framing, fisheye lens on, objects hidden) */
    isShown(): boolean;
    /** scan-frame point -> CSS px + forward depth (SceneObjects.projectRaw) */
    project(x: number, y: number, z: number): GizmoProjection | null;
    /** camera position in the scan frame */
    getCameraPos(): Vec3Tuple | null;
    /** scan-frame ray under a client (CSS px) position */
    rayFromClient(clientX: number, clientY: number): GizmoRay | null;
    /** flight camera world view matrix (the scan frame's axes coincide with the world axes) */
    getViewMatrix(): ArrayLike<number> | null;
    getFovDeg(): number;
    /** drag updates (persist false); the caller pushes history once per drag */
    onDrag(patch: { position?: Vec3Tuple; rotation?: Vec3Tuple; scale?: Vec3Tuple }): void;
    /** drag ended (commit) */
    onCommit(): void;
    /** cursor hint over the canvas: hover an axis, dragging, or none */
    onCursor(state: 'hover' | 'drag' | null): void;
}

const AXES = [
    { id: 0, key: 'x', name: 'X', color: '#ff5252', dir: { x: 1, y: 0, z: 0 } },
    { id: 1, key: 'y', name: 'Y', color: '#69f0ae', dir: { x: 0, y: 1, z: 0 } },
    { id: 2, key: 'z', name: 'Z', color: '#4fc3f7', dir: { x: 0, y: 0, z: 1 } }
] as const;
const HANDLE_PX = 86; // axis handle length on screen (CSS px)
const LABEL_GAP = 14; // axis letter disc distance past the arrow tip
const LABEL_R = 9;
const HIT_PX = 12; // arrow / shaft hit radius
const RING_RADII = [60, 72, 84]; // rotate-mode ring radii on screen
const RING_ANGLES = [-Math.PI / 2, 0.15, Math.PI / 4]; // X top, Y right, Z lower right
const RING_SEGMENTS = 48;
const DPR_MAX = 2;
const COMPASS_C = { x: 54, y: 54, r: 27 };

// basis of each rotate ring (plane perpendicular to the axis)
const RING_BASIS = [
    [{ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }], // X ring: YZ
    [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }], // Y ring: XZ
    [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }] // Z ring: XY
] as const;

// unit cube (±0.5): 8 corners, 12 edges, 6 faces
const BOX_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5],
    [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5]
];
const BOX_EDGES: ReadonlyArray<readonly [number, number]> = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7]
];
const BOX_FACES: ReadonlyArray<readonly number[]> = [
    [0, 1, 3, 2], [4, 5, 7, 6],
    [0, 1, 5, 4], [2, 3, 7, 6],
    [0, 2, 6, 4], [1, 3, 7, 5]
];

type P2 = { x: number; y: number };

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - ax, py - ay);
    let k = ((px - ax) * dx + (py - ay) * dy) / len2;
    k = Math.max(0, Math.min(1, k));
    return Math.hypot(px - (ax + dx * k), py - (ay + dy * k));
}

/** Closest parameter on the axis line (p0 + s * D) to the screen ray (origin + t * dir); null when parallel. */
function axisParam(ray: GizmoRay, p0: { x: number; y: number; z: number }, D: { x: number; y: number; z: number }): number | null {
    const w0x = ray.origin.x - p0.x;
    const w0y = ray.origin.y - p0.y;
    const w0z = ray.origin.z - p0.z;
    const b = ray.dir.x * D.x + ray.dir.y * D.y + ray.dir.z * D.z;
    const d = ray.dir.x * w0x + ray.dir.y * w0y + ray.dir.z * w0z;
    const e = D.x * w0x + D.y * w0y + D.z * w0z;
    const denom = 1 - b * b;
    if (denom < 1e-4) return null;
    return (e - b * d) / denom;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

export function createObjectGizmo(host: GizmoHost) {
    const canvas = document.createElement('canvas');
    canvas.className = 'frame-gizmo';
    canvas.dataset.testid = 'object-gizmo';
    canvas.setAttribute('aria-hidden', 'true');
    host.parent.append(canvas);
    const ctx = canvas.getContext('2d')!;

    let hoverAxis: number | null = null;
    let drag: {
        axis: number;
        mode: GizmoMode;
        pointerId: number;
        startPos: Vec3Tuple;
        startRot: Vec3Tuple;
        startScale: Vec3Tuple;
        startWorld: { x: number; y: number; z: number };
        axisLen: number;
        cx?: number;
        cy?: number;
        startAngle?: number;
        startT?: number | null;
        startScreen?: P2;
    } | null = null;
    let cached: Layout | null = null;
    let raf = 0;
    let disposed = false;
    let cursorState: 'hover' | 'drag' | null = null;

    interface AxisLayout {
        id: number;
        name: string;
        color: string;
        dir: { x: number; y: number; z: number };
        tip: P2 | null;
        away: boolean;
    }
    interface Layout {
        rect: { left: number; top: number; width: number; height: number };
        center: P2;
        axes: AxisLayout[];
        axisLen: number;
        world: { x: number; y: number; z: number };
        sel: SceneObject;
        camPos: Vec3Tuple;
        toCam: { x: number; y: number; z: number };
        dist: number;
        rings: { pts: P2[]; ok: boolean; away: boolean }[];
        ahead: number;
        fovDeg: number;
    }

    function updateCursor(): void {
        const next: 'hover' | 'drag' | null = drag ? 'drag' : hoverAxis != null ? 'hover' : null;
        if (next === cursorState) return;
        cursorState = next;
        host.onCursor(next);
    }

    // project the selected object's centre, three axis tips and rotate rings to overlay pixels
    function layout(): Layout | null {
        const sel = host.getSelected();
        const cp = host.getCameraPos();
        if (!sel || !cp) return null;
        const rect = host.parent.getBoundingClientRect();
        const fovDeg = host.getFovDeg();
        const [px, py, pz] = sel.position;
        const centerProj = host.project(px, py, pz);
        if (!centerProj || centerProj.ahead <= 1e-4) return null; // centre behind / at the camera
        const center = { x: centerProj.x, y: centerProj.y };
        const toCam = { x: cp[0] - px, y: cp[1] - py, z: cp[2] - pz };
        const dist = Math.hypot(toCam.x, toCam.y, toCam.z);
        const halfFov = (fovDeg * Math.PI) / 360;
        // world length that spans HANDLE_PX CSS px at the object's depth (horizontal FOV, overlay width)
        const axisLen = Math.max(1e-4, (HANDLE_PX * 2 * dist * Math.tan(halfFov)) / Math.max(1, rect.width));
        const axes: AxisLayout[] = AXES.map((ax) => {
            const tp = host.project(px + ax.dir.x * axisLen, py + ax.dir.y * axisLen, pz + ax.dir.z * axisLen);
            const ahead = dot(ax.dir, toCam) >= 0; // axis points toward the camera
            return {
                id: ax.id, name: ax.name, color: ax.color, dir: { ...ax.dir },
                tip: tp && tp.ahead > 1e-4 ? { x: tp.x, y: tp.y } : null,
                away: !ahead
            };
        });
        const rings = RING_BASIS.map(([u, v], i) => {
            const rw = axisLen * (RING_RADII[i] / HANDLE_PX);
            const pts: P2[] = [];
            let ok = true;
            for (let k = 0; k < RING_SEGMENTS; k += 1) {
                const a = (k / RING_SEGMENTS) * Math.PI * 2;
                const c = Math.cos(a) * rw;
                const s = Math.sin(a) * rw;
                const p = host.project(
                    px + u.x * c + v.x * s,
                    py + u.y * c + v.y * s,
                    pz + u.z * c + v.z * s
                );
                if (!p || p.ahead <= 1e-4) { ok = false; break; }
                pts.push({ x: p.x, y: p.y });
            }
            const facing = AXES[i].dir.x * toCam.x + AXES[i].dir.y * toCam.y + AXES[i].dir.z * toCam.z;
            return { pts, ok: ok && pts.length === RING_SEGMENTS, away: facing < 0 };
        });
        return { rect, center, axes, axisLen, world: { x: px, y: py, z: pz }, sel, camPos: cp, toCam, dist, rings, ahead: centerProj.ahead, fovDeg };
    }

    // local unit cube -> rotation/scale/translation (scan frame) -> overlay pixels; null if any corner is behind the camera
    function boxProjection(sel: SceneObject): P2[] | null {
        const q = new Quat().setFromEulerAngles(sel.rotation[0], sel.rotation[1], sel.rotation[2]);
        const pts: P2[] = [];
        const local = new Vec3();
        for (const [bx, by, bz] of BOX_CORNERS) {
            local.set(bx * sel.scale[0], by * sel.scale[1], bz * sel.scale[2]);
            q.transformVector(local, local);
            const p = host.project(local.x + sel.position[0], local.y + sel.position[1], local.z + sel.position[2]);
            if (!p || p.ahead <= 1e-4) return null;
            pts.push({ x: p.x, y: p.y });
        }
        return pts;
    }

    function drawWireframe(pts: P2[] | null, active: boolean): void {
        if (!pts) return;
        ctx.fillStyle = active ? 'rgba(255, 183, 77, 0.17)' : 'rgba(230, 233, 239, 0.065)';
        for (const f of BOX_FACES) {
            ctx.beginPath();
            ctx.moveTo(pts[f[0]].x, pts[f[0]].y);
            for (let i = 1; i < f.length; i += 1) ctx.lineTo(pts[f[i]].x, pts[f[i]].y);
            ctx.closePath();
            ctx.fill();
        }
        ctx.strokeStyle = active ? '#ffb74d' : 'rgba(230, 233, 239, 0.82)';
        ctx.lineWidth = active ? 2.4 : 1.4;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (const [a, b] of BOX_EDGES) {
            ctx.moveTo(pts[a].x, pts[a].y);
            ctx.lineTo(pts[b].x, pts[b].y);
        }
        ctx.stroke();
        if (active) {
            ctx.fillStyle = '#ffb74d';
            for (const p of pts) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
                ctx.fill();
            }
        }
    }

    function drawAxes(center: P2, axes: readonly AxisLayout[], mode: GizmoMode): void {
        for (const ax of axes) {
            if (!ax.tip) continue;
            const active = drag?.axis === ax.id || hoverAxis === ax.id;
            const dx = ax.tip.x - center.x;
            const dy = ax.tip.y - center.y;
            const len = Math.hypot(dx, dy);
            if (len < 2) continue;
            const ux = dx / len;
            const uy = dy / len;
            ctx.save();
            ctx.globalAlpha = active || !ax.away ? 1 : 0.38;
            ctx.strokeStyle = ax.color;
            ctx.lineWidth = active ? 5 : 3;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(center.x, center.y);
            ctx.lineTo(ax.tip.x, ax.tip.y);
            ctx.stroke();
            ctx.fillStyle = ax.color;
            if (mode === 'scale') {
                const half = active ? 6 : 5;
                ctx.fillRect(ax.tip.x - half, ax.tip.y - half, half * 2, half * 2);
            } else {
                const bx = ax.tip.x - ux * 13;
                const by = ax.tip.y - uy * 13;
                const wing = active ? 7 : 5.5;
                ctx.beginPath();
                ctx.moveTo(ax.tip.x, ax.tip.y);
                ctx.lineTo(bx - uy * wing, by + ux * wing);
                ctx.lineTo(bx + uy * wing, by - ux * wing);
                ctx.closePath();
                ctx.fill();
            }
            const lx = ax.tip.x + ux * LABEL_GAP;
            const ly = ax.tip.y + uy * LABEL_GAP;
            ctx.fillStyle = active ? '#ffffff' : ax.color;
            ctx.beginPath();
            ctx.arc(lx, ly, LABEL_R, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = active ? ax.color : '#08121f';
            ctx.font = '700 11px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(ax.name, lx, ly + 0.5);
            ctx.restore();
        }
    }

    function drawRings(L: Layout): void {
        L.rings.forEach((ring, i) => {
            if (!ring.ok || ring.pts.length < 3) return;
            const ax = AXES[i];
            const active = drag?.axis === ax.id || hoverAxis === ax.id;
            ctx.save();
            ctx.globalAlpha = active || !ring.away ? 1 : 0.35;
            ctx.strokeStyle = ax.color;
            ctx.lineWidth = active ? 5 : 3;
            ctx.beginPath();
            ctx.moveTo(ring.pts[0].x, ring.pts[0].y);
            for (let k = 1; k < ring.pts.length; k += 1) ctx.lineTo(ring.pts[k].x, ring.pts[k].y);
            ctx.closePath();
            ctx.stroke();
            const a = RING_ANGLES[i];
            const [u, v] = RING_BASIS[i];
            const rw = L.axisLen * (RING_RADII[i] / HANDLE_PX);
            const c = Math.cos(a) * rw;
            const s = Math.sin(a) * rw;
            const lp = host.project(
                L.world.x + u.x * c + v.x * s,
                L.world.y + u.y * c + v.y * s,
                L.world.z + u.z * c + v.z * s
            );
            if (lp && lp.ahead > 1e-4) {
                ctx.globalAlpha = 1;
                ctx.fillStyle = active ? '#ffffff' : ax.color;
                ctx.beginPath();
                ctx.arc(lp.x, lp.y, LABEL_R, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = active ? ax.color : '#08121f';
                ctx.font = '700 11px system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(ax.name, lp.x, lp.y + 0.5);
            }
            ctx.restore();
        });
    }

    // top-left XYZ compass + scale bar (drawn whenever the overlay is up, selection or not)
    function drawCompass(L: Layout | null): void {
        const vm = host.getViewMatrix();
        if (!vm) return;
        const { x: cx, y: cy, r: R } = COMPASS_C;
        ctx.save();
        ctx.fillStyle = 'rgba(20, 23, 28, .72)';
        ctx.strokeStyle = 'rgba(255, 255, 255, .14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, R + 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        const items = AXES.map((ax) => {
            const d = ax.dir;
            const sx = vm[0] * d.x + vm[4] * d.y + vm[8] * d.z;
            const sy = vm[1] * d.x + vm[5] * d.y + vm[9] * d.z;
            const sz = vm[2] * d.x + vm[6] * d.y + vm[10] * d.z;
            return { ax, sx, sy, sz };
        }).sort((a, b) => a.sz - b.sz);
        for (const it of items) {
            const ex = cx + it.sx * R;
            const ey = cy - it.sy * R;
            ctx.globalAlpha = it.sz < 0 ? 0.45 : 1;
            ctx.strokeStyle = it.ax.color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            ctx.fillStyle = it.ax.color;
            ctx.beginPath();
            ctx.arc(ex, ey, 7.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#08121f';
            ctx.font = '700 9px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(it.ax.name, ex, ey + 0.5);
        }
        ctx.restore();

        // scale bar at the selected object's depth, rounded to 1/2/5 x 10^n scan units
        if (L && L.ahead > 0.01 && L.rect.width > 0) {
            const worldPerPx = (2 * L.ahead * Math.tan((L.fovDeg * Math.PI) / 360)) / Math.max(1, L.rect.width);
            const raw = worldPerPx * 70;
            const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
            const m = raw / p;
            const nice = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
            const barPx = nice / worldPerPx;
            const x = 14;
            const y = cy + R + 30;
            ctx.save();
            ctx.strokeStyle = 'rgba(230, 233, 239, .85)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x, y - 4);
            ctx.lineTo(x, y);
            ctx.lineTo(x + barPx, y);
            ctx.lineTo(x + barPx, y - 4);
            ctx.stroke();
            ctx.fillStyle = 'rgba(230, 233, 239, .9)';
            ctx.font = '600 11px system-ui, sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillText(`≈ ${+nice.toPrecision(3)} ${t('objects.unit')}`, x, y - 5);
            ctx.restore();
        }
    }

    // off-screen (or behind-camera) indicator arrow for the selected object
    function drawOffscreen(sel: SceneObject, rect: DOMRect | { width: number; height: number }, vm: ArrayLike<number> | null): void {
        if (!vm) return;
        const px = sel.position[0];
        const py = sel.position[1];
        const pz = sel.position[2];
        const p = host.project(px, py, pz);
        if (p && p.ahead > 0 && p.x >= 0 && p.x <= rect.width && p.y >= 0 && p.y <= rect.height) return;
        const vx = vm[0] * px + vm[4] * py + vm[8] * pz + vm[12];
        const vy = vm[1] * px + vm[5] * py + vm[9] * pz + vm[13];
        let dx = vx;
        let dy = -vy;
        const len = Math.hypot(dx, dy);
        if (len < 1e-4) { dx = 0; dy = 1; } else { dx /= len; dy /= len; }
        const cx = rect.width / 2;
        const cy = rect.height / 2;
        const margin = 34;
        const tx = dx > 0 ? (cx - margin) / dx : dx < 0 ? -(cx - margin) / dx : Infinity;
        const ty = dy > 0 ? (cy - margin) / dy : dy < 0 ? -(cy - margin) / dy : Infinity;
        let k = Math.min(Math.abs(tx), Math.abs(ty));
        if (!Number.isFinite(k) || k <= 0) k = 0;
        const ax = cx + dx * k;
        const ay = cy + dy * k;
        ctx.save();
        ctx.fillStyle = 'rgba(255, 183, 77, .95)';
        ctx.strokeStyle = 'rgba(20, 23, 28, .9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const ang = Math.atan2(dy, dx);
        const size = 9;
        ctx.moveTo(ax + Math.cos(ang) * size, ay + Math.sin(ang) * size);
        ctx.lineTo(ax + Math.cos(ang + 2.4) * size, ay + Math.sin(ang + 2.4) * size);
        ctx.lineTo(ax + Math.cos(ang - 2.4) * size, ay + Math.sin(ang - 2.4) * size);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    }

    // live value tooltip while dragging
    function drawTooltip(center: P2, sel: SceneObject, mode: GizmoMode): void {
        const vals = mode === 'rotate' ? sel.rotation : mode === 'scale' ? sel.scale : sel.position;
        const fmt = (v: number): string => (Math.round(v * 100) / 100).toFixed(2);
        const title = t(`objects.mode.${mode}`);
        const text = `${title}   X ${fmt(vals[0])}   Y ${fmt(vals[1])}   Z ${fmt(vals[2])}`;
        ctx.font = '600 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(text).width + 18;
        const x = center.x;
        const y = Math.max(18, center.y - 92);
        ctx.fillStyle = 'rgba(20, 23, 28, .9)';
        roundRect(ctx, x - w / 2, y - 12, w, 24, 6);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, .16)';
        ctx.lineWidth = 1;
        roundRect(ctx, x - w / 2, y - 12, w, 24, 6);
        ctx.stroke();
        ctx.fillStyle = '#e6e9ef';
        ctx.fillText(text, x, y + 0.5);
    }

    function draw(): void {
        const rect = host.parent.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        if (!host.isShown()) {
            cached = null;
            if (hoverAxis !== null) { hoverAxis = null; updateCursor(); }
            return;
        }
        const L = layout();
        cached = L;
        drawCompass(L);
        const sel = host.getSelected();
        if (!sel) { updateCursor(); return; }
        const mode = host.getMode();
        drawWireframe(boxProjection(sel), !!drag);
        const vm = host.getViewMatrix();
        if (L) {
            if (mode === 'rotate') drawRings(L);
            else drawAxes(L.center, L.axes, mode);
            if (drag) drawTooltip(L.center, sel, mode);
            if (L.center.x < 0 || L.center.x > w || L.center.y < 0 || L.center.y > h) drawOffscreen(sel, rect, vm);
        } else {
            drawOffscreen(sel, rect, vm);
        }
        updateCursor();
    }

    function loop(): void {
        if (disposed) return;
        draw();
        raf = requestAnimationFrame(loop);
    }

    function hitTest(clientX: number, clientY: number): number | null {
        if (!host.isShown()) return null;
        const L = cached ?? layout();
        if (!L || !host.getSelected()) return null;
        const mx = clientX - L.rect.left;
        const my = clientY - L.rect.top;
        const mode = host.getMode();
        if (mode === 'rotate') {
            let best: number | null = null;
            let bestD = 9;
            L.rings.forEach((ring, i) => {
                if (!ring.ok || ring.pts.length < 3) return;
                for (let k = 0; k < ring.pts.length; k += 1) {
                    const a = ring.pts[k];
                    const b = ring.pts[(k + 1) % ring.pts.length];
                    const d = segDist(mx, my, a.x, a.y, b.x, b.y);
                    if (d < bestD) { bestD = d; best = i; }
                }
            });
            return best;
        }
        let best: number | null = null;
        let bestD = HIT_PX;
        for (const ax of L.axes) {
            if (!ax.tip) continue;
            const dSeg = segDist(mx, my, L.center.x, L.center.y, ax.tip.x, ax.tip.y);
            const dx = ax.tip.x - L.center.x;
            const dy = ax.tip.y - L.center.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            const lx = ax.tip.x + (dx / len) * LABEL_GAP;
            const ly = ax.tip.y + (dy / len) * LABEL_GAP;
            const dLabel = Math.max(0, Math.hypot(mx - lx, my - ly) - LABEL_R);
            const d = Math.min(dSeg, dLabel);
            if (d < bestD) { bestD = d; best = ax.id; }
        }
        return best;
    }

    function hover(clientX: number, clientY: number): void {
        if (drag) return;
        const hit = hitTest(clientX, clientY);
        if (hit !== hoverAxis) {
            hoverAxis = hit;
            updateCursor();
        }
    }

    function beginDrag(axisId: number, pointerId: number, clientX: number, clientY: number): boolean {
        const sel = host.getSelected();
        const L = cached ?? layout();
        const ax = AXES[axisId];
        if (!sel || !L || !ax || !host.isShown()) return false;
        const mode = host.getMode();
        const world = { x: sel.position[0], y: sel.position[1], z: sel.position[2] };
        drag = {
            axis: axisId,
            mode,
            pointerId,
            startPos: [...sel.position] as Vec3Tuple,
            startRot: [...sel.rotation] as Vec3Tuple,
            startScale: [...sel.scale] as Vec3Tuple,
            startWorld: world,
            axisLen: L.axisLen
        };
        if (mode === 'rotate') {
            drag.cx = L.center.x;
            drag.cy = L.center.y;
            drag.startAngle = Math.atan2(clientY - L.rect.top - L.center.y, clientX - L.rect.left - L.center.x);
        } else {
            const ray = host.rayFromClient(clientX, clientY);
            drag.startT = ray ? axisParam(ray, world, ax.dir) : null;
            drag.startScreen = { x: clientX, y: clientY };
        }
        hoverAxis = axisId;
        updateCursor();
        return true;
    }

    function moveDrag(clientX: number, clientY: number): void {
        const d0 = drag;
        if (!d0) return;
        const sel = host.getSelected();
        if (!sel) return;
        const ax = AXES[d0.axis];
        if (d0.mode === 'rotate') {
            const L = cached;
            if (!L) return;
            const ang = Math.atan2(clientY - L.rect.top - d0.cy!, clientX - L.rect.left - d0.cx!);
            let d = ang - d0.startAngle!;
            d = Math.atan2(Math.sin(d), Math.cos(d));
            const raw = d0.startRot[d0.axis] + (d * 180) / Math.PI;
            const rot = [...d0.startRot] as Vec3Tuple;
            rot[d0.axis] = +raw.toFixed(1);
            host.onDrag({ rotation: rot });
            return;
        }
        const ray = host.rayFromClient(clientX, clientY);
        const t = ray ? axisParam(ray, d0.startWorld, ax.dir) : null;
        let delta: number;
        if (t !== null && d0.startT !== null && d0.startT !== undefined) {
            delta = t - d0.startT;
        } else {
            // degenerate (ray nearly parallel to the axis): use the mouse travel along the screen axis direction
            const L = cached;
            const tip = L?.axes[d0.axis]?.tip;
            if (!L || !tip || !d0.startScreen) return;
            const dx = tip.x - L.center.x;
            const dy = tip.y - L.center.y;
            const len = Math.hypot(dx, dy) || 1;
            const move = ((clientX - d0.startScreen.x) * dx + (clientY - d0.startScreen.y) * dy) / len;
            delta = (move / HANDLE_PX) * d0.axisLen;
        }
        if (d0.mode === 'translate') {
            const p: Vec3Tuple = [
                +(d0.startPos[0] + ax.dir.x * delta).toFixed(4),
                +(d0.startPos[1] + ax.dir.y * delta).toFixed(4),
                +(d0.startPos[2] + ax.dir.z * delta).toFixed(4)
            ];
            host.onDrag({ position: p });
        } else {
            const k = Math.max(0.02, 1 + delta / Math.max(d0.axisLen, 1e-4));
            const uniform = host.getUniform();
            const scale = [0, 1, 2].map((i) => {
                if (!uniform && i !== d0.axis) return d0.startScale[i];
                return Math.max(0.001, +(Math.max(0.001, d0.startScale[i] * k)).toFixed(4));
            }) as Vec3Tuple;
            host.onDrag({ scale });
        }
    }

    function endDrag(): void {
        if (!drag) return;
        drag = null;
        hoverAxis = null;
        host.onCommit();
        updateCursor();
    }

    function destroy(): void {
        disposed = true;
        cancelAnimationFrame(raf);
        canvas.remove();
        if (cursorState !== null) { cursorState = null; host.onCursor(null); }
    }

    raf = requestAnimationFrame(loop);

    return {
        hitTest,
        hover,
        beginDrag,
        moveDrag,
        endDrag,
        destroy,
        clearHover(): void {
            if (hoverAxis !== null) { hoverAxis = null; updateCursor(); }
        },
        get isDragging(): boolean { return !!drag; },
        get draggingPointer(): number | null { return drag?.pointerId ?? null; }
    };
}

function dot(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}
