// Custom 3D reference objects inside the scan (the framing mode's "3D 物体" panel). The scene graph,
// primitives, materials, default sizes, selection highlight and CSV semantics follow KylinGSstage
// (SplatScout src/objects.js + src/bounds.js), so the same CSV imports into both projects at the
// same position and size:
//  - coordinates are the scan's own frame (PlayCanvas app.root with the scan's 180° Z rotation, no
//    scene scale/offset): the object container gets the renderer's scene transform, so objects follow
//    the scan when the pilot rescales it, and a CSV exported by either project keeps its numbers;
//  - default size is the robust bounds span (2%–98% quantile of splat centres) x 0.04, the same
//    formula as KylinGSstage;
//  - type primitives box/sphere/cylinder/cone/capsule/plane/axes use PlayCanvas 2.24.2 render
//    components, identical to KylinGSstage's engine;
//  - under fisheye (FOV > 120°) the objects are projected with the same FisheyeProjection values as
//    the splats and sky (shader chunk SCENE_FISHEYE), so they stay glued to the scan at every FOV.
import {
    AppBase, Entity, StandardMaterial, Vec3, Quat, Color, Mat4,
    ShaderChunks, SHADERLANGUAGE_GLSL, SHADERLANGUAGE_WGSL, BLEND_NONE, BLEND_NORMAL, CULLFACE_NONE, CULLFACE_BACK, CULLFACE_FRONT
} from 'playcanvas';
import type { CameraComponent, GraphicsDevice } from 'playcanvas';
import { fisheyeProjection, projectFisheye } from './fov';
import { OBJECT_PALETTE, OBJECT_TYPE_LABELS, OBJECT_TYPES } from './object-csv';
import type { ObjectType, SceneObject, Vec3Tuple } from './object-csv';

const ROOT_NAME = 'fpv_objects_root';
const SELECT_EMISSIVE = 0.85;
const SELECT_EMISSIVE_INTENSITY = 1.8;

const AXIS_PARTS: ReadonlyArray<{ name: string; color: string; rotation: Vec3Tuple }> = [
    { name: 'X', color: '#ff5252', rotation: [0, 0, -90] },
    { name: 'Y', color: '#69f0ae', rotation: [0, 0, 0] },
    { name: 'Z', color: '#4fc3f7', rotation: [90, 0, 0] }
];

// ---- fisheye shader chunk patch (same SCENE_FISHEYE branch as KylinGSstage's engine, GLSL + WGSL) ----

const GLSL_UNIFORMS = `#ifdef SCENE_FISHEYE
uniform mat4 scout_view;
uniform vec4 scout_planes;
uniform float fisheye_k;
uniform float fisheye_inv_k;
uniform float fisheye_projMat00;
uniform float fisheye_projMat11;
#endif
`;

const GLSL_PROJECTION = `#ifdef SCENE_FISHEYE
			vec3 fe_v = (scout_view * posW).xyz;
			float fe_rxy = length(fe_v.xy);
			float fe_negz = -fe_v.z;
			float fe_theta = atan(fe_rxy, fe_negz);
			float fe_maxTheta = min(fisheye_k * 1.5707963, 3.13);
			if (fe_theta > fe_maxTheta - 0.01 || dot(fe_v, fe_v) < 0.0001) {
				screenPos = vec4(2.0, 2.0, 2.0, 1.0);
			} else {
				float fe_tk = fe_theta * fisheye_inv_k;
				float fe_s = (fe_rxy > 1e-4) ? fisheye_k * sin(fe_tk) / cos(fe_tk) / fe_rxy : (fe_negz > 0.0 ? 1.0 / fe_negz : 0.0);
				vec2 fe_ndc = vec2(fisheye_projMat00 * fe_s * fe_v.x, fisheye_projMat11 * fe_s * fe_v.y);
				#ifdef WEBGPU
					float fe_depth = clamp((fe_negz - scout_planes.x) / (scout_planes.y - scout_planes.x), 0.0, 1.0);
				#else
					float fe_depth = clamp(2.0 * (fe_negz - scout_planes.x) / (scout_planes.y - scout_planes.x) - 1.0, -1.0, 1.0);
				#endif
				screenPos = vec4(fe_ndc, fe_depth, 1.0);
			}
		#else
			screenPos = matrix_viewProjection * posW;
		#endif`;

const WGSL_UNIFORMS = `#ifdef SCENE_FISHEYE
	uniform scout_view: mat4x4f;
	uniform scout_planes: vec4f;
	uniform fisheye_k: f32;
	uniform fisheye_inv_k: f32;
	uniform fisheye_projMat00: f32;
	uniform fisheye_projMat11: f32;
#endif
`;

