import { describe, expect, it } from 'vitest';
import { FISHEYE_FULL_DEG, FISHEYE_START_DEG, FOV_MAX_DEG, FOV_MIN_DEG, LITTLE_PLANET_FOV_DEG, clampFov, fisheyeForFov, fisheyeLens, fisheyeProjection } from '../src/fov';

/** The engine's fisheye scale for a lens (FisheyeProjection.update): r ~ cs * tan(theta / k) / tan(E / k). */
const engineScale = (lens: ReturnType<typeof fisheyeLens>): { x: number; y: number } => ({
    x: lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovX / lens.k)),
    y: lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovY / lens.k))
});

/** Half angular field at the horizontal screen edge, radians. */
const halfFovAtEdge = (lens: ReturnType<typeof fisheyeLens>): number => lens.k * Math.atan(Math.tan(lens.effHalfFovX / lens.k) / lens.cornerScale);

describe('field of view and fisheye ramp', () => {
    it('keeps the rectilinear lens up to 120, fades to fisheye at 135 and stays pure fisheye above', () => {
        expect(fisheyeForFov(30)).toBe(0);
        expect(fisheyeForFov(115)).toBe(0);
        expect(fisheyeForFov(FISHEYE_START_DEG)).toBe(0);
        expect(fisheyeForFov(127.5)).toBeCloseTo(0.5, 6);
        expect(fisheyeForFov(150)).toBe(1);
        expect(fisheyeForFov(FISHEYE_FULL_DEG)).toBe(1);
        expect(fisheyeForFov(FOV_MAX_DEG)).toBe(1);
        expect(fisheyeForFov(LITTLE_PLANET_FOV_DEG)).toBe(1);
    });

    it('clamps the slider range and falls back on non-finite input', () => {
        expect(clampFov(FOV_MIN_DEG - 100)).toBe(FOV_MIN_DEG);
        expect(clampFov(FOV_MAX_DEG + 100)).toBe(FOV_MAX_DEG);
        expect(clampFov(Number.NaN)).toBe(115);
        expect(clampFov(LITTLE_PLANET_FOV_DEG)).toBe(LITTLE_PLANET_FOV_DEG);
        expect(LITTLE_PLANET_FOV_DEG).toBe(360);
    });

    it('keeps the fisheye lens circular in pixels (projMat11 = aspect * projMat00) at every FOV and strength', () => {
        for (const aspect of [16 / 9, 4 / 3, 1, 9 / 16]) {
            for (const fov of [121, 127.5, 135, 150, 170, 180, 200, 240, 300, 320, 340, 358, 360]) {
                const lens = fisheyeLens(fov, fisheyeForFov(fov), aspect);
                const s = engineScale(lens);
                expect(Number.isFinite(lens.p00)).toBe(true);
                expect(Number.isFinite(lens.p11)).toBe(true);
                expect(Number.isFinite(s.x)).toBe(true);
                expect(Number.isFinite(s.y)).toBe(true);
                expect(s.y / s.x).toBeCloseTo(aspect, 3);
            }
        }
    });

    it('matches the plain perspective projection as the fisheye strength goes to zero', () => {
        const aspect = 16 / 9;
        const lens = fisheyeLens(FISHEYE_START_DEG, 0, aspect);
        expect(lens.p11 / lens.p00).toBeCloseTo(aspect, 6);
        expect(lens.k).toBe(1);
        expect(lens.cornerScale).toBe(1);
    });

    it('grows the visible angular field monotonically from 135 to 358 degrees and keeps 360 the full-sphere view', () => {
        let prev = 0;
        for (let fov = 135; fov <= 358; fov += 1) {
            const h = halfFovAtEdge(fisheyeLens(fov, 1, 16 / 9));
            expect(h).toBeGreaterThan(prev);
            prev = h;
        }
        const h358 = halfFovAtEdge(fisheyeLens(358, 1, 16 / 9));
        const h360 = halfFovAtEdge(fisheyeLens(360, 1, 16 / 9));
        expect(Math.abs(h360 - h358)).toBeLessThan((1 * Math.PI) / 180);
        // at 360 the horizontal edge is within a few degrees of the antipode (180 degrees)
        expect(h360).toBeGreaterThan((172 * Math.PI) / 180);
    });

    it('derives engine FisheyeProjection values matching the pixel-isotropic lens (objects share the splat lens)', () => {
        for (const aspect of [16 / 9, 4 / 3, 1]) {
            for (const fov of [121, 127.5, 135, 150, 180, 240, 300, 320, 340, 358]) {
                const t = fisheyeForFov(fov);
                const lens = fisheyeLens(fov, t, aspect);
                const fp = fisheyeProjection(fov, t, lens.p00, lens.p11);
                expect(fp.enabled).toBe(true);
                expect(fp.k).toBeCloseTo(lens.k, 9);
                expect(fp.invK).toBeCloseTo(1 / lens.k, 9);
                expect(fp.projMat00).toBeCloseTo(lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovX / lens.k)), 6);
                expect(fp.projMat11).toBeCloseTo(lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovY / lens.k)), 6);
                // pixel isotropic: projMat11 = aspect * projMat00 (ndc_y = aspect * ndc_x for a circle on screen)
                expect(fp.projMat11 / fp.projMat00).toBeCloseTo(aspect, 3);
            }
        }
        expect(fisheyeProjection(115, 0, 0.64, 1.13).enabled).toBe(false);
    });

    it('derives engine FisheyeProjection values matching the pixel-isotropic lens (objects share the splat lens)', () => {
        for (const aspect of [16 / 9, 4 / 3, 1]) {
            for (const fov of [121, 127.5, 135, 150, 180, 240, 300, 320, 340, 358]) {
                const t = fisheyeForFov(fov);
                const lens = fisheyeLens(fov, t, aspect);
                const fp = fisheyeProjection(fov, t, lens.p00, lens.p11);
                expect(fp.enabled).toBe(true);
                expect(fp.k).toBeCloseTo(lens.k, 9);
                expect(fp.invK).toBeCloseTo(1 / lens.k, 9);
                expect(fp.projMat00).toBeCloseTo(lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovX / lens.k)), 6);
                expect(fp.projMat11).toBeCloseTo(lens.cornerScale / (lens.k * Math.tan(lens.effHalfFovY / lens.k)), 6);
                // pixel isotropic: projMat11 = aspect * projMat00 (ndc_y = aspect * ndc_x for a circle on screen)
                expect(fp.projMat11 / fp.projMat00).toBeCloseTo(aspect, 3);
            }
        }
        expect(fisheyeProjection(115, 0, 0.64, 1.13).enabled).toBe(false);
    });
});
