import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Each test file gets a fresh module graph so env-dependent modules re-read process.env.
    isolate: true,
    restoreMocks: true,
  },
});
