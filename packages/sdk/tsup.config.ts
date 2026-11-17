import { defineConfig } from 'tsup';

// ESM + CommonJS + types. The webhook verifier from packages/shared is bundled in (relative import), so the
// published package has no runtime dependencies.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  target: 'node18',
  platform: 'node',
  sourcemap: true,
  clean: true,
  splitting: false,
});
