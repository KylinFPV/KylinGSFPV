// Shared original horizontal ground-plane Gaussian reveal, matching KylinGSstage's visual profile.
// Works in the actual unified work buffer and never translates or rotates splat centers.
import { Vec3 } from 'playcanvas';
import type { Entity, GSplatComponent } from 'playcanvas';
import { INTRO_NOISE_GLSL, INTRO_NOISE_WGSL } from './intro-noise';

const INTRO_MS = 10000;
// Scale signed distance for the blue core, trailing glow and point-to-splat blend together.
// Extend both ends so even arrivals at 0 and 1 start as points and finish fully restored.
const BAND_WIDTH = 2.0;
const BAND_MARGIN = (0.08 * BAND_WIDTH).toFixed(4);
const BAND_INVERSE = (1 / BAND_WIDTH).toFixed(6);

/** One-way cinematic yaw, 75% of the previous total angular travel (55.4 degrees / 10s).
 * Absolute horizon-relative pitch rises from -20 to +10 degrees. Start/end velocity is zero. */
export function sceneIntroCameraAngles(t: number): { yaw: number; pitch: number } {
    const u = Math.max(0, Math.min(1, t));
    const eased = u * u * (3 - 2 * u);
    return { yaw: -55.4 * (1 - eased), pitch: -20 + 30 * eased };
}
// Fine natural-color star cloud is visible from the first frame. A horizontal XZ wave
// restores true shape, opacity and color, independent of elevation.
const MODIFIER = {
  glsl: `
uniform float uKylinReveal;
uniform vec3 uKylinRevealCenter;
uniform float uKylinRevealRadius;
uniform vec3 uKylinRevealDirection;
${INTRO_NOISE_GLSL}
float kylinSeed(vec3 center) {
    vec3 p = fract((center - uKylinRevealCenter) / max(uKylinRevealRadius, 0.0001) * vec3(18743.31, 13217.19, 23929.71));
    p += dot(p, p.yzx + vec3(19.19));
    return fract((p.x + p.y) * p.z);
}
float kylinArrival(vec3 center, float seed) {
    vec2 p = (center - uKylinRevealCenter).xz / max(uKylinRevealRadius, 0.0001);
    vec2 dir = uKylinRevealDirection.xz;
    float along = dot(p, dir);
    float across = dot(p, vec2(-dir.y,dir.x));
    float height = (center.y-uKylinRevealCenter.y)/max(uKylinRevealRadius,0.0001);
    // A small zero-mean surface ripple makes a vertical wall edge irregular too.
    // There is no elevation term in the directional sweep; arrival is still driven by XZ.
    float rough = kylinNoise2(vec2(across*2.0+height*3.2,along*1.2+height*0.7)+vec2(2.8,9.6))-0.5;
    float warp = 0.82 * (kylinOrganicFront(vec2(across,along))-0.5) + 0.24 * rough;
    float d = clamp(0.5 + 0.5 * along + warp, 0.0, 1.0);
    return 0.92 * d + 0.08 * seed;
}
float kylinBandDistance(float a) {
    return (mix(-${BAND_MARGIN}, 1.0 + ${BAND_MARGIN}, uKylinReveal) - a) * ${BAND_INVERSE};
}
float kylinReveal(float a) {
    return smoothstep(-0.050, 0.075, kylinBandDistance(a));
}
float kylinEdge(float a) {
    return 1.0 - smoothstep(0.006, 0.024, abs(kylinBandDistance(a)));
}
float kylinTrail(float a) {
    float age = kylinBandDistance(a);
    return smoothstep(0.006, 0.025, age) * (1.0 - smoothstep(0.035, 0.075, age));
}
float kylinDust(float seed) {
    return 1.0 - smoothstep(0.09, 0.22, seed);
}
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
    float seed = kylinSeed(originalCenter);
    float arrival = kylinArrival(originalCenter, seed);
    float t = kylinReveal(arrival);
    float dust = kylinDust(seed);
    float size = min(max(max(scale.x, scale.y), scale.z) * mix(0.055, 0.10, dust), uKylinRevealRadius * 0.00065);
    float glow = kylinEdge(arrival);
    vec3 star = vec3(size * (1.0 + 2.0 * glow * smoothstep(0.6, 0.95, seed)));
    scale = mix(star, scale, smoothstep(0.0, 1.0, t));
}
void modifySplatColor(vec3 center, inout vec4 color) {
    float seed = kylinSeed(center);
    float arrival = kylinArrival(center, seed);
    float t = kylinReveal(arrival);
    float dust = kylinDust(seed);
    float core = kylinEdge(arrival);
    float trail = kylinTrail(arrival);
    float pulse = 0.82 + 0.18 * sin(seed * 43.0 + uKylinReveal * 29.0);
    float sparkle = core * (0.32 + 0.68 * smoothstep(0.25,0.87,seed)) * pulse;
    float finalT = smoothstep(0.0, 1.0, t);
    vec3 star = mix(color.rgb, vec3(0.84, 0.88, 0.90), 0.18 * dust);
    color.a = mix(mix(0.26, 0.62, dust), color.a, finalT);
    color.a = mix(color.a, 1.0, sparkle * 0.72);
    vec3 natural = mix(star, color.rgb, finalT);
    vec3 halo = mix(natural, vec3(0.05, 0.52, 0.88), trail * (0.07 + 0.20 * seed));
    color.rgb = mix(halo, vec3(0.38, 0.94, 1.0), sparkle * 0.92);
}`,
  wgsl: `
uniform uKylinReveal: f32;
uniform uKylinRevealCenter: vec3f;
uniform uKylinRevealRadius: f32;
uniform uKylinRevealDirection: vec3f;
${INTRO_NOISE_WGSL}
fn kylinSeed(center: vec3f) -> f32 {
    var p = fract((center - uniform.uKylinRevealCenter) / max(uniform.uKylinRevealRadius, 0.0001) * vec3f(18743.31, 13217.19, 23929.71));
    p = p + vec3f(dot(p, p.yzx + vec3f(19.19)));
    return fract((p.x + p.y) * p.z);
}
fn kylinArrival(center: vec3f, seed: f32) -> f32 {
    let p = (center - uniform.uKylinRevealCenter).xz / max(uniform.uKylinRevealRadius, 0.0001);
    let dir = uniform.uKylinRevealDirection.xz;
    let along = dot(p, dir);
    let across = dot(p, vec2f(-dir.y,dir.x));
    let height = (center.y-uniform.uKylinRevealCenter.y)/max(uniform.uKylinRevealRadius,0.0001);
    // A small zero-mean surface ripple makes a vertical wall edge irregular too.
    // There is no elevation term in the directional sweep; arrival is still driven by XZ.
    let rough = kylinNoise2(vec2f(across*2.0+height*3.2,along*1.2+height*0.7)+vec2f(2.8,9.6))-0.5;
    let warp = 0.82 * (kylinOrganicFront(vec2f(across,along))-0.5) + 0.24 * rough;
    let d = clamp(0.5 + 0.5 * along + warp, 0.0, 1.0);
    return 0.92 * d + 0.08 * seed;
}
fn kylinBandDistance(a: f32) -> f32 {
    return (mix(-${BAND_MARGIN}, 1.0 + ${BAND_MARGIN}, uniform.uKylinReveal) - a) * ${BAND_INVERSE};
}
fn kylinReveal(a: f32) -> f32 {
    return smoothstep(-0.050, 0.075, kylinBandDistance(a));
}
fn kylinEdge(a: f32) -> f32 {
    return 1.0 - smoothstep(0.006, 0.024, abs(kylinBandDistance(a)));
}
fn kylinTrail(a: f32) -> f32 {
    let age = kylinBandDistance(a);
    return smoothstep(0.006, 0.025, age) * (1.0 - smoothstep(0.035, 0.075, age));
}
fn kylinDust(seed: f32) -> f32 {
    return 1.0 - smoothstep(0.09, 0.22, seed);
}
fn modifySplatCenter(center: ptr<function, vec3f>) {}
fn modifySplatRotationScale(originalCenter: vec3f, modifiedCenter: vec3f, rotation: ptr<function, vec4f>, scale: ptr<function, vec3f>) {
    let seed = kylinSeed(originalCenter);
    let arrival = kylinArrival(originalCenter, seed);
    let t = kylinReveal(arrival);
    let dust = kylinDust(seed);
    let size = min(max(max((*scale).x, (*scale).y), (*scale).z) * mix(0.055, 0.10, dust), uniform.uKylinRevealRadius * 0.00065);
    let glow = kylinEdge(arrival);
    let star = vec3f(size * (1.0 + 2.0 * glow * smoothstep(0.6, 0.95, seed)));
    *scale = mix(star, *scale, smoothstep(0.0, 1.0, t));
}
fn modifySplatColor(center: vec3f, color: ptr<function, vec4f>) {
    let seed = kylinSeed(center);
    let arrival = kylinArrival(center, seed);
    let t = kylinReveal(arrival);
    let dust = kylinDust(seed);
    let core = kylinEdge(arrival);
    let trail = kylinTrail(arrival);
    let pulse = 0.82 + 0.18 * sin(seed * 43.0 + uniform.uKylinReveal * 29.0);
    let sparkle = core * (0.32 + 0.68 * smoothstep(0.25,0.87,seed)) * pulse;
    let finalT = smoothstep(0.0, 1.0, t);
    let star = mix((*color).rgb, vec3f(0.84, 0.88, 0.90), 0.18 * dust);
    let alpha = mix(mix(0.26, 0.62, dust), (*color).a, finalT);
    let natural = mix(star, (*color).rgb, finalT);
    let halo = mix(natural, vec3f(0.05, 0.52, 0.88), trail * (0.07 + 0.20 * seed));
    *color = vec4f(mix(halo, vec3f(0.38,0.94,1.0), sparkle * 0.92), mix(alpha, 1.0, sparkle * 0.72));
}`,
};

