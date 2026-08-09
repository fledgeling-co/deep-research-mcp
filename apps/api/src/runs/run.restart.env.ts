import { randomUUID } from 'node:crypto';
import { MONGO_TEST_URI } from '../persistence/mongo.test-harness';

/**
 * Sets `MONGODB_URI` before anything reads it.
 *
 * `PersistenceModule.forRoot()` reads the variable when `app.module.ts` is
 * first evaluated, and a spec's `beforeAll` runs long after its imports have.
 * So the assignment lives in a module of its own that the restart spec imports
 * **first** — CommonJS evaluates requires in source order, which is the whole
 * mechanism. A dynamic `import()` would have done the same job, but this
 * project's `nodenext` resolution cannot resolve one to a `.ts` file.
 *
 * Import order is load-bearing here. Moving this line below the `app.module`
 * import would boot the application against the in-memory stores, and the
 * restart test would then quietly assert nothing.
 *
 * It is the only file in this change with an import-time side effect, so it is
 * worth saying what it does outside a test run: nothing. `MONGO_TEST_URI` is
 * empty unless Jest's `globalSetup` found a server and published it, so in a
 * built `dist` — where every `.spec.ts` in this repo also lands — the guard
 * below is false and `MONGODB_URI` is never touched.
 */

export const RESTART_DB_NAME = `dossier_restart_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** Empty when there is no server; the suite skips before it can be used. */
export const RESTART_MONGO_URI =
  MONGO_TEST_URI.length > 0 ? `${MONGO_TEST_URI.replace(/\/+$/, '')}/${RESTART_DB_NAME}` : '';

const previousMongoUri = process.env.MONGODB_URI;

if (RESTART_MONGO_URI.length > 0) {
  process.env.MONGODB_URI = RESTART_MONGO_URI;
}

/**
 * Puts `MONGODB_URI` back.
 *
 * `process.env` is shared by every test file in a worker, and jest runs them in
 * one process under `--runInBand`. Nothing else reads this variable today, so
 * leaving it set breaks nothing — which is exactly why it would be left set,
 * and why the next suite to boot an application would silently inherit this
 * one's database.
 */
export function restorePreviousMongoUri(): void {
  if (previousMongoUri === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = previousMongoUri;
}
