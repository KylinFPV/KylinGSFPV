// Lane n-path S2 (train 4, t7 plan Part A wish 4, Part B item 6; brief Decision 4): the light path drawn. One mesh and one
// draw call a lap (light-path-geom.ts ribbonMesh: a flat strip and a thin fin along the route, lowered under the flight line),
// drawn the way the gates are (course/view.ts): an unlit StandardMaterial, emissive only, opaque, so it shows in WebGPU and in
// the WebGL fallback with the engine's own shaders. The lamps are an emissive texture of one lamp period (lampProfile) repeated
// along the lamp coordinate u; they run by the texture's offset (lampOffset of the stage's own clock), so no geometry is
// rebuilt per frame. Each leg's light (next two full, farther a third, flown a fifth) and the calm / warm colour are the vertex
// colours, rewritten only when the next gate or the mode changes; an unlit leg has alpha 0 and the alpha test drops it.
// Public PlayCanvas API only: Entity, the render component, Mesh, MeshInstance, StandardMaterial, Texture, Vec2.
import {
    ADDRESS_CLAMP_TO_EDGE, ADDRESS_REPEAT, BLEND_NONE, Color, CULLFACE_NONE, Entity, FILTER_LINEAR, FILTER_LINEAR_MIPMAP_LINEAR,
    Mesh, MeshInstance, PIXELFORMAT_RGBA8, PRIMITIVE_TRIANGLES, StandardMaterial, Texture, Vec2
} from 'playcanvas';
import { courseLevelOf, courseRouteLimits, craftScaleOf, levelLimits, route } from '@gsfpv/tracks';
import type { CourseLevel, RouteGate, RouteLimits, TrackFile } from '@gsfpv/tracks';
import { quatRotate } from '@shramko/sonic-fpv';
import type { SonicObject } from '@shramko/sonic-fpv';
import type { StageRenderer } from '../sonic/primitives';
import { lampOffset, lampProfile, legLights, ribbonColours, ribbonMesh, ribbonPath, turnRule } from './light-path-geom';
import type { GroundAt, LightPathMode, RibbonPath } from './light-path-geom';

/** texels of one lamp period in the lamp texture (64: the head and its fade a few texels wide) */
const LAMP_TEXELS = 64;

/** The opening of a gate (m): a ring's inner diameter, a square's or a cube frame's side; 0 for anything else. */
export function gateOpening(o: SonicObject): number {
    const s = o.shape;
    if (s.kind === 'ring') return s.diameter;
    if (s.kind === 'square' || s.kind === 'cube-frame') return s.side;
    return 0;
}

/** The course's gates as the route reads them (world, the way the craft crosses: toward the gate's local -z, as routeGates). */
export function stageRouteGates(gates: readonly SonicObject[]): RouteGate[] {
    return gates.map((o) => {
        const f = quatRotate(o.quat, [0, 0, 1]);
        return { pos: [o.pos[0], o.pos[1], o.pos[2]], normal: [-f[0], -f[1], -f[2]], openingM: gateOpening(o) };
    });
}

/** What the light path is drawing now (the page hook course.look.path; probes and tests read it). */
export interface LightPathLook {
    mode: LightPathMode;
    /** the ribbon's entity is on the stage and enabled */
    drawn: boolean;
    /** route points and mesh instances of the ribbon (one a lap) */
    points: number;
    drawCalls: number;
    /** legs lit (light > 0) and the times the vertex colours were written */
    lit: number;
    colourWrites: number;
    /** the lamp texture's u offset now */
    offset: number;
    /** sharp turns marked warm */
    sharpTurns: number;
    /** S4: the times the ribbon was built, and for each gate the ribbon point nearest it (scan m, 3 decimals): it follows a moved gate */
    builds: number;
    gateAt: [number, number, number][];
    /** lane n-route2 S5: the level the ribbon was drawn by, its least radius (m), its largest turn gate to gate (deg, the
     *  route's legs, as gen-quality measures it), every leg flyable by those limits, and whether the walls pushed it */
    level: CourseLevel | null;
    limitRadiusM: number;
    maxTurnDeg: number;
    feasible: boolean;
    walls: boolean;
}

/** the scan the route is pushed off (route()'s third argument) */
export type RouteWalls = NonNullable<Parameters<typeof route>[2]>;