/** A temporary modifier of the current scan, independent of the camera and physics. */
export class SceneIntro {
    private component: GSplatComponent | null = null;
    private playing = false;
    private startedAt: number | null = null;
    private value: number | null = null;
    private linear: number | null = null;
    direction = [0, 0, 1];

    /** Prepare while the loading panel is still opaque, only after the normal first-view wait. */
    prepare(entity: Entity | null, camera: Entity): void {
        this.stop();
        if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
        const splat = entity?.gsplat as GSplatComponent | undefined;
        if (!entity || !splat?.unified || !splat.enabled || !entity.enabled) return;
        const bounds = splat.customAabb;
        if (!bounds) return;
        const matrix = entity.getWorldTransform();
        const center = matrix.transformPoint(bounds.center);
        const scale = matrix.getScale();
        let radius = Math.hypot(bounds.halfExtents.x, bounds.halfExtents.z) * Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
        // Anchor the wave across the opening view in world XZ, not along camera depth.
        // The sampled direction is fixed for the full reveal, even if the user flies away.
        const dir = camera.right;
        const horizontal = Math.hypot(dir.x, dir.z);
        const direction = horizontal > 0.001 ? [dir.x / horizontal, 0, dir.z / horizontal] : [0, 0, 1];
        this.direction = direction;
        // A few outlying sky splats can make the AABB enormous; robust horizontal quantiles
        // of available Gaussian centres keep the scan wave on actual visible scene content.
        const centers = (splat as unknown as { resource?: { centers?: Float32Array | null } }).resource?.centers;
        if (centers && centers.length >= 9) {
            const sample: number[] = [];
            const n = Math.floor(centers.length / 3), step = Math.max(1, Math.floor(n / 8192));
            const point = new Vec3();
            for (let i = 0; i < n; i += step) {
                point.set(centers[3*i], centers[3*i+1], centers[3*i+2]);
                matrix.transformPoint(point, point);
                const d = (point.x-center.x)*direction[0] + (point.z-center.z)*direction[2];
                if (Number.isFinite(d)) sample.push(d);
            }
            sample.sort((a,b) => a-b);
            const lo = sample[Math.floor(sample.length*0.08)], hi = sample[Math.min(sample.length-1, Math.floor(sample.length*0.92))];
            if (Number.isFinite(lo) && Number.isFinite(hi) && hi-lo > 0.0002) {
                const mid = (lo + hi) * 0.5;
                center.x += mid*direction[0]; center.z += mid*direction[2];
                radius = (hi-lo)*0.5;
            }
        }
        if (![center.x, center.y, center.z, radius].every(Number.isFinite) || radius < 0.0001) return;
        this.component = splat;
        try {
            splat.setParameter('uKylinRevealCenter', [center.x, center.y, center.z]);
            splat.setParameter('uKylinRevealRadius', radius);
            splat.setParameter('uKylinRevealDirection', direction);
            splat.setParameter('uKylinReveal', 0);
            splat.setWorkBufferModifier(MODIFIER);
            this.value = 0;
            this.linear = 0;
        } catch (err) {
            console.warn('Scene intro unavailable:', err);
            this.stop();
        }
    }

