import { defineConfig } from 'vite';
import { headTrackAssets } from './vite-headtrack';

export default defineConfig({
    base: '/fly/',
    plugins: [headTrackAssets()],
    build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, sourcemap: true },
    server: { port: 5190, strictPort: true },
    preview: { port: 5191, strictPort: true }
});