const WGSL_PROJECTION = `#ifdef SCENE_FISHEYE
			let fe_v: vec3f = (uniform.scout_view * posW).xyz;
			let fe_rxy: f32 = length(fe_v.xy);
			let fe_negz: f32 = -fe_v.z;
			let fe_theta: f32 = atan2(fe_rxy, fe_negz);
			let fe_maxTheta: f32 = min(uniform.fisheye_k * 1.5707963, 3.13);
			if (fe_theta > fe_maxTheta - 0.01 || dot(fe_v, fe_v) < 0.0001) {
				screenPos = vec4f(2.0, 2.0, 2.0, 1.0);
			} else {
				let fe_tk: f32 = fe_theta * uniform.fisheye_inv_k;
				let fe_s: f32 = select(
					select(0.0, 1.0 / fe_negz, fe_negz > 0.0),
					uniform.fisheye_k * sin(fe_tk) / cos(fe_tk) / fe_rxy,
					fe_rxy > 1e-4
				);
				let fe_ndc: vec2f = vec2f(uniform.fisheye_projMat00 * fe_s * fe_v.x, uniform.fisheye_projMat11 * fe_s * fe_v.y);
				let fe_depth: f32 = clamp((fe_negz - uniform.scout_planes.x) / (uniform.scout_planes.y - uniform.scout_planes.x), 0.0, 1.0);
				screenPos = vec4f(fe_ndc, fe_depth, 1.0);
			}
		#else
			screenPos = uniform.matrix_viewProjection * posW;
		#endif`;

function patchChunk(device: GraphicsDevice, language: string, uniforms: string, projection: string, anchor: string, line: string): void {
    const chunks = ShaderChunks.get(device, language) as unknown as { get(name: string): string | undefined; set(name: string, code: string): void };
    const src = chunks.get('transformVS');
    if (!src || src.includes('SCENE_FISHEYE')) return;
    if (!src.includes(anchor) || !src.includes(line)) {
        console.warn('fisheye object shader chunk not patched: unexpected transformVS chunk');
        return;
    }
    const withUniforms = src.replace(anchor, uniforms + anchor);
    chunks.set('transformVS', withUniforms.replace(line, projection));
}

/** Patch the engine's standard-material transform chunk once per device, with the SCENE_FISHEYE branch. */
export function installFisheyeObjectChunks(device: GraphicsDevice): void {
    patchChunk(device, SHADERLANGUAGE_GLSL, GLSL_UNIFORMS, GLSL_PROJECTION, 'vec4 evalWorldPosition(', 'screenPos = matrix_viewProjection * posW;');
    patchChunk(device, SHADERLANGUAGE_WGSL, WGSL_UNIFORMS, WGSL_PROJECTION, 'fn evalWorldPosition(', 'screenPos = uniform.matrix_viewProjection * posW;');
}

// ---- scene bounds (the same robust measure as KylinGSstage bounds.js) ----

const QUANTILE_LO = 0.02;
const QUANTILE_HI = 0.98;
const MAX_SAMPLES = 120000;
const DENSITY_GRID = 16;
const DENSITY_TOP_CELLS = 10;
const CORE_RADIUS_QUANTILE = 0.85;

function quantileRange(values: number[], loFrac: number, hiFrac: number): [number, number] {
    values.sort((a, b) => a - b);
    const pick = (f: number): number => values[Math.min(values.length - 1, Math.floor(f * values.length))];
    return [pick(loFrac), pick(hiFrac)];
}

function densityCenterOf(axes: number[][], lo: number[], hi: number[]): Vec3 | null {
    const n = axes[0].length;
    const B = DENSITY_GRID;
    const span = [Math.max(hi[0] - lo[0], 1e-6), Math.max(hi[1] - lo[1], 1e-6), Math.max(hi[2] - lo[2], 1e-6)];
    const hist = new Int32Array(B * B * B);
    const cellOf = new Int32Array(n);
    for (let k = 0; k < n; k++) {
        const ix = Math.max(0, Math.min(B - 1, Math.floor(((axes[0][k] - lo[0]) / span[0]) * B)));
        const iy = Math.max(0, Math.min(B - 1, Math.floor(((axes[1][k] - lo[1]) / span[1]) * B)));
        const iz = Math.max(0, Math.min(B - 1, Math.floor(((axes[2][k] - lo[2]) / span[2]) * B)));
        const flat = (ix * B + iy) * B + iz;
        hist[flat]++;
        cellOf[k] = flat;
    }
    const order = Array.from({ length: hist.length }, (_, i) => i).sort((a, b) => hist[b] - hist[a]);
    const top = new Set(order.slice(0, Math.min(DENSITY_TOP_CELLS, order.length)));
    let sx = 0, sy = 0, sz = 0, count = 0;
    for (let k = 0; k < n; k++) {
        if (top.has(cellOf[k])) { sx += axes[0][k]; sy += axes[1][k]; sz += axes[2][k]; count++; }
    }
    return count > 0 ? new Vec3(sx / count, sy / count, sz / count) : null;
}

function coreRadiusOf(axes: number[][], center: Vec3): number | null {
    const n = axes[0].length;
    if (n === 0) return null;
    const radial = new Array<number>(n);
    for (let k = 0; k < n; k++) radial[k] = Math.hypot(axes[0][k] - center.x, axes[1][k] - center.y, axes[2][k] - center.z);
    radial.sort((a, b) => a - b);
    return radial[Math.min(n - 1, Math.floor(CORE_RADIUS_QUANTILE * n))];
}

export interface SceneBounds {
    /** robust centre, raw scan frame */
    center: Vec3Tuple;
    densityCenter: Vec3Tuple;
    coreRadius: number;
    halfExtents: Vec3Tuple;
    span: number;
}

function hexToColor(hex: string | undefined): Color {
    try {
        return new Color().fromString(hex || OBJECT_PALETTE[0]);
    } catch {
        return new Color().fromString(OBJECT_PALETTE[0]);
    }
}

