import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppBase, AppOptions, BLEND_NONE, BLEND_NORMAL, CameraComponentSystem, CULLFACE_BACK, CULLFACE_FRONT, CULLFACE_NONE, Entity, NullGraphicsDevice, RenderComponentSystem } from 'playcanvas';
import { SceneObjects } from '../src/scene-objects';
import { fisheyeForFov, fisheyeLens } from '../src/fov';

let app: AppBase;
let camera: Entity;
let objects: SceneObjects;

beforeEach(() => {
    const canvas = {
        width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        addEventListener() {}, removeEventListener() {}
    } as unknown as HTMLCanvasElement;
    app = new AppBase(canvas);
    const options = new AppOptions();
    options.graphicsDevice = new NullGraphicsDevice(canvas, {});
    options.componentSystems = [CameraComponentSystem, RenderComponentSystem];
    app.init(options);
    camera = new Entity('camera', app);
    camera.addComponent('camera', { nearClip: 0.01, horizontalFov: true });
    app.root.addChild(camera);
    objects = new SceneObjects(app, camera);
});

afterEach(() => { objects.destroy(); app.destroy(); });

it('switches shader when leaving or returning to opaque, keeping intermediate alpha values', () => {
    const rec = objects.add({ type: 'box' });
    const { material, entity } = rec.parts[0];
    const clear = vi.spyOn(material, 'clearVariants');
    expect(entity.render!.meshInstances[0].drawBucket).toBeLessThan(127);
    for (const opacity of [0.95, 0.5, 0.25, 0]) {
        objects.update(rec.id, { opacity });
        expect(material.opacity).toBe(opacity);
        expect(material.blendType).toBe(BLEND_NORMAL);
        expect(material.depthWrite).toBe(false);
    }
    expect(clear).toHaveBeenCalled();
    clear.mockClear();
    objects.update(rec.id, { opacity: 1 });
    expect(clear).toHaveBeenCalled();
    expect(material.blendType).toBe(BLEND_NONE);
    expect(material.depthWrite).toBe(true);
});

it('shows the inside of opaque objects and blends only one side of transparent shells', () => {
    const rec = objects.add({ type: 'box', position: [0, 0, -1], scale: [2, 1, 1] });
    const mat = rec.parts[0].material;
    expect(mat.cull).toBe(CULLFACE_NONE);
    objects.update(rec.id, { opacity: 0.5 });
    for (const [z, cull] of [[0, CULLFACE_BACK], [-0.495, CULLFACE_FRONT], [-1, CULLFACE_FRONT], [-2, CULLFACE_BACK]]) {
        camera.setPosition(0, 0, z);
        objects.syncFisheye(0, camera.camera!);
        expect(mat.cull).toBe(cull);
    }
});

it('projects the picked ray back to the handle at wide angles and restores perspective culling', () => {
    const comp = camera.camera!;
    const mesh = objects.add({ type: 'sphere' }).parts[0].entity.render!.meshInstances[0];
    objects.setSceneTransform(2, [1, 2, 3]);
    for (const fov of [121, 160, 180, 210, 360]) {
        const strength = fisheyeForFov(fov);
        const lens = fisheyeLens(fov, strength, 4 / 3);
        comp.fov = fov;
        comp.projectionMatrix.data[0] = lens.p00;
        comp.projectionMatrix.data[5] = lens.p11;
        objects.syncFisheye(strength, comp);
        expect(mesh.cull).toBe(false);
        for (const [x, y] of [[0.5, 0.5], [0.77, 0.4], [0.35, 0.72]]) {
            const { origin, dir } = objects.rayRaw(x, y)!;
            const p = origin.add(dir);
            const screen = objects.projectRaw(p.x, p.y, p.z)!;
            expect(screen.x).toBeCloseTo(800 * x, 3);
            expect(screen.y).toBeCloseTo(600 * y, 3);
            expect(screen.ahead).toBeGreaterThan(0);
        }
    }
    objects.syncFisheye(0, comp);
    expect(mesh.cull).toBe(true);
});
