import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const packageDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * The CJS→ESM seam, checked where it actually breaks.
 *
 * This package is ESM; `@dossier/contract` emits CommonJS. Named imports across
 * that boundary work only because `cjs-module-lexer` can see through
 * TypeScript's `__exportStar` re-exports in the contract's `index.js`. It can —
 * that was verified before this package was committed to ESM — but it is a
 * property of a parser, not of anything either package declares, and it would
 * fail at a user's first tool call rather than at build time.
 *
 * **Vitest cannot check this.** Its imports go through Vite's resolver, which
 * has its own interop and would pass whatever Node did. So this spawns a real
 * Node process and uses the real ESM loader. It is the only test in this
 * package that starts a subprocess, and that is the reason.
 */
describe('the contract is importable from ESM at runtime', () => {
  it('resolves named exports through Node, not through the test runner', async () => {
    const probe = `
      const m = await import('@dossier/contract');
      const wanted = [
        'formatCostBand', 'formatDeviceDetail', 'formatMoney', 'formatPair',
        'budgetPositionOf', 'percentUsed', 'isReachable', 'CLOUD_TARGET_ID',
        'PROVIDER_IDS', 'providerSchema', 'fleetSchema', 'budgetsResponseSchema',
        'spendDecisionSchema', 'spendRefusalSchema', 'costBandSchema',
      ];
      const missing = wanted.filter((name) => m[name] === undefined);
      process.stdout.write(JSON.stringify({ missing, band: m.formatCostBand({ lowUsd: 3, highUsd: 7 }) }));
    `;
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: packageDir,
    });
    const result: unknown = JSON.parse(stdout);
    expect(result).toEqual({ missing: [], band: '~$3–7' });
  });

  /**
   * The negative control.
   *
   * The assertion above is "nothing is missing", which passes just as happily
   * if the probe is looking in the wrong place and finds nothing at all. This
   * asserts the same probe reports a name that genuinely is not exported — so a
   * green result above means the loader found the module, not that the check
   * quietly stopped working.
   */
  it('the probe reports a name that really is absent', async () => {
    const probe = `
      const m = await import('@dossier/contract');
      const missing = ['definitelyNotExported'].filter((name) => m[name] === undefined);
      process.stdout.write(JSON.stringify({ missing }));
    `;
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: packageDir,
    });
    expect(JSON.parse(stdout)).toEqual({ missing: ['definitelyNotExported'] });
  });
});
