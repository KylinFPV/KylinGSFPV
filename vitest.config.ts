import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: [
    'packages/render-pc/test/object-csv.test.ts',
    'packages/render-pc/test/scene-objects.test.ts',
    'tools/bench/test/scene-session.test.ts',
    'tools/bench/test/skybox.test.ts',
    'tools/bench/test/scene-intro.test.ts'
], testTimeout: 120000 } });
