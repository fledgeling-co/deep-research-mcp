import { defineConfig } from 'vitest/config';

// Unit tests cover the PURE logic in lib/ only (BP §15) — slug shape, the
// artifact table, availability transitions, and the markdown renderer's
// escaping. Anything needing Mongo, Redis or Blob is covered by the Playwright
// suite in e2e/ against a running app, not mocked here.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['lib/**/*.test.ts'],
  },
});
