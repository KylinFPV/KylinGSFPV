// The frame's priority in the choice of detail of a streamed scan (lane lod-view, docs/wip/lod-view.md): view-lod.ts.
// Held here, with no browser and no engine:
//   - the geometry: the frame's half angles from the camera's lens, how far a node's sphere lies outside the frame, and the
//     factor that makes of it (1 in the frame, a little in the ring, the full factor far out and behind);
//   - the turn: its axis and rate from two view axes, the look-ahead it gives, and its limits;
//   - the download order: files asked for nearest first instead of the engine's coarser-level-of-the-whole-scan first, with
//     the engine's own formula left to do the sum (control: the engine's order puts a far node's coarse file first);
//   - the wrapper on a stand-in for the engine's octree instance: the engine's own distances are kept for what touches the
//     frame and multiplied outside it; the look-ahead keeps the leading side sharp; a new choice is asked for when the view
//     has turned; a fault inside never reaches the engine and switches the wrapper off; dispose puts the method back.
// Controls that must fail a wrong rule: factors of 1 change nothing; switched off changes nothing; the trailing side of a
// turn is NOT kept; a turn below the refresh angle asks for nothing.
import { afterEach, describe, it, expect } from 'vitest';
import { Mat4, Vec3 } from 'playcanvas';
import type { AppBase, Entity } from 'playcanvas';
import { ENGINE_LOD_MULTIPLIER, ENGINE_RULE, MAX_LEAD_DEG, MIN_ASK_MS, RIM_FROM, RIM_SPAN, TIER_PREFETCH, TIER_SWITCH, TIER_VISIBLE, TURN_MIN_DEG_S, VIEW_LOD_DEFAULTS, ViewLod, frameHalfAngles, leadDeg, lodRule, nearFirstRank, outsideFrame, rampFor, rimFactor, turnOf, turned, viewFactor, viewLodMissing } from '../src/view-lod';

// review 2026-11-14: the engine's parameters follow whether the frame's priority is AT WORK, not whether it is wanted, so
// a load where it failed or cannot run on the engine is drawn as before the lane (the multiplier included)
describe('the engine\'s parameters (lodRule)', () => {
    it('not at work: the engine\'s rule as the renderer set it before the lane (control)', () => {
        expect(lodRule(false)).toEqual({ behindPenalty: 5, updateAngle: 90, lodMultiplier: 3 });
        expect(lodRule(false, 6)).toEqual(ENGINE_RULE);
    });

    it('at work: the penalty just over 1 (the engine still looks at turns), the refresh angle, multiplier 2', () => {
        const r = lodRule(true, 6);
        expect(r.behindPenalty).toBeGreaterThan(1);
        expect(r.behindPenalty).toBeLessThan(1.01);
        expect(r.updateAngle).toBe(6);
        expect(r.lodMultiplier).toBe(2);
        expect(lodRule(true).updateAngle).toBe(VIEW_LOD_DEFAULTS.refreshDeg);
    });

    it('a result can be changed without changing the engine\'s rule', () => {
        const r = lodRule(false);
        r.lodMultiplier = 9;
        expect(ENGINE_RULE.lodMultiplier).toBe(ENGINE_LOD_MULTIPLIER);
    });
});

const D2R = Math.PI / 180;
const deg = (rad: number): number => rad / D2R;

describe('the frame, from the camera\'s lens', () => {
    it('a horizontal 115 degree lens on a 2.068 wide picture: 57.5 degrees to each side, about 37 up and down', () => {
        const f = frameHalfAngles(115, true, 2.068);
        expect(deg(f.h)).toBeCloseTo(57.5, 5);
        expect(deg(f.v)).toBeCloseTo(deg(Math.atan(Math.tan(57.5 * D2R) / 2.068)), 5);
        expect(deg(f.v)).toBeGreaterThan(36);
        expect(deg(f.v)).toBeLessThan(38);
    });

    it('a vertical 60 degree lens at 16:9: 30 up and down, about 45.7 to each side; a bad aspect ratio counts as square', () => {
        const f = frameHalfAngles(60, false, 16 / 9);
        expect(deg(f.v)).toBeCloseTo(30, 5);
        expect(deg(f.h)).toBeCloseTo(deg(Math.atan(Math.tan(30 * D2R) * 16 / 9)), 5);
        const sq = frameHalfAngles(60, false, 0);
        expect(deg(sq.h)).toBeCloseTo(30, 5);
        expect(deg(frameHalfAngles(60, false, Number.NaN).h)).toBeCloseTo(30, 5);
    });
});

