// Equirectangular skybox pictures (Radiance .hdr, WebP, PNG, JPEG) to a PlayCanvas cubemap and the
// scene's skybox. Uses the public engine API only: Texture + EnvLighting.generateSkyboxCubemap
// (reprojectTexture). The skybox shader decodes the resulting RGBP cubemap and follows
// `scene.sky.fisheye` for the wide-FOV little-planet view.
import {
    ADDRESS_CLAMP_TO_EDGE, ADDRESS_REPEAT, EnvLighting, FILTER_LINEAR, FILTER_NEAREST,
    PIXELFORMAT_RGBA8, TEXTUREPROJECTION_EQUIRECT, TEXTURETYPE_RGBE, Texture
} from 'playcanvas';
import type { GraphicsDevice } from 'playcanvas';

export class SkyboxError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SkyboxError';
    }
}

interface HdrImage {
    width: number;
    height: number;
    /** RGBA8, Radiance RGBE; rows top-to-bottom (the engine's -Y orientation) */
    pixels: Uint8Array;
}

/** Decode a Radiance RGBE (.hdr) file (flat or new-style RLE scanlines). */
export function parseHdr(bytes: Uint8Array): HdrImage {
    let p = 0;
    const readLine = (): string => {
        const start = p;
        while (p < bytes.length && bytes[p] !== 10) p++;
        const line = new TextDecoder('latin1').decode(bytes.subarray(start, p));
        if (p < bytes.length) p++;
        return line.replace(/\r$/, '');
    };
    const magic = readLine();
    if (!magic.startsWith('#?RADIANCE') && !magic.startsWith('#?RGBE')) throw new SkyboxError('not a Radiance HDR file');
    let format = '';
    for (let guard = 0; guard < 256; guard++) {
        const line = readLine();
        if (line === '') break;
        if (line.startsWith('FORMAT=')) format = line.slice(7).trim();
        if (p >= bytes.length) throw new SkyboxError('truncated HDR header');
    }
    if (format && format !== '32-bit_rle_rgbe') throw new SkyboxError(`unsupported HDR format: ${format}`);
    const res = readLine().split(/\s+/);
    if (res.length !== 4 || (res[0] !== '-Y' && res[0] !== '+Y') || (res[2] !== '+X' && res[2] !== '-X')) {
        throw new SkyboxError('unsupported HDR orientation');
    }
    const height = parseInt(res[1]!, 10);
    const width = parseInt(res[3]!, 10);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 8192)) throw new SkyboxError('bad HDR dimensions');
    const pixels = new Uint8Array(width * height * 4);
    const topDown = res[0] === '-Y';
    const rowBytes = width * 4;

    const readRow = (y: number): boolean => {
        const dst = topDown ? y * rowBytes : (height - 1 - y) * rowBytes;
        if (width < 8 || width > 32767) {
            if (p + rowBytes > bytes.length) return false;
            pixels.set(bytes.subarray(p, p + rowBytes), dst);
            p += rowBytes;
            return true;
        }
        if (p + 4 > bytes.length) return false;
        const b0 = bytes[p]!, b1 = bytes[p + 1]!, b2 = bytes[p + 2]!, b3 = bytes[p + 3]!;
        if (b0 === 2 && b1 === 2 && (b2 & 128) === 0) {
            if (((b2 << 8) | b3) !== width) throw new SkyboxError('bad HDR scanline width');
            p += 4;
            for (let c = 0; c < 4; c++) {
                let x = 0;
                while (x < width) {
                    if (p >= bytes.length) return false;
                    let n = bytes[p++]!;
                    if (n > 128) {
                        n -= 128;
                        if (n === 0 || x + n > width || p >= bytes.length) throw new SkyboxError('bad HDR RLE run');
                        const v = bytes[p++]!;
                        for (let i = 0; i < n; i++) pixels[dst + 4 * x++ + c] = v;
                    } else {
                        if (n === 0 || x + n > width || p + n > bytes.length) throw new SkyboxError('bad HDR RLE literal');
                        for (let i = 0; i < n; i++) pixels[dst + 4 * x++ + c] = bytes[p++]!;
                    }
                }
            }
            return true;
        }
        // old flat RGBE, 4 bytes per pixel
        if (p + rowBytes > bytes.length) return false;
        pixels.set(bytes.subarray(p, p + rowBytes), dst);
        p += rowBytes;
        return true;
    };

    for (let y = 0; y < height; y++) if (!readRow(y)) throw new SkyboxError('truncated HDR data');
    return { width, height, pixels };
}

/** The equirectangular source texture (RGBE HDR or an ordinary picture decoded as sRGB). */
async function equirectTexture(device: GraphicsDevice, blob: Blob): Promise<Texture> {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const isHdr = head[0] === 0x23 && head[1] === 0x3f; // "#?"
    if (isHdr) {
        const img = parseHdr(new Uint8Array(await blob.arrayBuffer()));
        const tex = new Texture(device, {
            name: 'skybox-equirect-hdr',
            width: img.width, height: img.height,
            format: PIXELFORMAT_RGBA8, type: TEXTURETYPE_RGBE,
            levels: [img.pixels],
            projection: TEXTUREPROJECTION_EQUIRECT,
            addressU: ADDRESS_REPEAT, addressV: ADDRESS_CLAMP_TO_EDGE,
            minFilter: FILTER_NEAREST, magFilter: FILTER_NEAREST,
            mipmaps: false, srgb: false
        });
        tex.upload();
        return tex;
    }
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(blob);
    } catch (e) {
        throw new SkyboxError(`the picture could not be decoded: ${String((e as Error)?.message ?? e)}`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bitmap.close(); throw new SkyboxError('2D canvas is unavailable'); }
    ctx.drawImage(bitmap, 0, 0);
    const tex = new Texture(device, {
        name: 'skybox-equirect',
        width: canvas.width, height: canvas.height,
        format: PIXELFORMAT_RGBA8, srgb: true,
        projection: TEXTUREPROJECTION_EQUIRECT,
        addressU: ADDRESS_REPEAT, addressV: ADDRESS_CLAMP_TO_EDGE,
        minFilter: FILTER_LINEAR, magFilter: FILTER_LINEAR,
        mipmaps: false
    });
    tex.setSource(canvas);
    bitmap.close();
    return tex;
}

/** Build a cubemap skybox texture from an equirectangular picture blob. */
export async function cubemapFromEquirect(device: GraphicsDevice, blob: Blob): Promise<Texture> {
    const equirect = await equirectTexture(device, blob);
    try {
        const cube = EnvLighting.generateSkyboxCubemap(equirect);
        cube.name = 'skybox-cubemap';
        return cube;
    } finally {
        equirect.destroy();
    }
}
