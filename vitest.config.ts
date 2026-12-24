import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    // Slow CI runners need more than the 5 s default for the whole-deck build tests.
    testTimeout: 30000,
    include: ['tests/app/**/*.test.ts', 'tests/engine/**/*.test.ts', 'tests/server/**/*.test.ts', 'tests/ingest/**/*.test.ts'],
  },
});
