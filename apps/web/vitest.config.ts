import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Unit tests cover the PURE logic in lib/ (BP §15) — slug shape, the artifact
// table, availability transitions, blob-pathname ownership, the SSRF host guard
// and the markdown renderer's escaping — plus the report DOCUMENT, which is pure
// in the same sense: components in, an HTML string out, no Mongo, no Redis, no
// Blob.
//
// Testing the document here rather than only in Playwright is deliberate. Most
// of the design contract is an assertion ABOUT MARKUP — the citation caveat is
// present, the disabled control states its reason, an unavailable state carries
// no download links, no proof-red fill appears on this viewport — and those are
// cheaper and far more precise against the rendered string than against a
// browser. What genuinely needs a browser (real status codes, real headers, a
// real request) lives in e2e/.
//
// Anything needing Mongo, Redis or Blob is covered by the Playwright suite
// against a running app, not mocked here.
export default defineConfig({
  // The document is .tsx and Next compiles JSX itself, so tsconfig says
  // "preserve"; vitest has no Next pipeline and needs the runtime named.
  esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
  test: {
    environment: 'node',
    // `app/**/*.test.ts` as well as `.tsx`: a pure decision module under `app/`
    // (the budgets board's tone and meter resolution) has no JSX and should not
    // be renamed to `.tsx` to be discovered.
    include: ['lib/**/*.test.ts', 'lib/**/*.test.tsx', 'app/**/*.test.ts', 'app/**/*.test.tsx'],
  },
  resolve: {
    alias: {
      // Next's own `@/*` path mapping, which the document imports through.
      '@': resolve(import.meta.dirname, '.'),
      // See test/server-only-stub.ts for why this alias exists.
      'server-only': fileURLToPath(new URL('./test/server-only-stub.ts', import.meta.url)),
    },
  },
});