function emissiveFor(c: Color, selected: boolean): Color {
    return selected ? new Color(c.r * SELECT_EMISSIVE, c.g * SELECT_EMISSIVE, c.b * SELECT_EMISSIVE) : new Color(0, 0, 0);
}

const tuple = (a: readonly number[]): Vec3Tuple => [a[0], a[1], a[2]];

// The default PlayCanvas primitives are convex. Blend one surface, even when the
// camera crosses the shell. The three ruler arms are individual cylinders.
function insidePrimitive(type: ObjectType, { x, y, z }: Vec3): boolean {
    const r2 = x * x + z * z;
    const h = Math.abs(y);
    switch (type) {
        case 'sphere': return r2 + y * y <= 0.25;
        case 'capsule': return r2 + Math.max(0, h - 0.5) ** 2 <= 0.25;
        case 'cylinder':
        case 'axes': return h <= 0.5 && r2 <= 0.25;
        case 'cone': return h <= 0.5 && r2 <= ((0.5 - y) / 2) ** 2;
        default: return Math.max(Math.abs(x), h, Math.abs(z)) <= 0.5;
    }
}

function setOpacity(mat: StandardMaterial, opacity: number): void {
    mat.opacity = opacity;
    // StandardMaterial omits opacity from its opaque shader. PlayCanvas 2.24
    // changes blend state without expiring that shader when crossing 100%.
    if (mat.transparent !== (opacity < 1)) {
        mat.blendType = opacity < 1 ? BLEND_NORMAL : BLEND_NONE;
        mat.clearVariants();
    }
    mat.depthWrite = opacity >= 1;
    mat.cull = CULLFACE_NONE;
}

interface Part { entity: Entity; material: StandardMaterial; hex: string }
interface Rec extends SceneObject { entity: Entity | null; parts: Part[] }

export class SceneObjects {
    private container: Entity;
    private records: Rec[] = [];
    private selectedId: string | null = null;
    private seq = 0;
    private visible = true;
    private splat: Entity | null = null;
    private bounds: SceneBounds | null = null;
    private sceneS = 1;
    private sceneT: Vec3Tuple = [0, 0, 0];
    private fisheye = 0;
    private fisheyeOn = false;
    /** notified after a change; persist=false during a drag or live typing, true on commit */
    onChange: (persist?: boolean) => void = () => {};

    constructor(private app: AppBase, private camera: Entity) {
        this.container = new Entity(ROOT_NAME, app);
        app.root.addChild(this.container);
    }

    /** The scan entity: used for bounds and surface placement (null after unload). */
    setSplat(entity: Entity | null): void {
        this.splat = entity;
        this.bounds = null;
    }

    /** Follow the pilot's scene scale/offset (renderer.setSceneTransform); object records stay in the scan frame. */
    setSceneTransform(s: number, t: readonly number[]): void {
        this.sceneS = s;
        this.sceneT = [t[0], t[1], t[2]];
        this.container.setLocalPosition(t[0], t[1], t[2]);
        this.container.setLocalScale(s, s, s);
    }

    private rawToWorld(x: number, y: number, z: number): Vec3 {
        const s = this.sceneS, t = this.sceneT;
        return new Vec3(x * s + t[0], y * s + t[1], z * s + t[2]);
    }

    private worldToRaw(p: Vec3): Vec3 {
        const s = this.sceneS, t = this.sceneT;
        return new Vec3((p.x - t[0]) / s, (p.y - t[1]) / s, (p.z - t[2]) / s);
    }

    private readonly nearPoint = new Vec3();
    private readonly localEye = new Vec3();
    private readonly inversePart = new Mat4();

    private updateTransparentFaces(comp: CameraComponent): void {
        if (!this.visible || !this.records.length) return;
        this.nearPoint.copy(this.camera.forward).mulScalar(comp.nearClip).add(this.camera.getPosition());
        for (const rec of this.records) {
            if (rec.opacity >= 1 || rec.type === 'plane') continue;
            for (const { entity, material } of rec.parts) {
                this.inversePart.copy(entity.getWorldTransform()).invert().transformPoint(this.nearPoint, this.localEye);
                material.cull = insidePrimitive(rec.type, this.localEye) ? CULLFACE_FRONT : CULLFACE_BACK;
            }
        }
    }

    // ---- fisheye uniforms ----

    /** Per-frame (prerender): mirror the engine's FisheyeProjection values onto the object materials. */
    syncFisheye(strength: number, comp: CameraComponent): void {
        this.updateTransparentFaces(comp);
        const v = Math.min(1, Math.max(0, strength || 0));
        this.fisheye = v;
        const on = v > 0;
        if (on !== this.fisheyeOn) {
            this.fisheyeOn = on;
            for (const rec of this.records) {
                for (const part of rec.parts) {
                    for (const mesh of part.entity.render!.meshInstances) mesh.cull = !on;
                    part.material.setDefine('SCENE_FISHEYE', on);
                    part.material.update();
                }
            }
        }
        if (!on) return;
        const proj = comp.projectionMatrix;
        const fp = fisheyeProjection(comp.fov, v, proj.data[0], proj.data[5]);
        const view = comp.viewMatrix.data;
        const planes = new Float32Array([comp.nearClip, comp.farClip, 0, 0]);
        for (const rec of this.records) {
            for (const part of rec.parts) {
                const m = part.material;
                m.setParameter('fisheye_k', fp.k);
                m.setParameter('fisheye_inv_k', fp.invK);
                m.setParameter('fisheye_projMat00', fp.projMat00);
                m.setParameter('fisheye_projMat11', fp.projMat11);
                m.setParameter('scout_view', view);
                m.setParameter('scout_planes', planes);
            }
        }
    }