describe('how far a node lies outside the frame', () => {
    const H = 57.5 * D2R;
    const V = 37 * D2R;
    /** a small sphere at `d` metres, `yaw` degrees to the right of the view axis and `pitch` degrees above it */
    const at = (yaw: number, pitch: number, d = 100, r = 0.001): number => {
        const y = Math.sin(pitch * D2R) * d;
        const flat = Math.cos(pitch * D2R) * d;
        return deg(outsideFrame(Math.sin(yaw * D2R) * flat, y, Math.cos(yaw * D2R) * flat, d, r, H, V));
    };

    it('inside the frame: nothing, to the right and the left alike', () => {
        expect(at(0, 0)).toBe(0);
        expect(at(50, 0)).toBe(0);
        expect(at(-50, 0)).toBe(0);
        expect(at(0, 30)).toBe(0);
        expect(at(0, -30)).toBe(0);
    });

    it('beside the frame: the angle beyond its edge', () => {
        expect(at(67.5, 0)).toBeCloseTo(10, 1);
        expect(at(-67.5, 0)).toBeCloseTo(10, 1);
        expect(at(90, 0)).toBeCloseTo(32.5, 1);
        expect(at(0, 57)).toBeCloseTo(20, 1);
    });

    it('beside AND above is further out than either alone; straight behind is far out', () => {
        const corner = at(75, 50);
        expect(corner).toBeGreaterThan(at(75, 0));
        expect(corner).toBeGreaterThan(at(0, 50));
        expect(at(180, 0)).toBeGreaterThan(120);
    });

    it('a node\'s size counts: a big sphere that reaches into the frame is in it, and the camera inside a node is in it', () => {
        // 10 degrees beyond the edge, but its radius covers 12 degrees
        expect(at(67.5, 0, 100, 100 * Math.sin(12 * D2R))).toBe(0);
        // the same place with a radius of 5 degrees: 5 degrees out
        expect(at(67.5, 0, 100, 100 * Math.sin(5 * D2R))).toBeCloseTo(5, 1);
        expect(deg(outsideFrame(0, 0, -5, 5, 6, H, V))).toBe(0);
    });
});

describe('the factor on a node\'s distance', () => {
    const p = rampFor(VIEW_LOD_DEFAULTS, ENGINE_LOD_MULTIPLIER);

    it('1 in the frame, growing through the ring to ringFactor, then smoothly to farFactor, where it stays', () => {
        expect(viewFactor(0, p)).toBe(1);
        expect(viewFactor(-1, p)).toBe(1);
        expect(viewFactor(p.ringDeg * D2R / 2, p)).toBeCloseTo(1 + (p.ringFactor - 1) / 2, 6);
        expect(viewFactor(p.ringDeg * D2R, p)).toBeCloseTo(p.ringFactor, 6);
        expect(viewFactor(p.farDeg * D2R, p)).toBeCloseTo(p.farFactor, 6);
        expect(viewFactor(170 * D2R, p)).toBe(p.farFactor);
    });

    it('never falls as a node goes further out, and has no jump at the ring\'s edge', () => {
        let last = 0;
        for (let a = 0; a <= 180; a += 0.5) {
            const k = viewFactor(a * D2R, p);
            expect(k).toBeGreaterThanOrEqual(last);
            last = k;
        }
        const edge = p.ringDeg * D2R;
        expect(Math.abs(viewFactor(edge + 1e-6, p) - viewFactor(edge - 1e-6, p))).toBeLessThan(1e-3);
    });

    it('a number that is not one (a broken node) leaves the distance alone', () => {
        expect(viewFactor(Number.NaN, p)).toBe(1);
    });

    it('the params are levels of detail: the factor is the scan\'s multiplier to that power, so the effect is the same at any multiplier', () => {
        expect(VIEW_LOD_DEFAULTS.ringLevels).toBe(0.5);
        expect(VIEW_LOD_DEFAULTS.farLevels).toBe(3);
        for (const m of [1.5, 2, 3]) {
            const r = rampFor(VIEW_LOD_DEFAULTS, m);
            expect(Math.log(r.ringFactor) / Math.log(m)).toBeCloseTo(0.5, 9);
            expect(Math.log(r.farFactor) / Math.log(m)).toBeCloseTo(3, 9);
        }
        expect(rampFor(VIEW_LOD_DEFAULTS, 2).farFactor).toBeCloseTo(8, 9);
        expect(rampFor(VIEW_LOD_DEFAULTS, 3).farFactor).toBeCloseTo(27, 9);
        // a multiplier that is none (missing, 1, not a number) is the engine\'s own 3
        for (const bad of [Number.NaN, 0, 1]) expect(rampFor(VIEW_LOD_DEFAULTS, bad).farFactor).toBeCloseTo(27, 9);
    });
});

describe('the turn and its look-ahead', () => {
    it('two view axes a quarter turn apart in a quarter of a second: 360 degrees a second about the axis between them', () => {
        const t = turnOf({ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }, 0.25);
        expect(t.degPerS).toBeCloseTo(360, 5);
        expect(t.axis.x).toBeCloseTo(0, 6);
        expect(t.axis.y).toBeCloseTo(1, 6);
        expect(t.axis.z).toBeCloseTo(0, 6);
    });

    it('turning the newer axis on about that axis continues the turn (not back)', () => {
        const prev = { x: 0, y: 0, z: 1 };
        const now = { x: Math.sin(10 * D2R), y: 0, z: Math.cos(10 * D2R) };
        const t = turnOf(prev, now, 0.1);
        const next = turned(now, t.axis, 20);
        expect(next.x).toBeCloseTo(Math.sin(30 * D2R), 6);
        expect(next.z).toBeCloseTo(Math.cos(30 * D2R), 6);
        // control: turning the other way goes back past the older axis
        expect(turned(now, t.axis, -20).x).toBeCloseTo(Math.sin(-10 * D2R), 6);
    });

    it('no turn, or no time: a rate of nothing', () => {
        expect(turnOf({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 1 }, 0.1).degPerS).toBe(0);
        expect(turnOf({ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }, 0).degPerS).toBe(0);
    });

    it('the look-ahead is the rate times the time, nothing for a slow drift, and capped', () => {
        expect(leadDeg(200, 0.25)).toBeCloseTo(50, 6);
        expect(leadDeg(TURN_MIN_DEG_S - 1, 0.25)).toBe(0);
        expect(leadDeg(600, 0.25)).toBe(MAX_LEAD_DEG);
        expect(leadDeg(600, 0)).toBe(0);
    });
});

