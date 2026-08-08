import { defineConfig } from 'vitest/config';

// Hermetic unit tests over pure logic only (BP §15) — no DB, no network, no
// Docker. `pnpm gate` runs lint/typecheck/build; `pnpm test` runs this.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