    // ---- materials / entities ----

    private makeMaterial(hex: string, opacity: number, selected: boolean): StandardMaterial {
        const mat = new StandardMaterial();
        const c = hexToColor(hex);
        mat.diffuse = c;
        mat.emissive = emissiveFor(c, selected);
        mat.emissiveIntensity = selected ? SELECT_EMISSIVE_INTENSITY : 1;
        setOpacity(mat, opacity);
        mat.metalness = 0;
        mat.gloss = 0.25;
        if (this.fisheye > 0) mat.setDefine('SCENE_FISHEYE', true);
        mat.update();
        return mat;
    }

    private partOffset(rotation: Vec3Tuple): Vec3 {
        const rx = (rotation[0] * Math.PI) / 180;
        const rz = (rotation[2] * Math.PI) / 180;
        let y = 0.5;
        const z = 0;
        const x = 0;
        const y1 = y * Math.cos(rx) - z * Math.sin(rx);
        const z1 = y * Math.sin(rx) + z * Math.cos(rx);
        y = y1;
        const x2 = x * Math.cos(rz) - y * Math.sin(rz);
        const y2 = x * Math.sin(rz) + y * Math.cos(rz);
        return new Vec3(x2, y2, z1);
    }

    private buildEntity(rec: Rec): void {
        const entity = new Entity(rec.name, this.app);
        const parts: Part[] = [];
        const addPart = (name: string, primitive: string, hex: string, rotation: Vec3Tuple, scaleVec?: Vec3, offsetVec?: Vec3): void => {
            const mat = this.makeMaterial(hex, rec.opacity, rec.id === this.selectedId);
            const child = new Entity(name, this.app);
            child.addComponent('render', {
                type: primitive,
                material: mat,
                castShadows: false,
                receiveShadows: false
            } as unknown as Record<string, unknown>);
            for (const mesh of child.render!.meshInstances) {
                // World transparent draws back-to-front. Draw after the aggregate
                // splat mesh (bucket 127), retaining distance order among objects.
                mesh.drawBucket = 126;
                // A perspective frustum cannot bound the fisheye field of view.
                mesh.cull = !this.fisheyeOn;
            }
            child.setLocalEulerAngles(rotation[0], rotation[1], rotation[2]);
            if (scaleVec) child.setLocalScale(scaleVec);
            if (offsetVec) child.setLocalPosition(offsetVec);
            entity.addChild(child);
            parts.push({ entity: child, material: mat, hex });
        };
        const type: ObjectType = (OBJECT_TYPES as readonly string[]).includes(rec.type) ? rec.type : 'box';
        const labels = OBJECT_TYPE_LABELS;
        if (type !== 'axes') {
            addPart(rec.name, type, rec.color, [0, 0, 0]);
        } else {
            for (const part of AXIS_PARTS) {
                addPart(part.name, 'cylinder', part.color, part.rotation, new Vec3(0.12, 1, 0.12), this.partOffset(part.rotation));
            }
        }
        void labels;
        entity.name = rec.name;
        entity.setLocalPosition(rec.position[0], rec.position[1], rec.position[2]);
        entity.setLocalEulerAngles(rec.rotation[0], rec.rotation[1], rec.rotation[2]);
        entity.setLocalScale(rec.scale[0], rec.scale[1], rec.scale[2]);
        entity.enabled = this.visible;
        this.container.addChild(entity);
        rec.entity = entity;
        rec.parts = parts;
    }

    private destroyRec(rec: Rec): void {
        if (rec.entity) {
            rec.entity.destroy();
            rec.entity = null;
            rec.parts = [];
        }
    }

    private applyTransform(rec: Rec): void {
        if (!rec.entity) return;
        rec.entity.name = rec.name;
        rec.entity.setLocalPosition(rec.position[0], rec.position[1], rec.position[2]);
        rec.entity.setLocalEulerAngles(rec.rotation[0], rec.rotation[1], rec.rotation[2]);
        rec.entity.setLocalScale(rec.scale[0], rec.scale[1], rec.scale[2]);
    }

    private applyMaterial(rec: Rec): void {
        if (!rec.parts) return;
        const selected = rec.id === this.selectedId;
        for (const part of rec.parts) {
            const hex = rec.type === 'axes' ? part.hex : rec.color;
            const mat = part.material;
            const c = hexToColor(hex);
            mat.diffuse = c;
            mat.emissive = emissiveFor(c, selected);
            mat.emissiveIntensity = selected ? SELECT_EMISSIVE_INTENSITY : 1;
            setOpacity(mat, rec.opacity);
            mat.setDefine('SCENE_FISHEYE', this.fisheye > 0);
            mat.update();
        }
    }

    // ---- records ----