describe('the download order: nearest first', () => {
    /** the engine's own sum (requestFile) */
    const engine = (tier: number, level: number, rank: number, levels = 10): number => tier + (level + rank) / levels;

    it('control, the engine as it is: a far node\'s coarse file comes before a near node\'s fine one, and a near node\'s next level after everything', () => {
        const nearFine = engine(TIER_SWITCH, 0, 0.9);
        const farCoarse = engine(TIER_SWITCH, 9, 0.001);
        expect(farCoarse).toBeGreaterThan(nearFine);
        expect(engine(TIER_PREFETCH, 0, 0.9)).toBeLessThan(farCoarse);
    });

    it('asked with the near-first rank, the engine\'s own sum comes out as 1 + rank for a wanted level and for a next finer level alike, whatever the file\'s level', () => {
        for (const tier of [TIER_SWITCH, TIER_PREFETCH]) {
            for (const level of [0, 4, 9]) {
                for (const rank of [0.001, 0.25, 0.9]) {
                    expect(engine(tier, level, nearFirstRank(tier, rank, level, 10)), `tier ${tier} level ${level} rank ${rank}`).toBeCloseTo(1 + rank, 9);
                }
            }
        }
        // so: the near node\'s fine file before the far node\'s coarse one, and its next level no longer behind everything
        const nearFine = engine(TIER_SWITCH, 0, nearFirstRank(TIER_SWITCH, 0.9, 0, 10));
        const farCoarse = engine(TIER_SWITCH, 9, nearFirstRank(TIER_SWITCH, 0.001, 9, 10));
        expect(nearFine).toBeGreaterThan(farCoarse);
        expect(engine(TIER_PREFETCH, 0, nearFirstRank(TIER_PREFETCH, 0.9, 0, 10))).toBeGreaterThan(farCoarse);
    });

    it('a node that shows nothing keeps the engine\'s order (coarse first fills holes) and stays above everything else', () => {
        expect(nearFirstRank(TIER_VISIBLE, 0.5, 3, 10)).toBe(0.5);
        expect(engine(TIER_VISIBLE, 0, 0)).toBeGreaterThan(engine(TIER_SWITCH, 9, nearFirstRank(TIER_SWITCH, 1, 9, 10)));
    });

    it('a rank out of range stays inside its tier; a scan with no levels to read keeps the engine\'s rank', () => {
        expect(engine(TIER_SWITCH, 5, nearFirstRank(TIER_SWITCH, 7, 5, 10))).toBeLessThan(2);
        expect(engine(TIER_SWITCH, 5, nearFirstRank(TIER_SWITCH, -3, 5, 10))).toBeCloseTo(1, 9);
        expect(engine(TIER_SWITCH, 5, nearFirstRank(TIER_SWITCH, Number.NaN, 5, 10))).toBeCloseTo(1, 9);
        expect(nearFirstRank(TIER_SWITCH, 0.5, 5, 0)).toBe(0.5);
        expect(nearFirstRank(TIER_SWITCH, 0.5, Number.NaN, 10)).toBe(0.5);
    });
});

// ---- a stand-in for the engine: one octree instance whose own method writes plain squared distances ----

interface FakeNode {
    boundingSphere: { x: number; y: number; z: number; w: number };
}
class FakeInstance {
    octree: { nodes: FakeNode[]; lodLevels: number; files: { lodLevel: number }[]; parentIndex: Int32Array };
    /** file index -> the priority the engine's formula gave it (the highest asked) */
    requests = new Map<number, number>();
    nodeInfos: { worldDistanceSq: number }[];
    placement: { node: { getWorldTransform(): Mat4 }; lodMultiplier?: number } = { node: { getWorldTransform: (): Mat4 => new Mat4() } };
    engineCalls = 0;
    constructor(nodes: FakeNode[]) {
        // ten levels; file k holds level k (0 the finest, 9 the coarsest)
        this.octree = { nodes, lodLevels: 10, files: Array.from({ length: 10 }, (_, k) => ({ lodLevel: k })), parentIndex: new Int32Array(nodes.length).fill(-1) };
        this.nodeInfos = nodes.map(() => ({ worldDistanceSq: 0 }));
    }
    /** the engine's request (gsplat-octree-instance.js requestFile): tier, then the file's level, then the rank */
    requestFile(fileIndex: number, tier: number, distanceRank: number): boolean {
        const priority = tier + ((this.octree.files[fileIndex] as { lodLevel: number }).lodLevel + distanceRank) / this.octree.lodLevels;
        const current = this.requests.get(fileIndex);
        if (current === undefined || priority > current) this.requests.set(fileIndex, priority);
        return false;
    }
    /** the camera as prepareDistances took it (2.24.2 keeps it in octree space in _cameraPos) */
    _cameraPos = new Vec3();
    /** the engine (2.24.2 gsplat-octree-instance.js prepareDistances): the camera once per choice */
    prepareDistances(cameraNode: Entity, _params: unknown): void {
        this.engineCalls++;
        this._cameraPos.copy(cameraNode.getPosition());
    }
    /**
     * the engine (2.24.2 measureTreeNode): the squared distance from the camera to the node's centre, never nearer than its
     * parent's (already measured) value, written to nodeInfos and returned
     */
    measureTreeNode(n: number): number {
        const s = (this.octree.nodes[n] as FakeNode).boundingSphere;
        const p = this._cameraPos;
        let value = (s.x - p.x) ** 2 + (s.y - p.y) ** 2 + (s.z - p.z) ** 2;
        const parent = this.octree.parentIndex[n] as number;
        if (parent >= 0 && value < (this.nodeInfos[parent] as { worldDistanceSq: number }).worldDistanceSq) value = (this.nodeInfos[parent] as { worldDistanceSq: number }).worldDistanceSq;
        (this.nodeInfos[n] as { worldDistanceSq: number }).worldDistanceSq = value;
        return value;
    }
}