/** Lane n-route2 S5 (the seam): the route the ribbon draws, the course's own: the level it was laid at, the limits it was
 *  laid and judged by (courseRouteLimits: a small scan's shrunk lap), for the flight's craft, off the scan's walls. */
export interface PathRoute {
    readonly level: CourseLevel;
    readonly limits: RouteLimits;
    readonly craftScale: number;
    readonly walls: RouteWalls | null;
}

/** The course the stage shows, as the page knows it (course.ts): the track, the craft's bound radius, the scan's walls. */
export interface PathCourse {
    readonly track: TrackFile;
    readonly craftRadiusM: number | null | undefined;
    readonly walls: RouteWalls | null;
}

/** The route the ribbon of `course` draws: a generated course by its own level and limits (gen-quality's measureRoute), any
 *  other by the pilot's `level` (course.level); no course known: the level's own limits at the 5 inch scale, no walls. */
export function pathRouteOf(course: PathCourse | null, level: CourseLevel, closed: boolean): PathRoute {
    if (!course) return { level, limits: levelLimits(level, 1, closed), craftScale: 1, walls: null };
    const own = courseLevelOf(course.track, level);
    const craftScale = craftScaleOf(course.craftRadiusM);
    return { level: own, limits: courseRouteLimits(course.track, own, craftScale, closed), craftScale, walls: course.walls };
}

/** the key a built ribbon is valid for (a new key rebuilds it) */
export function pathRouteKey(p: PathRoute): string {
    const l = p.limits;
    return `${l.closed}:${p.level}:${l.minRadiusM}:${l.straightM}:${l.clearanceM}:${p.walls ? 1 : 0}`;
}

/** The ribbon of one shown course. Made by build(), recoloured by light(), moved by tick(), gone with destroy(). */
export class LightPath {
    private readonly r: StageRenderer;
    private entity: Entity | null = null;
    private mesh: Mesh | null = null;
    private path: RibbonPath | null = null;
    private colours: Float32Array | null = null;
    private material: StandardMaterial | null = null;
    private texture: Texture | null = null;
    private readonly offset = new Vec2(0.5, 0);
    private clock = 0;
    readonly look: LightPathLook = { mode: 'lap', drawn: false, points: 0, drawCalls: 0, lit: 0, colourWrites: 0, offset: 0, sharpTurns: 0, builds: 0, gateAt: [], level: null, limitRadiusM: 0, maxTurnDeg: 0, feasible: false, walls: false };

    constructor(renderer: StageRenderer) {
        this.r = renderer;
    }

    get built(): boolean {
        return this.entity !== null;
    }

