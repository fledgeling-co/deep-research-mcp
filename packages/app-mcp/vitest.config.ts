import { defineConfig } from 'vitest/config';

// Hermetic unit tests only (BP §15): no network, no DB, no Docker. Every test
// that exercises the HTTP client injects a fetch double — this package's whole
// job is talking to two origins, and a suite that reached either of them would
// be a suite that fails on an aeroplane.
export default defineConfig({
  test: {
    environment: 'node',
    // `scripts/` is included because the build's preflight lives there and is
    // worth testing. It is deliberately outside `src/`: nothing under `scripts/`
    // is in a tsconfig or in the published `files` array, so the build's own
    // tooling stays out of the tarball and out of the typecheck of the server.
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