/**
 * One choice of detail as 2.24.2 makes it: the world prepares each instance (gsplat-world LOD update), then the budget
 * balancer measures the nodes its cut reaches, parents first (GSplatBudgetBalancer _visitNode), and uses the RETURNED value.
 * `only`: the nodes the cut reaches (default all). Returns what the balancer got.
 */
function choose(inst: FakeInstance, cam: Entity, only?: number[]): number[] {
    inst.prepareDistances(cam, {});
    return (only ?? inst.octree.nodes.map((_, i) => i)).map((n) => inst.measureTreeNode(n));
}

/** A camera at the origin looking along +z by default, a horizontal 115 degree lens on a 2:1 picture. */
function fakeCamera(yawDeg = 0): Entity & { yaw(d: number): void; roll(d: number): void } {
    const cam = {
        camera: { fov: 115, horizontalFov: true, aspectRatio: 2 },
        forward: new Vec3(0, 0, 1),
        right: new Vec3(1, 0, 0),
        up: new Vec3(0, 1, 0),
        getPosition: (): Vec3 => new Vec3(0, 0, 0),
        yaw(d: number): void {
            cam.forward.set(Math.sin(d * D2R), 0, Math.cos(d * D2R));
            cam.right.set(Math.cos(d * D2R), 0, -Math.sin(d * D2R));
        },
        /** rolled `d` degrees about a view axis along +z */
        roll(d: number): void {
            cam.right.set(Math.cos(d * D2R), Math.sin(d * D2R), 0);
            cam.up.set(-Math.sin(d * D2R), Math.cos(d * D2R), 0);
        }
    };
    cam.yaw(yawDeg);
    return cam as unknown as Entity & { yaw(d: number): void; roll(d: number): void };
}

function fakeApp(inst: FakeInstance | null): { app: AppBase; world: { _octreeInstances: Map<number, FakeInstance>; _lodUpdateRequested: boolean; marked: number; markInstancesNeedLodUpdate(): void } } {
    const world = {
        _octreeInstances: new Map<number, FakeInstance>(inst ? [[1, inst]] : []),
        _lodUpdateRequested: false,
        marked: 0,
        markInstancesNeedLodUpdate(): void {
            world.marked++;
        }
    };
    const app = { renderer: { gsplatDirector: { camerasMap: new Map([[1, { layersMap: new Map([[1, { gsplatManager: { world } }]]) }]]) } } };
    return { app: app as unknown as AppBase, world };
}

/** a small node `d` metres away, `yaw` degrees to the right of +z */
const node = (yaw: number, d = 100, r = 1): FakeNode => ({ boundingSphere: { x: Math.sin(yaw * D2R) * d, y: 0, z: Math.cos(yaw * D2R) * d, w: r } });

/** The stand-in's own method, as written above: every test leaves the class as it found it, whatever it did. */
const ENGINE_PREPARE = FakeInstance.prototype.prepareDistances;
const ENGINE_MEASURE = FakeInstance.prototype.measureTreeNode;
const ENGINE_REQUEST = FakeInstance.prototype.requestFile;

