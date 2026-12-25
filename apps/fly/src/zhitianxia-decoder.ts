// Zhitianxia SOG csign decoder (wasm-bindgen glue, from Zhitianxia's public frontend csign_decoder
// module). Depends only on the localised csign_decoder_bg.wasm; never fetches Zhitianxia's own bundle.
// Usage: await initCsignDecoder(); decodeCsign(envelope) -> { u, c, exp, ... }.
import type { ZtxCsignPayload } from '@gsfpv/scenes';

let wasm: WebAssembly.Exports | null = null;
let memoryView: Uint8Array | null = null;
let passLen = 0;

// wasm-bindgen exports (generated module shape); typed loosely to avoid depending on its .d.ts.
interface WasmExports {
    memory: WebAssembly.Memory;
    __wbindgen_malloc(len: number, align: number): number;
    __wbindgen_realloc(ptr: number, oldLen: number, newLen: number, align: number): number;
    __wbindgen_free(ptr: number, len: number, align: number): void;
    __wbindgen_start(): void;
    __wbindgen_externrefs: WebAssembly.Table;
    __externref_table_dealloc(i: number): void;
    decode_csign(ptr: number, len: number): [number, number, number, number];
}

const w = (): WasmExports => wasm as unknown as WasmExports;

function readStr(ptr: number, len: number): string {
    const mem = memoryView ?? new Uint8Array(w().memory.buffer);
    memoryView = mem;
    return new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(mem.subarray(ptr >>> 0, (ptr >>> 0) + len));
}

function imports(): WebAssembly.Imports {
    return {
        __proto__: null,
        './csign_decoder_bg.js': {
            __proto__: null,
            __wbg___wbindgen_throw_344f42d3211c4765: (a: number, b: number) => { throw new Error(readStr(a, b)); },
            __wbindgen_cast_0000000000000001: (a: number, b: number) => readStr(a, b),
            __wbindgen_init_externref_table: () => {
                const t = w().__wbindgen_externrefs;
                const i = t.grow(4);
                t.set(0, undefined);
                t.set(i + 0, undefined);
                t.set(i + 1, null);
                t.set(i + 2, true);
                t.set(i + 3, false);
            },
        },
    } as unknown as WebAssembly.Imports;
}

function takeExternref(i: number): unknown {
    const v = w().__wbindgen_externrefs.get(i);
    w().__externref_table_dealloc(i);
    return v;
}

let initPromise: Promise<void> | null = null;

/** Load and instantiate the localised WASM once; idempotent. */
export function initCsignDecoder(): Promise<void> {
    if (initPromise) return initPromise;
    const url = `${import.meta.env.BASE_URL}zhitianxia/csign_decoder_bg.wasm`;
    initPromise = fetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`csign wasm load failed: ${r.status}`);
        const { instance } = await WebAssembly.instantiate(await r.arrayBuffer(), imports());
        wasm = instance.exports;
        memoryView = null;
        w().__wbindgen_start();
    }).catch((e) => { initPromise = null; throw e; });
    return initPromise;
}

/** Decode an E1.* envelope into { u, c, exp, ... }; u is the SOG url and c is the X-CDN-Csign value. */
export function decodeCsign(envelope: string): ZtxCsignPayload {
    if (!wasm) throw new Error('csign decoder not initialized');
    const bytes = new TextEncoder().encode(String(envelope));
    const ptr = w().__wbindgen_malloc(bytes.length, 1) >>> 0;
    const mem = memoryView ?? new Uint8Array(w().memory.buffer);
    memoryView = mem;
    mem.subarray(ptr, ptr + bytes.length).set(bytes);
    passLen = bytes.length;
    const out = w().decode_csign(ptr, passLen);
    const [a, b, err, isErr] = out;
    if (isErr) throw takeExternref(err) ?? new Error('csign decode failed');
    try {
        return JSON.parse(readStr(a, b)) as ZtxCsignPayload;
    } finally {
        w().__wbindgen_free(a, b, 1);
    }
}
