// Temporary native panoramic Matrix star grid. No skybox texture or scene state is replaced.
import { ShaderChunks, SHADERLANGUAGE_GLSL, SHADERLANGUAGE_WGSL } from 'playcanvas';
import type { GraphicsDevice, Material, Scene } from 'playcanvas';
import { INTRO_NOISE_GLSL, INTRO_NOISE_WGSL } from './intro-noise';

const glslUniforms = `
#ifdef KYLIN_SKY_INTRO
uniform float uKylinSkyReveal;
uniform vec3 uKylinSkyDirection;
${INTRO_NOISE_GLSL}
#endif
`;
const wgslUniforms = `
#ifdef KYLIN_SKY_INTRO
uniform uKylinSkyReveal: f32;
uniform uKylinSkyDirection: vec3f;
${INTRO_NOISE_WGSL}
#endif
`;
const glsl = `
#ifdef KYLIN_SKY_INTRO
    vec3 ray = normalize(dir);
    vec2 grid = vec2(atan(ray.z, ray.x) * 23.56, asin(clamp(ray.y,-1.0,1.0)) * 23.56);
    vec2 cell = abs(fract(grid + 0.5) - 0.5);
    float lineDist = min(cell.x, cell.y);
    float gridLine = 1.0 - smoothstep(0.008, 0.022, lineDist);
    float star = 1.0 - smoothstep(0.012, 0.048, length(cell));
    float seed = fract(sin(dot(floor(grid + 0.5), vec2(12.9898,78.233))) * 43758.5453);
    vec3 digital = vec3(0.005,0.010,0.014) + vec3(0.006,0.042,0.052) * gridLine + vec3(0.10,0.26,0.34) * star * (0.4 + 0.6*seed);
    vec2 sweep = normalize(ray.xz + vec2(0.00001));
    vec2 sd = uKylinSkyDirection.xz;
    float along = dot(sweep, sd);
    float across = dot(sweep, vec2(-sd.y,sd.x));
    // Broad, irregular vertical lobes are perceptible in the sky; no flat vertical cut.
    float warp = 0.90*(kylinOrganicFront(vec2(ray.y*2.0+0.35*across, across*1.4+0.25*along))-0.5);
    float d = clamp(0.5+0.5*along+warp, 0.0, 1.0);
    float front = mix(-0.16,1.16,uKylinSkyReveal);
    float w = smoothstep(d - 0.10, d + 0.12, front);
    float glow = 1.0-smoothstep(0.010,0.042,abs(front-d));
    gl_FragColor.rgb = mix(digital, gl_FragColor.rgb, w) + vec3(0.02,0.10,0.16)*gridLine*glow;
#endif
`;
const wgsl = `
#ifdef KYLIN_SKY_INTRO
    let ray = normalize(dir);
    let grid = vec2f(atan2(ray.z, ray.x) * 23.56, asin(clamp(ray.y,-1.0,1.0)) * 23.56);
    let cell = abs(fract(grid + vec2f(0.5)) - vec2f(0.5));
    let lineDist = min(cell.x, cell.y);
    let gridLine = 1.0 - smoothstep(0.008, 0.022, lineDist);
    let star = 1.0 - smoothstep(0.012, 0.048, length(cell));
    let seed = fract(sin(dot(floor(grid + vec2f(0.5)), vec2f(12.9898,78.233))) * 43758.5453);
    let digital = vec3f(0.005,0.010,0.014) + vec3f(0.006,0.042,0.052) * gridLine + vec3f(0.10,0.26,0.34) * star * (0.4 + 0.6*seed);
    let sweep = normalize(ray.xz + vec2f(0.00001));
    let sd = uniform.uKylinSkyDirection.xz;
    let along = dot(sweep, sd);
    let across = dot(sweep, vec2f(-sd.y,sd.x));
    let warp = 0.90*(kylinOrganicFront(vec2f(ray.y*2.0+0.35*across, across*1.4+0.25*along))-0.5);
    let d = clamp(0.5+0.5*along+warp, 0.0, 1.0);
    let front = mix(-0.16,1.16,uniform.uKylinSkyReveal);
    let w = smoothstep(d - 0.10, d + 0.12, front);
    let glow = 1.0-smoothstep(0.010,0.042,abs(front-d));
    output.color = vec4f(mix(digital, output.color.rgb, w) + vec3f(0.02,0.10,0.16)*gridLine*glow, output.color.a);
#endif
`;

export function installSkyIntroChunks(device: GraphicsDevice): void {
    for (const [language, marker, anchor, uniforms, code] of [
        [SHADERLANGUAGE_GLSL, 'void main(void) {', 'gl_FragColor = vec4(gammaCorrectOutput(toneMap(processEnvironment(linear))), 1.0);', glslUniforms, glsl],
        [SHADERLANGUAGE_WGSL, '@fragment', 'output.color = vec4f(gammaCorrectOutput(toneMap(processEnvironment(linear))), 1.0);', wgslUniforms, wgsl]
    ]) {
        const chunks = ShaderChunks.get(device, language) as unknown as { get(name: string): string | undefined; set(name: string, code: string): void };
        const src = chunks.get('skyboxPS');
        if (!src || src.includes('KYLIN_SKY_INTRO')) continue;
        if (!src.includes(marker) || !src.includes(anchor)) { console.warn('Sky intro unavailable: unexpected shader chunk'); continue; }
        chunks.set('skyboxPS', src.replace(marker, uniforms + marker).replace(anchor, anchor + code));
    }
}

/** Sky material may be rebuilt while loading; always use its current instance. */
export class SkyIntro {
    private material: Material | null = null;
    update(scene: Scene, progress: number | null, direction: number[]): void {
        if (progress === null) { this.stop(); return; }
        const material = scene.sky.skyMesh?.meshInstance?.material;
        if (!material) return;
        if (material !== this.material) {
            this.stop();
            this.material = material;
            material.setParameter('uKylinSkyReveal', progress);
            // Sky sampling flips X; align the world-facing wave to that same coordinate.
            material.setParameter('uKylinSkyDirection', [-direction[0], 0, direction[2]]);
            material.setDefine('KYLIN_SKY_INTRO', true);
            material.update();
        } else material.setParameter('uKylinSkyReveal', progress);
    }
    stop(): void {
        const material = this.material;
        this.material = null;
        if (!material) return;
        material.setDefine('KYLIN_SKY_INTRO', false);
        material.deleteParameter('uKylinSkyReveal');
        material.deleteParameter('uKylinSkyDirection');
        material.update();
    }
}
