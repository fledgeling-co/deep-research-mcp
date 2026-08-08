import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests cover the PURE logic in lib/ and proxy.ts (BP §15): the trust
// boundary — allowlist resolution, per-IP vs per-email bucket separation, the
// origin check, the deny-by-default path matcher — plus the presentation
// decisions the design contract turns on.
//
// Anything needing Redis, Resend or a live apps/api is not mocked here. What it
// would assert is that a method was called; what matters is the outcome, and
// the outcomes that matter are already asserted in apps/api's own suite against
// stores that are really atomic.
export default defineConfig({
  esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
  test: {
    environment: 'node',
    include: ['lib/**/*.test.ts', 'lib/**/*.test.tsx', '*.test.ts', 'app/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, '.'),
      // See test/server-only-stub.ts for why this alias exists.
      'server-only': fileURLToPath(new URL('./test/server-only-stub.ts', import.meta.url)),
    },
  },
});