    private nextId(): string {
        this.seq += 1;
        return `obj_${Date.now().toString(36)}_${this.seq}`;
    }

    private defaultSize(): number {
        return this.measure().span * 0.04;
    }

    /** Robust bounds of the loaded scan in its own frame (same quantiles as KylinGSstage bounds.js). */
    measure(refresh = false): SceneBounds {
        if (this.bounds && !refresh) return this.bounds;
        let computed: SceneBounds | null = null;
        const splat = this.splat;
        const res = splat?.gsplat ? (splat.gsplat as unknown as { resource?: { centers?: Float32Array | null; aabb?: { halfExtents?: Vec3 } } }).resource : null;
        const centers = res?.centers ?? null;
        if (splat && centers && centers.length >= 9) {
            const count = Math.floor(centers.length / 3);
            const step = Math.max(1, Math.floor(count / MAX_SAMPLES));
            const world = splat.getWorldTransform();
            const p = new Vec3();
            const axes: number[][] = [[], [], []];
            for (let i = 0; i < count; i += step) {
                p.set(centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]);
                world.transformPoint(p, p);
                const raw = this.worldToRaw(p);
                axes[0].push(raw.x);
                axes[1].push(raw.y);
                axes[2].push(raw.z);
            }
            const lo = [0, 0, 0], hi = [0, 0, 0];
            for (let a = 0; a < 3; a++) {
                const [l, h] = quantileRange(axes[a], QUANTILE_LO, QUANTILE_HI);
                lo[a] = l;
                hi[a] = h;
            }
            const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
            const dense = densityCenterOf(axes, lo, hi);
            const center = dense ?? new Vec3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
            const core = coreRadiusOf(axes, center) ?? Math.hypot(size[0], size[1], size[2]) / 2;
            computed = {
                center: tuple([center.x, center.y, center.z]),
                densityCenter: tuple([center.x, center.y, center.z]),
                coreRadius: core,
                halfExtents: tuple([size[0] / 2, size[1] / 2, size[2] / 2]),
                span: Math.max(size[0], size[1], size[2], 0.001)
            };
        } else if (splat && res?.aabb?.halfExtents) {
            const h = res.aabb.halfExtents;
            const world = splat.getWorldTransform();
            const p = new Vec3();
            const axes: number[][] = [[], [], []];
            for (let i = 0; i < 8; i++) {
                p.set(i & 1 ? h.x : -h.x, i & 2 ? h.y : -h.y, i & 4 ? h.z : -h.z);
                world.transformPoint(p, p);
                const raw = this.worldToRaw(p);
                axes[0].push(raw.x); axes[1].push(raw.y); axes[2].push(raw.z);
            }
            const size = [Math.max(...axes[0]) - Math.min(...axes[0]), Math.max(...axes[1]) - Math.min(...axes[1]), Math.max(...axes[2]) - Math.min(...axes[2])];
            computed = {
                center: tuple([(Math.max(...axes[0]) + Math.min(...axes[0])) / 2, (Math.max(...axes[1]) + Math.min(...axes[1])) / 2, (Math.max(...axes[2]) + Math.min(...axes[2])) / 2]),
                densityCenter: tuple([(Math.max(...axes[0]) + Math.min(...axes[0])) / 2, (Math.max(...axes[1]) + Math.min(...axes[1])) / 2, (Math.max(...axes[2]) + Math.min(...axes[2])) / 2]),
                coreRadius: Math.hypot(size[0], size[1], size[2]) / 2,
                halfExtents: tuple([size[0] / 2, size[1] / 2, size[2] / 2]),
                span: Math.max(size[0], size[1], size[2], 0.001)
            };
        }
        this.bounds = computed ?? { center: [0, 0, 0], densityCenter: [0, 0, 0], coreRadius: 1, halfExtents: [1, 1, 1], span: 2 };
        return this.bounds;
    }

    list(): Rec[] {
        return this.records;
    }

    get(id: string | null): Rec | null {
        return id ? this.records.find((r) => r.id === id) ?? null : null;
    }

    get selected(): Rec | null {
        return this.get(this.selectedId);
    }

    get selectedIdValue(): string | null {
        return this.selectedId;
    }

    get isVisible(): boolean {
        return this.visible;
    }

    get colorPalette(): readonly string[] {
        return OBJECT_PALETTE;
    }

    setVisible(on: boolean): void {
        this.visible = !!on;
        this.container.enabled = this.visible;
        for (const rec of this.records) if (rec.entity) rec.entity.enabled = this.visible;
    }

    select(id: string | null): void {
        const next = this.get(id) ? id : null;
        if (next === this.selectedId) return;
        const old = this.get(this.selectedId);
        this.selectedId = next;
        if (old) this.applyMaterial(old);
        const now = this.get(next);
        if (now) this.applyMaterial(now);
        this.onChange(true);
    }

    add(spec: Partial<SceneObject> & { type?: ObjectType } = {}): Rec {
        const size = this.defaultSize();
        const type: ObjectType = spec.type && (OBJECT_TYPES as readonly string[]).includes(spec.type) ? spec.type : 'box';
        const count = this.records.filter((r) => r.type === type).length + 1;
        const label = OBJECT_TYPE_LABELS[type];
        const rec: Rec = {
            id: spec.id || this.nextId(),
            type,
            name: spec.name || `${label} ${count}`,
            position: spec.position ? tuple(spec.position) : [0, 0, 0],
            rotation: spec.rotation ? tuple(spec.rotation) : [0, 0, 0],
            scale: spec.scale ? tuple(spec.scale) : [size, size, size],
            color: spec.color || OBJECT_PALETTE[this.seq % OBJECT_PALETTE.length],
            opacity: Number.isFinite(spec.opacity) ? Math.min(1, Math.max(0, spec.opacity as number)) : 1,
            entity: null,
            parts: []
        };
        this.buildEntity(rec);
        if (rec.entity) rec.entity.enabled = this.visible;
        this.records.push(rec);
        const oldSelected = this.get(this.selectedId);
        this.selectedId = rec.id;
        if (oldSelected) this.applyMaterial(oldSelected);
        this.applyMaterial(rec);
        this.onChange(true);
        return rec;
    }

    update(id: string, patch: Partial<SceneObject>, options: { persist?: boolean } = {}): void {
        const rec = this.get(id);
        if (!rec) return;
        const typeChanged = patch.type !== undefined && patch.type !== rec.type;
        if (patch.name !== undefined) rec.name = patch.name;
        if (patch.type !== undefined && (OBJECT_TYPES as readonly string[]).includes(patch.type)) rec.type = patch.type;
        if (patch.position !== undefined) rec.position = tuple(patch.position);
        if (patch.rotation !== undefined) rec.rotation = tuple(patch.rotation);
        if (patch.scale !== undefined) rec.scale = tuple(patch.scale);
        if (patch.color !== undefined) rec.color = patch.color;
        if (patch.opacity !== undefined) rec.opacity = Math.min(1, Math.max(0, patch.opacity));
        if (typeChanged) {
            this.destroyRec(rec);
            this.buildEntity(rec);
        } else {
            this.applyTransform(rec);
            if (patch.color !== undefined || patch.opacity !== undefined) this.applyMaterial(rec);
        }
        this.onChange(options.persist !== false);
    }

    duplicate(id: string | null): Rec | null {
        const src = this.get(id);
        if (!src) return null;
        const offset = Math.max(src.scale[0], src.scale[1], src.scale[2]) * 0.6 || this.defaultSize();
        return this.add({
            type: src.type,
            name: `${src.name} 副本`,
            position: [src.position[0] + offset, src.position[1], src.position[2]],
            rotation: [...src.rotation],
            scale: [...src.scale],
            color: src.color,
            opacity: src.opacity
        });
    }

    commit(): void {
        this.onChange(true);
    }

    remove(id: string | null): void {
        const i = this.records.findIndex((r) => r.id === id);
        if (i < 0) return;
        this.destroyRec(this.records[i]);
        this.records.splice(i, 1);
        if (this.selectedId === id) this.selectedId = null;
        this.onChange(true);
    }

    clear(): void {
        for (const rec of this.records) this.destroyRec(rec);
        this.records = [];
        this.selectedId = null;
        this.onChange(true);
    }

    serialize(): SceneObject[] {
        return this.records.map(({ id, type, name, position, rotation, scale, color, opacity }) => ({
            id, type, name, position: [...position] as Vec3Tuple, rotation: [...rotation] as Vec3Tuple, scale: [...scale] as Vec3Tuple, color, opacity
        }));
    }

    /** Replace all objects (CSV / saved list); values are used exactly as given. */
    load(list: readonly SceneObject[]): void {
        for (const rec of this.records) this.destroyRec(rec);
        this.records = [];
        this.selectedId = null;
        for (const spec of list) {
            if (!spec || !(OBJECT_TYPES as readonly string[]).includes(spec.type)) continue;
            const rec: Rec = {
                id: spec.id || this.nextId(),
                type: spec.type,
                name: spec.name || '',
                position: tuple(spec.position ?? [0, 0, 0]),
                rotation: tuple(spec.rotation ?? [0, 0, 0]),
                scale: tuple(spec.scale ?? [1, 1, 1]),
                color: spec.color || OBJECT_PALETTE[0],
                opacity: Number.isFinite(spec.opacity) ? Math.min(1, Math.max(0, spec.opacity)) : 1,
                entity: null,
                parts: []
            };
            this.buildEntity(rec);
            if (rec.entity) rec.entity.enabled = this.visible;
            this.records.push(rec);
        }
        this.onChange(true);
    }

    /** World-space transform of an object record (used by the test hook / parity checks). */
    worldOf(id: string | null): { position: Vec3Tuple; rotation: Vec3Tuple; scale: Vec3Tuple } | null {
        const rec = this.get(id);
        if (!rec?.entity) return null;
        const wp = rec.entity.getPosition();
        const wr = rec.entity.getRotation();
        void wr;
        return { position: [wp.x, wp.y, wp.z], rotation: [...rec.rotation], scale: [rec.scale[0] * this.sceneS, rec.scale[1] * this.sceneS, rec.scale[2] * this.sceneS] };
    }

    /** Scan-frame point -> CSS pixels from the canvas' top-left; `ahead` is forward depth in perspective and radial distance under fisheye. */
    projectRaw(x: number, y: number, z: number): { x: number; y: number; ahead: number } | null {
        const comp = this.camera.camera;
        if (!comp) return null;
        const w = this.rawToWorld(x, y, z);
        if (this.fisheye > 0) {
            const view = comp.viewMatrix.transformPoint(w, new Vec3());
            const proj = comp.projectionMatrix.data;
            const lens = fisheyeProjection(comp.fov, this.fisheye, proj[0], proj[5]);
            const ndc = projectFisheye(view.x, view.y, view.z, lens);
            if (!ndc) return null;
            const canvas = this.app.graphicsDevice.canvas as HTMLCanvasElement;
            return {
                x: (1 + ndc.x) * (canvas.clientWidth || canvas.width) / 2,
                y: (1 - ndc.y) * (canvas.clientHeight || canvas.height) / 2,
                ahead: view.length()
            };
        }
        const out = comp.worldToScreen(w, new Vec3());
        const cp = this.camera.getPosition();
        const f = this.camera.forward;
        const ahead = (w.x - cp.x) * f.x + (w.y - cp.y) * f.y + (w.z - cp.z) * f.z;
        return { x: out.x, y: out.y, ahead };
    }

    /** Camera position in the scan frame (handle lengths of the framing gizmo). */
    cameraPositionRaw(): Vec3Tuple | null {
        if (!this.camera.camera) return null;
        const r = this.worldToRaw(this.camera.getPosition());
        return [r.x, r.y, r.z];
    }

    // ---- screen rays and scene surgery ----

    /** Screen fraction (0..1 of the canvas) -> camera ray in the scan frame (inverse rectilinear / fisheye). */
    rayRaw(nx: number, ny: number): { origin: Vec3; dir: Vec3 } | null {
        const comp = this.camera.camera;
        if (!comp) return null;
        const canvas = this.app.graphicsDevice.canvas as HTMLCanvasElement;
        const cw = canvas.clientWidth || canvas.width || 1;
        const ch = canvas.clientHeight || canvas.height || 1;
        const originWorld = this.camera.getPosition().clone();
        let dirWorld: Vec3;
        if (this.fisheye > 0) {
            const proj = comp.projectionMatrix;
            const fp = fisheyeProjection(comp.fov, this.fisheye, proj.data[0], proj.data[5]);
            const ndcX = nx * 2 - 1;
            const ndcY = 1 - ny * 2;
            const u = ndcX / fp.projMat00;
            const v = ndcY / fp.projMat11;
            const rho = Math.hypot(u, v);
            let local: Vec3;
            if (rho < 1e-6) local = new Vec3(0, 0, -1);
            else {
                const theta = fp.k * Math.atan(rho / fp.k);
                const sn = Math.sin(theta), cs = Math.cos(theta);
                local = new Vec3((sn * u) / rho, (sn * v) / rho, -cs);
            }
            dirWorld = this.camera.getRotation().transformVector(local, new Vec3()).normalize();
        } else {
            const px = nx * cw;
            const py = ny * ch;
            const far = comp.screenToWorld(px, py, 1, new Vec3(), cw, ch);
            dirWorld = far.sub(originWorld).normalize();
        }
        const origin = this.worldToRaw(originWorld);
        // the container only translates and uniformly scales: a direction is unchanged in the scan frame
        return { origin, dir: dirWorld };
    }

    private sampleCentersRaw(): { pts: Float32Array; count: number; step: number } | null {
        const splat = this.splat;
        const res = splat?.gsplat ? (splat.gsplat as unknown as { resource?: { centers?: Float32Array | null } }).resource : null;
        const centers = res?.centers ?? null;
        if (!splat || !centers || centers.length < 9) return null;
        const count = Math.floor(centers.length / 3);
        const step = Math.max(1, Math.floor(count / MAX_SAMPLES));
        const n = Math.ceil(count / step);
        const pts = new Float32Array(n * 3);
        const world = splat.getWorldTransform();
        const p = new Vec3();
        let w = 0;
        for (let i = 0; i < count; i += step) {
            p.set(centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]);
            world.transformPoint(p, p);
            const raw = this.worldToRaw(p);
            pts[w++] = raw.x;
            pts[w++] = raw.y;
            pts[w++] = raw.z;
        }
        return { pts, count: w / 3, step };
    }

    /** Ray vs splat centres in the scan frame; returns the front-most hit within a small cone, or null. */
    private pickSurfaceRaw(origin: Vec3, dir: Vec3, minT?: number): { hit: Vec3; tol: number } | null {
        const sample = this.sampleCentersRaw();
        if (!sample) return null;
        const span = this.measure().span;
        const baseTol = Math.max(span * 0.004, 1e-4);
        // ignore splats right at the camera (inside a dense cloud) so a click lands on a visible surface
        const minTv = minT ?? Math.max(span * 0.1, 0.1);
        const pts = sample.pts;
        for (const mul of [1, 4, 16]) {
            const tol = baseTol * mul;
            const tol2 = tol * tol;
            let bestT = Infinity;
            for (let i = 0; i < pts.length; i += 3) {
                const vx = pts[i] - origin.x;
                const vy = pts[i + 1] - origin.y;
                const vz = pts[i + 2] - origin.z;
                const t = vx * dir.x + vy * dir.y + vz * dir.z;
                if (t <= minTv || t >= bestT) continue;
                const perp2 = vx * vx + vy * vy + vz * vz - t * t;
                if (perp2 <= tol2) bestT = t;
            }
            if (bestT < Infinity) {
                // project the chosen centre onto the ray so the hit is exactly under the cursor
                return { hit: new Vec3(origin.x + dir.x * bestT, origin.y + dir.y * bestT, origin.z + dir.z * bestT), tol };
            }
        }
        return null;
    }

    /** Surface point under a canvas fraction (scan frame), with a view-facing normal for resting offset. */
    async placeAtSurface(nx: number, ny: number): Promise<{ position: Vec3; normal: Vec3 } | null> {
        const ray = this.rayRaw(nx, ny);
        if (!ray) return null;
        const hit = this.pickSurfaceRaw(ray.origin, ray.dir);
        if (!hit) return null;
        const normal = new Vec3(ray.origin.x - hit.hit.x, ray.origin.y - hit.hit.y, ray.origin.z - hit.hit.z);
        if (normal.length() < 1e-6) normal.set(0, 1, 0);
        else normal.normalize();
        return { position: hit.hit, normal };
    }

    /** View-centre placement: the surface hit at the centre (ignoring splats right at the lens), else a point ahead of the camera. */
    async centerPlacement(): Promise<{ position: Vec3; normal: Vec3 }> {
        const ray = this.rayRaw(0.5, 0.5);
        if (!ray) return { position: new Vec3(0, 0, 0), normal: new Vec3(0, 1, 0) };
        const span = this.measure().span;
        const hit = this.pickSurfaceRaw(ray.origin, ray.dir, Math.max(span * 0.15, 0.05));
        if (hit) {
            const normal = new Vec3(ray.origin.x - hit.hit.x, ray.origin.y - hit.hit.y, ray.origin.z - hit.hit.z);
            if (normal.length() < 1e-6) normal.set(0, 1, 0); else normal.normalize();
            return { position: hit.hit, normal };
        }
        const dist = Math.max(span * 0.35, 1);
        const pos = new Vec3(ray.origin.x + ray.dir.x * dist, ray.origin.y + ray.dir.y * dist, ray.origin.z + ray.dir.z * dist);
        return { position: pos, normal: new Vec3(0, 1, 0) };
    }

    /** Ray vs each object's unit primitive box in its local frame: nearest object id under the cursor, or null. */
    pickAt(nx: number, ny: number): string | null {
        if (!this.visible) return null;
        const ray = this.rayRaw(nx, ny);
        if (!ray) return null;
        let best: string | null = null;
        let bestT = Infinity;
        const inv = new Mat4();
        const q = new Quat();
        const lo = new Vec3();
        const ld = new Vec3();
        for (const rec of this.records) {
            // ray and record transforms are both in the scan frame (the container adds the scene transform to both)
            const local = new Mat4().setTRS(
                new Vec3(rec.position[0], rec.position[1], rec.position[2]),
                q.setFromEulerAngles(rec.rotation[0], rec.rotation[1], rec.rotation[2]),
                new Vec3(rec.scale[0], rec.scale[1], rec.scale[2])
            );
            inv.copy(local).invert();
            inv.transformPoint(ray.origin, lo);
            inv.transformVector(ray.dir, ld);
            const t = rayBox(lo, ld, 0.55);
            if (t !== null && t < bestT) { bestT = t; best = rec.id; }
        }
        return best;
    }

    /** Screen-plane drag: point on the plane through `planePoint` (raw) facing the camera along the pixel ray. */
    intersectPlane(nx: number, ny: number, planePoint: readonly number[], normal: readonly number[]): Vec3 | null {
        const ray = this.rayRaw(nx, ny);
        if (!ray) return null;
        const n = new Vec3(normal[0], normal[1], normal[2]);
        const denom = ray.dir.x * n.x + ray.dir.y * n.y + ray.dir.z * n.z;
        if (Math.abs(denom) < 1e-8) return null;
        const t = ((planePoint[0] - ray.origin.x) * n.x + (planePoint[1] - ray.origin.y) * n.y + (planePoint[2] - ray.origin.z) * n.z) / denom;
        if (t <= 0) return null;
        return new Vec3(ray.origin.x + ray.dir.x * t, ray.origin.y + ray.dir.y * t, ray.origin.z + ray.dir.z * t);
    }

    /** Camera forward in the scan frame. */
    cameraForwardRaw(): Vec3Tuple {
        const f = this.camera.forward;
        return [f.x, f.y, f.z];
    }

    destroy(): void {
        for (const rec of this.records) this.destroyRec(rec);
        this.records = [];
        this.container.destroy();
    }
}

/** Slab test against the centred cube [-h, h]^3; returns entry t (>= 0) or null. */
function rayBox(origin: Vec3, dir: Vec3, h: number): number | null {
    let tmin = -Infinity;
    let tmax = Infinity;
    const o = [origin.x, origin.y, origin.z];
    const d = [dir.x, dir.y, dir.z];
    for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-9) {
            if (o[a] < -h || o[a] > h) return null;
        } else {
            let t1 = (-h - o[a]) / d[a];
            let t2 = (h - o[a]) / d[a];
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            tmin = Math.max(tmin, t1);
            tmax = Math.min(tmax, t2);
            if (tmin > tmax) return null;
        }
    }
    if (tmax < 0) return null;
    return Math.max(tmin, 0);
}