describe('the wrapper on the engine\'s choice of detail', () => {
    afterEach(() => {
        FakeInstance.prototype.prepareDistances = ENGINE_PREPARE;
        FakeInstance.prototype.measureTreeNode = ENGINE_MEASURE;
        FakeInstance.prototype.requestFile = ENGINE_REQUEST;
        delete (FakeInstance.prototype as unknown as { __gsfpvViewLod?: unknown }).__gsfpvViewLod;
    });
    const NODES = [node(0), node(40), node(70), node(100), node(180)];
    const params = { ...VIEW_LOD_DEFAULTS, predictS: 0 };
    const ramp = rampFor(params, ENGINE_LOD_MULTIPLIER);
    /** what the factor should be for NODES[i] as seen from a camera looking `yaw` degrees right of +z */
    const expected = (i: number, yaw = 0): number => {
        const s = (NODES[i] as FakeNode).boundingSphere;
        const f = frameHalfAngles(115, true, 2);
        const x = s.x * Math.cos(yaw * D2R) - s.z * Math.sin(yaw * D2R);
        const z = s.x * Math.sin(yaw * D2R) + s.z * Math.cos(yaw * D2R);
        return viewFactor(outsideFrame(x, 0, z, 100, s.w, f.h, f.v), ramp);
    };

    it('says what is missing: no gsplat director, no streamed scan yet, an engine without the method', () => {
        expect(viewLodMissing({ renderer: {} } as unknown as AppBase)).toEqual(['gsplatDirector']);
        expect(viewLodMissing(fakeApp(null).app)).toEqual(['no streamed scan yet']);
        const broken = { octree: { nodes: [node(0)] }, nodeInfos: [{ worldDistanceSq: 0 }], placement: { node: { getWorldTransform: (): Mat4 => new Mat4() } } };
        expect(viewLodMissing(fakeApp(broken as unknown as FakeInstance).app)).toEqual(expect.arrayContaining(['prepareDistances', 'measureTreeNode']));
        expect(viewLodMissing(fakeApp(new FakeInstance(NODES)).app)).toEqual([]);
    });

    // lane view-lod7: 2.24 removed the one-pass evaluateNodeDistances; an instance shaped like 2.23's is named, never wrapped
    it('an instance shaped like engine 2.23 (evaluateNodeDistances, no prepare/measure): both 2.24 names missing, nothing installed', () => {
        class Old {
            octree = { nodes: [node(0)] };
            nodeInfos = [{ worldDistanceSq: 0 }];
            placement = { node: { getWorldTransform: (): Mat4 => new Mat4() } };
            evaluateNodeDistances(): void {}
        }
        const old = new Old();
        const { app } = fakeApp(old as unknown as FakeInstance);
        expect(viewLodMissing(app)).toEqual(['prepareDistances', 'measureTreeNode']);
        const v = new ViewLod(app, fakeCamera(), params);
        v.tick(0);
        expect(v.stats()).toMatchObject({ active: false, missing: ['prepareDistances', 'measureTreeNode'], calls: 0 });
        expect(Object.prototype.hasOwnProperty.call(Old.prototype, '__gsfpvViewLod')).toBe(false);
        v.dispose();
    });

    it('the balancer gets the scaled value: what measureTreeNode returns is what it wrote, and a choice counts once however many nodes it measured', () => {
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const got = choose(inst, cam);
        expect(got).toEqual(inst.nodeInfos.map((n) => n.worldDistanceSq));
        expect(got[4]).toBeCloseTo(10000 * ramp.farFactor ** 2, 3);
        choose(inst, cam);
        expect(v.stats().calls).toBe(2);
        v.dispose();
    });

    it('a choice in which the engine measures no node through the wrapper is not counted (a silent no-op after an engine bump shows)', () => {
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        inst.prepareDistances(cam, {});
        inst.prepareDistances(cam, {});
        expect(v.stats()).toMatchObject({ active: true, calls: 0 });
        choose(inst, cam);
        expect(v.stats().calls).toBe(1);
        // a node measured on an instance never prepared through the wrapper: the engine's own value, nothing counted
        const other = new FakeInstance(NODES);
        other._cameraPos.set(0, 0, 0);
        expect(other.measureTreeNode(4)).toBeCloseTo(10000, 3);
        expect(v.stats().calls).toBe(1);
        v.dispose();
    });

    it('the engine\'s parent clamp reads the parent\'s SCALED value: a child is never nearer than its parent after the frame\'s factor', () => {
        // node 1 (ahead, in the frame) hangs under node 0 (behind): the engine measures the parent first
        const inst = new FakeInstance([node(180), node(0)]);
        inst.octree.parentIndex[1] = 0;
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const [parent, child] = choose(inst, cam);
        expect(parent).toBeCloseTo(10000 * ramp.farFactor ** 2, 3);
        expect(child).toBeGreaterThanOrEqual(parent as number);
        // an in-frame child under an out-of-frame parent: its own factor is 1, so it ends exactly at the parent's level
        expect(child).toBeCloseTo(parent as number, 3);
        expect((inst.nodeInfos[1] as { worldDistanceSq: number }).worldDistanceSq).toBe(child);
        v.dispose();
    });

    // review of view-lod7, finding 1: the engine clamps to the parent's STORED value, which the wrapper already scaled;
    // scaling the clamped value again compounded the factor down the tree (0, 4.6, 9.3 levels coarser at 100/110/120 m)
    it('the factor is applied once per node: a chain behind the camera at 100/110/120 m gives each node d^2 * farFactor^2', () => {
        const inst = new FakeInstance([node(180, 100), node(180, 110), node(180, 120)]);
        inst.octree.parentIndex[1] = 0;
        inst.octree.parentIndex[2] = 1;
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const got = choose(inst, cam);
        [100, 110, 120].forEach((d, i) => {
            const want = d * d * ramp.farFactor ** 2;
            expect(Math.abs((got[i] as number) / want - 1), `node ${i} at ${d} m: ${got[i]} vs ${want}`).toBeLessThan(0.01);
            expect((inst.nodeInfos[i] as { worldDistanceSq: number }).worldDistanceSq).toBe(got[i]);
        });
        // the parent clamp still holds: never finer than the parent
        expect(got[1] as number).toBeGreaterThanOrEqual(got[0] as number);
        expect(got[2] as number).toBeGreaterThanOrEqual(got[1] as number);
        v.dispose();
    });

    it('an out-of-frame child under an in-frame parent: its OWN distance times its own factor, not the clamped parent value times it', () => {
        // parent ahead at 100 m (in the frame, factor 1); child behind at 50 m, which the engine alone would clamp to 100 m
        const inst = new FakeInstance([node(0, 100), node(180, 50)]);
        inst.octree.parentIndex[1] = 0;
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const [parent, child] = choose(inst, cam);
        expect(parent).toBeCloseTo(10000, 3);
        expect(child).toBeCloseTo(2500 * ramp.farFactor ** 2, 3);
        // the parent's stored value is back where it was after the child was measured
        expect((inst.nodeInfos[0] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo(10000, 3);
        // and a child whose own scaled distance is still nearer than its parent stays at the parent (the clamp)
        const near = new FakeInstance([node(0, 100), node(180, 1)]);
        near.octree.parentIndex[1] = 0;
        const n = fakeApp(near);
        const v2 = new ViewLod(n.app, cam, params);
        v.dispose();
        v2.install();
        const [, c2] = choose(near, cam);
        expect(c2).toBeCloseTo(10000, 3);
        v2.dispose();
    });

    it('ringLevels means what it says: a node in the ring under a ring parent is ringLevels coarser than its own distance, not more', () => {
        const f = frameHalfAngles(115, true, 2);
        // at ringDeg beyond the frame's edge, small spheres, chained
        const yaw = f.h / D2R + params.ringDeg;
        const inst = new FakeInstance([node(yaw, 100, 0.01), node(yaw, 105, 0.01)]);
        inst.octree.parentIndex[1] = 0;
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const [parent, child] = choose(inst, cam);
        const levels = (value: number, d: number): number => Math.log(Math.sqrt(value) / d) / Math.log(ENGINE_LOD_MULTIPLIER);
        for (const [value, d] of [[parent, 100], [child, 105]] as [number, number][]) {
            expect(levels(value, d), `${d} m`).toBeLessThanOrEqual(params.ringLevels + 1e-6);
            expect(levels(value, d), `${d} m`).toBeGreaterThan(params.ringLevels - 0.05);
        }
        expect(v.stats()).toMatchObject({ ring: 2, out: 0 });
        v.dispose();
    });

    it('several scans: the balancer measures them in turn, each with the frame of its own prepare (control: the frame of the other would push the node ahead away)', () => {
        const a = new FakeInstance([node(0)]);
        const b = new FakeInstance([node(0)]);
        // scan b is placed turned half round: its node at +z of its own space lies behind the camera
        b.placement = { node: { getWorldTransform: (): Mat4 => new Mat4().setFromAxisAngle(new Vec3(0, 1, 0), 180) } };
        const { app, world } = fakeApp(a);
        world._octreeInstances.set(2, b);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        a.prepareDistances(cam, {});
        b.prepareDistances(cam, {});
        expect(a.measureTreeNode(0)).toBeCloseTo(10000, 3);
        expect(b.measureTreeNode(0)).toBeCloseTo(10000 * ramp.farFactor ** 2, 3);
        v.dispose();
    });

    it('the far rim inside the frame (rimLevels): a node in the frame far beyond the nearest one is coarser; off by default (control)', () => {
        const near = { boundingSphere: { x: 0, y: 0, z: 10, w: 1 } };
        const far = { boundingSphere: { x: 0, y: 0, z: 10 * RIM_FROM * RIM_SPAN, w: 1 } };
        for (const rimLevels of [0, 2]) {
            const inst = new FakeInstance([near, far]);
            inst.placement.lodMultiplier = 2;
            const { app } = fakeApp(inst);
            const cam = fakeCamera();
            const v = new ViewLod(app, cam, { ...params, rimLevels });
            v.install();
            const [dn, df] = choose(inst, cam);
            const d = 10 * RIM_FROM * RIM_SPAN;
            expect(dn, `rim ${rimLevels}`).toBeCloseTo(100, 6);
            expect(df, `rim ${rimLevels}`).toBeCloseTo(d * d * rimFactor(d, 10, rimLevels, 2) ** 2, 3);
            if (rimLevels) expect(df).toBeCloseTo(d * d * 16, 3);
            v.dispose();
        }
    });

    it('keeps the engine\'s distance for what touches the frame and multiplies it outside: the ring a little, far out and behind by the full factor', () => {
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        expect(v.install()).toBe(true);
        expect(v.active).toBe(true);
        choose(inst, cam);
        const d2 = inst.nodeInfos.map((n) => n.worldDistanceSq);
        // straight ahead and 40 degrees to the side: in the frame (57.5), the engine's own 100 m squared
        expect(d2[0]).toBeCloseTo(10000, 3);
        expect(d2[1]).toBeCloseTo(10000, 3);
        // 70 degrees: in the ring; 100 degrees: beyond it; behind: the full factor
        for (const i of [2, 3, 4]) expect(d2[i], `node ${i}`).toBeCloseTo(10000 * expected(i) ** 2, 3);
        expect(expected(2)).toBeGreaterThan(1);
        expect(expected(2)).toBeLessThan(ramp.ringFactor);
        expect(expected(3)).toBeGreaterThan(ramp.ringFactor);
        expect(expected(4)).toBe(ramp.farFactor);
        expect(inst.engineCalls).toBe(1);
        const s = v.stats();
        expect(s).toMatchObject({ active: true, failed: null, calls: 1, inFrame: 2, ring: 1, out: 2 });
        v.dispose();
    });

    it('controls: no levels to lose (factors of 1) change nothing, and switched off changes nothing (the engine\'s numbers come through)', () => {
        for (const make of [
            (app: AppBase, cam: Entity): ViewLod => new ViewLod(app, cam, { ...params, ringLevels: 0, farLevels: 0 }),
            (app: AppBase, cam: Entity): ViewLod => { const v = new ViewLod(app, cam, params); v.enabled = false; return v; }
        ]) {
            const inst = new FakeInstance(NODES);
            const { app } = fakeApp(inst);
            const cam = fakeCamera();
            const v = make(app, cam);
            v.install();
            choose(inst, cam);
            for (const n of inst.nodeInfos) expect(n.worldDistanceSq).toBeCloseTo(10000, 3);
            v.dispose();
        }
    });

    it('the frame follows the camera: turned 100 degrees, the node that was far out is in the frame and the one ahead is out', () => {
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera(100);
        const v = new ViewLod(app, cam, params);
        v.install();
        choose(inst, cam);
        expect((inst.nodeInfos[3] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo(10000, 3);
        expect((inst.nodeInfos[0] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo(10000 * expected(0, 100) ** 2, 3);
        expect(expected(0, 100)).toBeGreaterThan(ramp.ringFactor);
        v.dispose();
    });

    it('asks the engine for a new choice once the view has turned past the refresh angle, and not before (control)', () => {
        const inst = new FakeInstance(NODES);
        const { app, world } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.tick(0);
        choose(inst, cam);
        // a turn smaller than the refresh angle: nothing asked
        cam.yaw(params.refreshDeg - 1);
        v.tick(100);
        expect(world._lodUpdateRequested).toBe(false);
        expect(world.marked).toBe(0);
        // past it: asked
        cam.yaw(params.refreshDeg + 1);
        v.tick(200);
        expect(world._lodUpdateRequested).toBe(true);
        expect(world.marked).toBe(1);
        expect(v.stats().asked).toBe(1);
        // the engine chooses again: from then on the new axis is the one to leave
        world._lodUpdateRequested = false;
        choose(inst, cam);
        v.tick(300);
        expect(world._lodUpdateRequested).toBe(false);
        v.dispose();
    });

    // review 2026-11-15: the wrapper stays on the engine's class when the streamed scan is gone (a scan in one file next, or
    // the gap of a scan change); nothing chooses through it then, so nothing may be asked and it is not at work
    it('with the streamed scan gone it asks nothing and is not at work; a streamed scan back, it works again', () => {
        const inst = new FakeInstance(NODES);
        const { app, world } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.tick(0);
        choose(inst, cam);
        expect(v.active).toBe(true);
        world._octreeInstances.clear();
        // the view turns far past the refresh angle, for a second of frames
        for (let i = 1; i <= 20; i++) {
            cam.yaw(i * 9);
            v.tick(i * 60);
        }
        expect(world.marked).toBe(0);
        expect(world._lodUpdateRequested).toBe(false);
        expect(v.active).toBe(false);
        expect(v.stats()).toMatchObject({ active: false, missing: [], failed: null, asked: 0 });
        // the next streamed scan: at work again, and a turn past the refresh angle asks once more
        const next = new FakeInstance(NODES);
        world._octreeInstances.set(2, next);
        v.tick(2000);
        expect(v.active).toBe(true);
        choose(next, cam);
        cam.yaw(180 + params.refreshDeg + 1);
        v.tick(2100);
        expect(world.marked).toBe(1);
        v.dispose();
    });

    it('the factor comes from the scan\'s own multiplier: at 2 a node behind is 2 to the 3rd further, at the engine\'s 3 it is 27 times', () => {
        for (const [m, factor] of [[2, 8], [undefined, 27]] as const) {
            const inst = new FakeInstance(NODES);
            if (m !== undefined) inst.placement.lodMultiplier = m;
            const { app } = fakeApp(inst);
            const cam = fakeCamera();
            const v = new ViewLod(app, cam, params);
            v.install();
            choose(inst, cam);
            expect((inst.nodeInfos[4] as { worldDistanceSq: number }).worldDistanceSq, `multiplier ${m}`).toBeCloseTo(10000 * factor * factor, 2);
            v.dispose();
        }
    });

    it('a roll about the view axis asks for a new choice too (the frame turns although its axis stays), a small one does not (control)', () => {
        const inst = new FakeInstance(NODES);
        const { app, world } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.tick(0);
        choose(inst, cam);
        cam.roll(params.refreshDeg);
        v.tick(100);
        expect(world.marked).toBe(0);
        cam.roll(2 * params.refreshDeg + 1);
        v.tick(200);
        expect(world.marked).toBe(1);
        v.dispose();
    });

    it('asks at most every MIN_ASK_MS however fast the view turns: the second ask waits for its time', () => {
        const inst = new FakeInstance(NODES);
        const { app, world } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.tick(0);
        choose(inst, cam);
        cam.yaw(20);
        v.tick(10);
        expect(world.marked).toBe(1);
        // the engine has chosen for the new view; the view runs on at once
        choose(inst, cam);
        cam.yaw(40);
        v.tick(20);
        expect(world.marked).toBe(1);
        v.tick(10 + MIN_ASK_MS);
        expect(world.marked).toBe(2);
        v.dispose();
    });

    it('while the view turns, the side it turns toward is kept as if in the frame, the side it leaves is not (control)', () => {
        const ahead = new FakeInstance([node(80), node(-80)]);
        const { app } = fakeApp(ahead);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, { ...VIEW_LOD_DEFAULTS, predictS: 0.25 });
        // turning right at about 200 degrees a second: 2 degrees every 10 ms, for long enough to be believed
        let yaw = 0;
        for (let t = 0; t <= 200; t += 10) {
            cam.yaw(yaw);
            v.tick(t);
            yaw += 2;
        }
        const s = v.stats();
        expect(s.turnDegS).toBeGreaterThan(150);
        expect(s.leadDeg).toBeGreaterThan(35);
        choose(ahead, cam);
        const lead = (ahead.nodeInfos[0] as { worldDistanceSq: number }).worldDistanceSq;
        const trail = (ahead.nodeInfos[1] as { worldDistanceSq: number }).worldDistanceSq;
        // the node on the right, where the view will be: the engine's own distance; the one on the left: pushed away
        expect(lead).toBeCloseTo(10000, 3);
        expect(trail).toBeGreaterThan(10000 * 1.5);
        // control: the same view standing still pushes both sides away alike
        const still = new FakeInstance([node(80 + (yaw - 2)), node(-80 + (yaw - 2))]);
        const b = fakeApp(still);
        const cam2 = fakeCamera(yaw - 2);
        const v2 = new ViewLod(b.app, cam2, { ...VIEW_LOD_DEFAULTS, predictS: 0.25 });
        v.dispose();
        v2.install();
        choose(still, cam2);
        expect((still.nodeInfos[0] as { worldDistanceSq: number }).worldDistanceSq).toBeGreaterThan(10000 * 1.02);
        expect((still.nodeInfos[0] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo((still.nodeInfos[1] as { worldDistanceSq: number }).worldDistanceSq, 3);
        v2.dispose();
    });

    it('a fault in the frame\'s part never reaches the engine: no throw, the wrapper off for good and saying why, the engine\'s distances untouched for the nodes after it', () => {
        const inst = new FakeInstance([node(0), node(100), node(180)]);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        // the engine's part still works (it reads the sphere before it goes), the frame's part meets a node without one
        const nodes = inst.octree.nodes as unknown as { boundingSphere: unknown }[];
        const sphere = (nodes[1] as { boundingSphere: unknown }).boundingSphere;
        // (the second read of all is the frame's part of the first call: only that one finds nothing)
        let reads = 0;
        Object.defineProperty(nodes[1], 'boundingSphere', { get: () => (reads++ === 1 ? null : sphere) });
        expect(() => choose(inst, cam)).not.toThrow();
        expect(v.stats().failed).not.toBeNull();
        expect(v.active).toBe(false);
        // the node behind was never reached: its distance is the engine's own
        expect((inst.nodeInfos[2] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo(10000, 3);
        // and from now on the wrapper only calls through
        expect(() => choose(inst, cam)).not.toThrow();
        expect(v.install()).toBe(false);
        v.dispose();
    });

    it('files are asked for nearest first through the engine\'s own request; switched off, or with nearFirst off, the engine\'s order comes through (controls)', () => {
        const ask = (inst: FakeInstance): { nearFine: number; farCoarse: number; nearNext: number; hole: number } => {
            inst.requests.clear();
            inst.requestFile(0, TIER_SWITCH, 0.9);
            inst.requestFile(9, TIER_SWITCH, 0.001);
            inst.requestFile(1, TIER_PREFETCH, 0.9);
            inst.requestFile(8, TIER_VISIBLE, 0.2);
            return { nearFine: inst.requests.get(0) as number, farCoarse: inst.requests.get(9) as number, nearNext: inst.requests.get(1) as number, hole: inst.requests.get(8) as number };
        };
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const v = new ViewLod(app, cam, params);
        v.install();
        const on = ask(inst);
        expect(on.nearFine).toBeCloseTo(1.9, 9);
        expect(on.farCoarse).toBeCloseTo(1.001, 9);
        expect(on.nearNext).toBeCloseTo(1.9, 9);
        expect(on.hole).toBeCloseTo(2 + 8.2 / 10, 9);
        expect(v.stats().reordered).toBe(4);
        // switched off: the engine's own sums
        v.enabled = false;
        const off = ask(inst);
        expect(off.nearFine).toBeCloseTo(1 + 0.9 / 10, 9);
        expect(off.farCoarse).toBeCloseTo(1 + 9.001 / 10, 9);
        expect(off.nearNext).toBeCloseTo(1.9 / 10, 9);
        expect(off.farCoarse).toBeGreaterThan(off.nearFine);
        v.dispose();
        expect(FakeInstance.prototype.requestFile).toBe(ENGINE_REQUEST);
        // nearFirst off: the frame's priority without the order
        const inst2 = new FakeInstance(NODES);
        const b = fakeApp(inst2);
        const v2 = new ViewLod(b.app, cam, { ...params, nearFirst: false });
        v2.install();
        expect(ask(inst2).farCoarse).toBeCloseTo(1 + 9.001 / 10, 9);
        expect(v2.stats().reordered).toBe(0);
        v2.dispose();
    });

    it('dispose puts the engine\'s own method back, and a second ViewLod can take the wrapper over', () => {
        const orig = FakeInstance.prototype.measureTreeNode;
        const origPrepare = FakeInstance.prototype.prepareDistances;
        const inst = new FakeInstance(NODES);
        const { app } = fakeApp(inst);
        const cam = fakeCamera();
        const a = new ViewLod(app, cam, params);
        a.install();
        expect(FakeInstance.prototype.measureTreeNode).not.toBe(orig);
        expect(FakeInstance.prototype.prepareDistances).not.toBe(origPrepare);
        // (far out by a factor of 4 at the engine's multiplier 3)
        const b = new ViewLod(app, cam, { ...params, farLevels: Math.log(4) / Math.log(3) });
        b.install();
        expect(a.active).toBe(false);
        expect(b.active).toBe(true);
        choose(inst, cam);
        expect((inst.nodeInfos[4] as { worldDistanceSq: number }).worldDistanceSq).toBeCloseTo(10000 * 16, 3);
        a.dispose();
        expect(b.active).toBe(true);
        b.dispose();
        expect(FakeInstance.prototype.measureTreeNode).toBe(orig);
        expect(FakeInstance.prototype.prepareDistances).toBe(origPrepare);
    });
});
