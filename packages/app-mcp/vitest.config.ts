import { defineConfig } from 'vitest/config';

// Hermetic unit tests only (BP §15): no network, no DB, no Docker. Every test
// that exercises the HTTP client injects a fetch double — this package's whole
// job is talking to two origins, and a suite that reached either of them would
// be a suite that fails on an aeroplane.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
