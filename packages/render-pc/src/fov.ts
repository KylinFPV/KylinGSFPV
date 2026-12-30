// Field of view and the fisheye ("little planet") ramp shared by the renderer and the framing UI.
// Pure: no DOM, no engine. Rectilinear up to 120 degrees; from 120 to 135 the rectilinear projection
// fades out into the PlayCanvas fisheye, and from 135 degrees on the fisheye is used at full
// strength (no rectilinear blend left), camera FOV up to 360.

/** Camera horizontal FOV limits, degrees. */
export const FOV_MIN_DEG = 30;
export const FOV_MAX_DEG = 360;
/** Above this FOV the rectilinear projection starts fading into the PlayCanvas fisheye. */
export const FISHEYE_START_DEG = 120;
/** From this FOV on the fisheye strength is 1: pure fisheye, no rectilinear blend (past 180 the perspective matrix inverts). */
export const FISHEYE_FULL_DEG = 135;
/** The little-planet framing: top-down camera at this FOV with full fisheye (full sphere). */
export const LITTLE_PLANET_FOV_DEG = 360;

/** Clamp a FOV request into the supported range (non-finite and missing values fall back to `fallback`). */
export function clampFov(fovDeg: number, fallback = 115): number {
    if (!Number.isFinite(fovDeg)) return clampFov(fallback, 115);
    return Math.min(FOV_MAX_DEG, Math.max(FOV_MIN_DEG, fovDeg));
}

/** PlayCanvas `gsplat.fisheye` / `sky.fisheye` strength (0..1) for a camera FOV, degrees. */
export function fisheyeForFov(fovDeg: number): number {
    if (!(fovDeg > FISHEYE_START_DEG)) return 0;
    return Math.min(1, (fovDeg - FISHEYE_START_DEG) / (FISHEYE_FULL_DEG - FISHEYE_START_DEG));
}

/**
 * Projection-matrix values the PlayCanvas fisheye (engine 2.24.2, `FisheyeProjection.update`) reads
 * for its lens:
 *
 *     r = cornerScale * tan(theta / k) / tan(E / k),  k = kStart * (kMin / kStart) ^ fisheye,
 *     E = min(cameraHalfFov, maxTheta - 0.01).
 *
 * The engine derives E_x and E_y from the projection matrix' p00/p11 and scales x and y separately.
 * Its own perspective matrix makes tan(E_y) = tan(E_x) / aspect, but the shader needs
 * tan(E_y / k) = tan(E_x / k) / aspect to stay circular in pixels; the two only agree at k = 1.
 * For k != 1 the lens is squeezed along one axis, and above 180 degrees p00 flips sign so the
 * engine's E_y collapses onto maxTheta and the picture degenerates. The values returned here keep
 * the lens pixel-isotropic (projMat11 = aspect * projMat00) for every FOV up to 360 and every
 * fisheye strength, with the same k, cornerScale and E_x as the engine.
 */
export interface FisheyeLens {
    /** projection matrix [0] (the engine's half-FOV in x) */
    p00: number;
    /** projection matrix [5] (the engine's half-FOV in y) */
    p11: number;
    /** PlayCanvas fisheye k */
    k: number;
    /** PlayCanvas fisheye corner scale */
    cornerScale: number;
    /** engine's E_x, radians */
    effHalfFovX: number;
    /** engine's E_y, radians (chosen for a pixel-isotropic lens) */
    effHalfFovY: number;
}

/** Lens parameters for a camera FOV (degrees), fisheye strength (0..1) and canvas aspect (width / height). */
export function fisheyeLens(fovDeg: number, fisheye: number, aspect: number): FisheyeLens {
    const t = Math.min(1, Math.max(0, fisheye));
    const kMin = fovDeg / 180 + 0.15;
    const kStart = Math.max(1, fovDeg / 180 + 0.05);
    const k = kStart * Math.pow(kMin / kStart, t);
    const cornerScale = 1 + (Math.SQRT2 - 1) * t;
    const maxTheta = Math.min((k * Math.PI) / 2, 3.13);
    const effHalfFovX = Math.min((fovDeg * Math.PI) / 360, maxTheta - 0.01);
    const a = Math.max(1e-6, aspect);
    // projMat11 = aspect * projMat00  <=>  tan(E_y / k) = tan(E_x / k) / aspect
    const effHalfFovY = k * Math.atan(Math.tan(effHalfFovX / k) / a);
    const p00 = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const p11 = 1 / Math.tan(effHalfFovY);
    return { p00, p11, k, cornerScale, effHalfFovX, effHalfFovY };
}

/**
 * The fisheye lens values the PlayCanvas engine derives at render time from the (already lens-patched)
 * projection matrix (engine 2.24.2 `FisheyeProjection.update`), for projecting other geometry with the
 * same lens: `r = projMat00 * fe_s * v.x` (x, `projMat11` for y), `fe_s = k * tan(theta / k) / r_xy`.
 */
export interface FisheyeProjectionValues {
    enabled: boolean;
    k: number;
    invK: number;
    cornerScale: number;
    projMat00: number;
    projMat11: number;
    maxTheta: number;
}

export function fisheyeProjection(fovDeg: number, strength: number, p00: number, p11: number): FisheyeProjectionValues {
    const t = Math.min(1, Math.max(0, strength));
    if (!(t > 0)) {
        return { enabled: false, k: 1, invK: 1, cornerScale: 1, projMat00: 1, projMat11: 1, maxTheta: Math.PI };
    }
    const kMin = fovDeg / 180 + 0.15;
    const kStart = Math.max(1, fovDeg / 180 + 0.05);
    const k = kStart * Math.pow(kMin / kStart, t);
    const cornerScale = 1 + (Math.SQRT2 - 1) * t;
    const maxTheta = Math.min((k * Math.PI) / 2, 3.13);
    const effHalfFovX = Math.min(Math.atan2(1, p00), maxTheta - 0.01);
    const effHalfFovY = Math.min(Math.atan2(1, p11), maxTheta - 0.01);
    return {
        enabled: true,
        k,
        invK: 1 / k,
        cornerScale,
        projMat00: cornerScale / (k * Math.tan(effHalfFovX / k)),
        projMat11: cornerScale / (k * Math.tan(effHalfFovY / k)),
        maxTheta
    };
}

/** Camera space to normalized device coordinates, matching the object vertex shaders. */
export function projectFisheye(x: number, y: number, z: number, lens: FisheyeProjectionValues): { x: number; y: number } | null {
    const r = Math.hypot(x, y);
    const theta = Math.atan2(r, -z);
    if (theta > lens.maxTheta - 0.01 || r * r + z * z < 0.0001) return null;
    const scale = r > 1e-4 ? lens.k * Math.tan(theta * lens.invK) / r : z < 0 ? -1 / z : 0;
    return { x: x * scale * lens.projMat00, y: y * scale * lens.projMat11 };
}