    play(): void {
        if (this.component && !this.playing) {
            this.playing = true;
            this.startedAt = null;
        }
    }

    /** Updated by the existing engine frame loop, not a second independently scheduled renderer. */
    tick(now: number): void {
        const splat = this.component;
        if (!splat || !this.playing) return;
        if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { this.stop(); return; }
        this.startedAt ??= now;
        const linear = Math.min(1, Math.max(0, (now - this.startedAt) / INTRO_MS));
        if (linear >= 1) { this.stop(); return; }
        this.linear = linear;
        // Smooth travel of the reveal front; splat positions stay unchanged.
        // Gentle acceleration/deceleration without a stationary opening or ending.
        const t = linear - 0.035 * Math.sin(2 * Math.PI * linear);
        if (Math.abs(t - (this.value ?? 0)) < 0.0001) return;
        try {
            splat.setParameter('uKylinReveal', t);
            this.value = t;
        } catch (err) {
            console.warn('Scene intro stopped:', err);
            this.stop();
        }
    }

    /** Unloading, cancelling, reduced motion, or animation completion all restore normal drawing. */
    stop(): void {
        const splat = this.component;
        this.component = null;
        this.playing = false;
        this.startedAt = null;
        this.value = null;
        this.linear = null;
        if (!splat) return;
        try {
            splat.setWorkBufferModifier(null);
            splat.deleteParameter('uKylinReveal');
            splat.deleteParameter('uKylinRevealCenter');
            splat.deleteParameter('uKylinRevealRadius');
            splat.deleteParameter('uKylinRevealDirection');
        } catch (err) {
            console.warn('Scene intro cleanup:', err);
        }
    }

    get progress(): number | null { return this.value; }
    get cameraProgress(): number | null { return this.linear; }
    get isPlaying(): boolean { return this.playing && this.component !== null; }
}
