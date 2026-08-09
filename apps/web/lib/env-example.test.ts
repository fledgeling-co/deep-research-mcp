import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { duplicateKeys, findEnvExamples, lintEnvExamples } from '../../../scripts/env-example-lint.mjs';

/**
 * `.env.example` is the canonical list of an app's required environment
 * (BP §13), so a key declared twice makes the list ambiguous — a reader cannot
 * tell whether two secrets are wanted or one.
 *
 * The guard sweeps the whole repo rather than this app alone. It lives here
 * because this app's file is where the duplicate was found and this app has the
 * gate's fastest unit runner; the implementation is at the root so any other
 * package can import it, the way `scripts/a11y-checks.mjs` is shared between the
 * CLI and the Playwright suite.
 *
 * `packages/mcp` is read and never written — its own file is in the sweep, and
 * has no duplicates.
 */

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

describe('.env.example hygiene', () => {
  it('finds every .env.example in the repo, so an empty sweep cannot pass as clean', () => {
    const files = findEnvExamples(REPO_ROOT);
    expect(files).toContain('apps/web/.env.example');
    expect(files).toContain('apps/api/.env.example');
    expect(files).toContain('apps/admin/.env.example');
    expect(files).toContain('packages/mcp/.env.example');
    expect(files).toContain('packages/app-mcp/.env.example');
  });

  it('declares each key exactly once, in every .env.example', () => {
    const findings = lintEnvExamples(REPO_ROOT);
    const readable = findings
      .map((f) => `${f.file}: ${f.key} on lines ${f.lines.join(', ')}`)
      .join('\n');
    expect(readable).toBe('');
  });
});

describe('duplicateKeys', () => {
  it('reports the key and every line it was declared on', () => {
    // The shape of the defect this guard exists for: one key, two headers.
    const planted = [
      '# Auth (BP §9)',
      'JWT_SECRET=',
      '',
      '# Auth again, further down the file',
      'JWT_SECRET=',
    ].join('\n');
    expect(duplicateKeys(planted)).toEqual([{ key: 'JWT_SECRET', lines: [2, 5] }]);
  });

  it('counts only real declarations — a commented key and an = inside a value are not one', () => {
    const decoys = [
      'JWT_SECRET=',
      '# JWT_SECRET= the commented-out second one is documentation, not a declaration',
      '  JWT_SECRET= an indented line is not a declaration either',
      'MONGODB_URI=mongodb://localhost:27017/dev?retryWrites=true&w=majority',
    ].join('\n');
    expect(duplicateKeys(decoys)).toEqual([]);
  });

  it('is empty for a file with no declarations at all', () => {
    expect(duplicateKeys('# nothing but a comment\n\n')).toEqual([]);
  });
});