    private lampMaterial(): StandardMaterial {
        if (this.material) return this.material;
        const data = new Uint8Array(LAMP_TEXELS * 4 * 4);
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < LAMP_TEXELS; x++) {
                const v = Math.round(255 * lampProfile((x + 0.5) / LAMP_TEXELS));
                data.set([v, v, v, 255], (y * LAMP_TEXELS + x) * 4);
            }
        }
        const t = new Texture(this.r.device, {
            name: 'course-light-path-lamps', width: LAMP_TEXELS, height: 4, format: PIXELFORMAT_RGBA8, mipmaps: true,
            addressU: ADDRESS_REPEAT, addressV: ADDRESS_CLAMP_TO_EDGE, minFilter: FILTER_LINEAR_MIPMAP_LINEAR, magFilter: FILTER_LINEAR,
            levels: [data]
        });
        const m = new StandardMaterial();
        m.name = 'course-light-path';
        m.useLighting = false;
        m.useSkybox = false;
        m.diffuse = new Color(0, 0, 0);
        m.emissive = new Color(1, 1, 1);
        m.emissiveMap = t;
        m.emissiveVertexColor = true;
        m.emissiveVertexColorChannel = 'rgb';
        m.emissiveMapOffset = this.offset;
        // an unlit leg (alpha 0) is dropped; nothing is blended, so the ribbon sorts with the gates, not with the splats
        m.opacityVertexColor = true;
        m.opacityVertexColorChannel = 'a';
        m.alphaTest = 0.5;
        m.blendType = BLEND_NONE;
        m.cull = CULLFACE_NONE;
        m.update();
        this.material = m;
        this.texture = t;
        return m;
    }

    /** Builds the ribbon of `gates` under `parent` (replacing any): the course's route (`at`: pathRouteOf), lowered, one mesh. */
    build(parent: Entity, gates: readonly SonicObject[], at: PathRoute, ground?: GroundAt | null): void {
        this.destroy();
        const rg = stageRouteGates(gates);
        const closed = at.limits.closed;
        const r = route(rg, at.limits, at.walls);
        if (r.points.length < 2) return;
        // a shrunk lap's turns are judged by the radius it was laid by, not the level's full one
        const rule = { ...turnRule(at.level, at.craftScale), minRadiusM: at.limits.minRadiusM };
        const path = ribbonPath(r, rg, { rule, closed, ground: ground ?? null });
        const geo = ribbonMesh(path);
        this.colours = ribbonColours(path, legLights(path.legCount, gates.length, -1, closed, 'lap'));
        const mesh = new Mesh(this.r.device);
        // the vertices are rewritten (colours) when the next gate changes; the indices never
        mesh.clear(true, false);
        mesh.setPositions(geo.positions);
        mesh.setUvs(0, geo.uvs);
        mesh.setColors(this.colours);
        mesh.setIndices(geo.indices);
        mesh.update(PRIMITIVE_TRIANGLES);
        const e = new Entity('course-light-path', this.r.app);
        e.addComponent('render', { meshInstances: [new MeshInstance(mesh, this.lampMaterial())], castShadows: false, receiveShadows: false });
        parent.addChild(e);
        this.entity = e;
        this.mesh = mesh;
        this.path = path;
        this.look.points = path.pos.length;
        this.look.drawCalls = 1;
        this.look.sharpTurns = path.turns.filter((t) => t.sharp).length;
        this.look.drawn = true;
        this.look.builds++;
        this.look.level = at.level;
        this.look.limitRadiusM = at.limits.minRadiusM;
        this.look.maxTurnDeg = Math.round(Math.max(0, ...r.legs.map((l) => l.turnDeg)) * 100) / 100;
        this.look.feasible = r.legs.every((l) => l.feasible);
        this.look.walls = !!at.walls;
        const r3 = (v: number): number => Math.round(v * 1000) / 1000;
        this.look.gateAt = rg.map((g) => {
            let best = path.pos[0]!;
            let bd = Infinity;
            for (const q of path.pos) {
                const d = (q[0] - g.pos[0]) ** 2 + (q[2] - g.pos[2]) ** 2;
                if (d < bd) { bd = d; best = q; }
            }
            return [r3(best[0]), r3(best[1]), r3(best[2])];
        });
    }

    /** Lights the legs for the gate to fly `next` (-1: the editor, every leg full) in `mode`: rewrites the vertex colours once. */
    light(next: number, gateCount: number, closed: boolean, mode: LightPathMode): void {
        this.look.mode = mode;
        if (!this.mesh || !this.path || !this.entity) return;
        const lights = legLights(this.path.legCount, gateCount, next, closed, mode);
        this.colours = ribbonColours(this.path, lights, this.colours ?? undefined);
        this.mesh.setColors(this.colours);
        this.mesh.update(PRIMITIVE_TRIANGLES, false);
        this.look.colourWrites++;
        this.look.lit = lights.filter((l) => l > 0).length;
        this.entity.enabled = mode !== 'off' && this.look.lit > 0;
        this.look.drawn = this.entity.enabled;
    }

    /** Moves the lamps by `dtSec` of the stage's clock (the speed never depends on the craft): only the texture's offset. */
    tick(dtSec: number): void {
        if (!this.material || !this.entity) return;
        this.clock += Math.max(0, Math.min(0.25, dtSec));
        // an offset of exactly 0 would be an identity transform; keep it off 0 so the shader keeps its one variant
        const o = lampOffset(this.clock) || 1e-6;
        this.offset.set(o, 0);
        this.material.emissiveMapOffset = this.offset;
        this.material.update();
        this.look.offset = o;
    }

    /** Takes the ribbon off the stage (the material and its texture stay for the next build). */
    destroy(): void {
        this.entity?.destroy();
        this.entity = null;
        this.mesh = null;
        this.path = null;
        this.colours = null;
        this.look.drawn = false;
        this.look.points = 0;
        this.look.drawCalls = 0;
        this.look.lit = 0;
        this.look.sharpTurns = 0;
    }

    dispose(): void {
        this.destroy();
        this.material?.destroy();
        this.texture?.destroy();
        this.material = null;
        this.texture = null;
    }
}
