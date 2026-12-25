import { afterEach, expect, it, vi } from 'vitest';
import { SceneIntro, sceneIntroCameraAngles } from '../../../packages/render-pc/src/scene-intro';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
    const splat = {
        unified: true, enabled: true,
        customAabb: { center: { x: 0, y: 0, z: 0 }, halfExtents: { x: 4, y: 2, z: 6 } },
        setParameter: vi.fn(), setWorkBufferModifier: vi.fn(), deleteParameter: vi.fn()
    };
    const entity = {
        enabled: true, gsplat: splat,
        getWorldTransform: () => ({ transformPoint: (p: { x: number; y: number; z: number }) => ({ ...p }), getScale: () => ({ x: 1, y: 1, z: 1 }) })
    } as unknown as Parameters<SceneIntro['prepare']>[0];
    const camera = { right: { x: 1, y: 0, z: 0 } } as unknown as Parameters<SceneIntro['prepare']>[1];
    return { splat, entity, camera };
}

it('plays the full normalized reveal over ten seconds and cleans up at completion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const intro = new SceneIntro();
    const { splat, entity, camera } = fixture();
    intro.prepare(entity, camera);
    expect(intro.progress).toBe(0);
    intro.play();
    intro.tick(1000);
    intro.tick(6000);
    expect(intro.progress).toBeCloseTo(0.5);
    expect(intro.cameraProgress).toBeCloseTo(0.5);
    intro.tick(10999);
    expect(intro.isPlaying).toBe(true);
    expect(intro.progress).toBeGreaterThan(0.99);
    intro.tick(11000);
    expect(intro.isPlaying).toBe(false);
    expect(intro.progress).toBeNull();
    expect(splat.setWorkBufferModifier).toHaveBeenLastCalledWith(null);
    expect(splat.deleteParameter).toHaveBeenCalledWith('uKylinReveal');
});

it('skips reveal when reduced motion is enabled', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const intro = new SceneIntro();
    const { splat, entity, camera } = fixture();
    intro.prepare(entity, camera);
    intro.play();
    expect(intro.isPlaying).toBe(false);
    expect(splat.setWorkBufferModifier).not.toHaveBeenCalled();
});


it('makes one continuous eased 55.4-degree yaw sweep at 75% prior average travel and raises pitch from -20 to +10', () => {
    const begin = sceneIntroCameraAngles(0), end = sceneIntroCameraAngles(1);
    expect(begin.yaw).toBeCloseTo(-55.4); expect(end.yaw).toBeCloseTo(0);
    expect(begin.pitch).toBeCloseTo(-20); expect(end.pitch).toBeCloseTo(10);
    const formerYaw = (t: number) => -24*Math.sin(2*Math.PI*t)*Math.sin(Math.PI*t);
    let priorTravel = 0, prev = formerYaw(0);
    for(let i=1;i<=1000;i++) {const y=formerYaw(i/1000);priorTravel+=Math.abs(y-prev);prev=y;}
    expect((end.yaw-begin.yaw)/priorTravel).toBeCloseTo(0.75,2);
    for(let i=1;i<=100;i++) {
        const before=sceneIntroCameraAngles((i-1)/100), after=sceneIntroCameraAngles(i/100);
        expect(after.yaw).toBeGreaterThanOrEqual(before.yaw);
        expect(after.pitch).toBeGreaterThanOrEqual(before.pitch);
    }
    expect(sceneIntroCameraAngles(0.0001).yaw-begin.yaw).toBeLessThan(0.001);
    expect(end.yaw-sceneIntroCameraAngles(0.9999).yaw).toBeLessThan(0.001);
});

it('fixes the scan direction at opening even when the viewer changes camera orientation', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const intro = new SceneIntro();
    const { entity, camera } = fixture();
    intro.prepare(entity, camera);
    expect(intro.direction).toEqual([1, 0, 0]);
    (camera.right as unknown as { x: number; z: number }).x = 0;
    (camera.right as unknown as { x: number; z: number }).z = 1;
    intro.play();
    intro.tick(0);
    intro.tick(4000);
    expect(intro.direction).toEqual([1, 0, 0]);
    expect(intro.isPlaying).toBe(true);
});
