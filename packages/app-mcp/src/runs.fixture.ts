/**
 * The run fixture, in a module that is not itself a test.
 *
 * **It lived in `runs.test.ts` and had to move.** Vitest registers the tests in
 * any module a spec file imports, so `import { aRun } from './runs.test.js'`
 * silently re-registered every test in `runs.test.ts` under the importing file
 * as well. `render.test.ts` had been doing that since it was written, which is
 * why the package reported 23 tests it was running twice — the suite was green
 * and the count was fiction. A third importer would have made it three copies.
 *
 * A fixture is not a test, so it lives in its own module and the duplication
 * cannot come back.
 *
 * The fixture is still validated against the contract's own `runSchema`, in
 * `runs.test.ts`, so it cannot drift into a shape the wire does not carry — the
 * property that mattered when it lived there is unchanged.
 */

import type { Run } from '@dossier/contract';

export const NOW = 1_756_000_000_000;

/** A run exactly as `apps/api` answers one. */
export function aRun(over: Partial<Run> = {}): Run {
  return {
    id: 'run_8fe3a686',
    title: 'Do vector DBs hold 10M vectors in memory?',
    summary: null,
    question: 'Do vector DBs hold 10M vectors in memory?',
    state: 'running',
    tier: 'max',
    targetId: 'dev_studio',
    targetName: 'Studio Mac',
    originDeviceId: 'dev_loft',
    startedAt: NOW - 724_000,
    finishedAt: null,
    lastProgressAt: NOW - 30_000,
    members: [
      { id: 'gemini', label: 'gemini', state: 'running', failure: null, attempt: 0, resumeAt: null, detail: 'searching' },
      { id: 'openai', label: 'openai', state: 'done', failure: null, attempt: 0, resumeAt: null, detail: '18 findings · 14 domains' },
    ],
    estimate: { lowUsd: 3, highUsd: 7 },
    reason: null,
    reportSlug: null,
    ...over,
  };
}
