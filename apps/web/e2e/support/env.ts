/**
 * Everything the e2e harness needs from the environment, resolved in ONE place.
 *
 * This module exists because of a measured failure: a fresh worktree could not
 * sign a browser in, and the reported cause (`MONGODB_URI` unset) was only one
 * of four, so the one attempt to fix it by hand made the run *worse*. See
 * `docs/specs/spec-DOS-e2e-worktree-env.md` for the measurements.
 *
 * Three rules hold here, and each one is a bug that was actually paid for:
 *
 * 1. **The harness supplies its own environment.** Nothing here is read from
 *    `apps/web/.env.local`, which is gitignored and therefore exists on exactly
 *    one machine — and even there `JWT_SECRET` is empty, so that machine could
 *    not sign in either. A suite whose ability to run depends on an untracked
 *    file is a suite nobody else can run.
 *
 * 2. **None of these values is a secret.** They are fixed literals that only
 *    ever exist on a developer's machine or in CI, exactly like the
 *    `PAIRING_HMAC_SECRET` and `INTERNAL_BILLING_SECRET` that
 *    `playwright.config.ts` has always committed. A real credential would be
 *    read from the environment and the leg gated on it, never written here.
 *
 * 3. **The database is addressed by a NAME of its own.** `dossier_e2e` on the
 *    ordinary local port, not the developer's `dev` database. The suite
 *    truncates collections; pointing it at `dev` would delete a developer's
 *    working data, and pointing it at a port nothing listens on (which is what
 *    the old comment documented) produces a suite that cannot run at all.
 */

/** Where the suite and the web app under test agree the database is. */
export const E2E_MONGODB_URI =
  process.env.E2E_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/dossier_e2e';

/**
 * Redis DB 15, not 0.
 *
 * The suite clears rate-limit counters in `beforeEach`. On the default DB that
 * is a developer's own dev-server state being wiped mid-run, which looks like a
 * flake in whatever they were doing in another tab.
 */
export const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://127.0.0.1:6379/15';

/**
 * Signs the e2e session cookie. `mintSession` throws `JWT_SECRET is not set`
 * without it, and dev-login then answers **500** — which the old assertion
 * reported as "dev-login must be enabled", naming a cause it never checked.
 */
export const E2E_JWT_SECRET = 'e2e-only-jwt-secret-not-for-production-use';

/** The account the suite signs in as. Non-empty on purpose: `''` 500s (BP §6.8). */
export const E2E_DEV_LOGIN_EMAIL = 'e2e@dossier.local';

/**
 * The environment the **web app under test** is given.
 *
 * Deliberately NOT exported into `process.env` wholesale. `apps/api` selects its
 * storage adapters on `process.env.MONGODB_URI !== undefined`
 * (`apps/api/src/persistence/persistence.module.ts`), and a Playwright
 * `webServer` child inherits the parent's environment — so a `MONGODB_URI` set
 * for the web app silently re-platforms the API onto Mongo mid-suite. That is
 * exactly what happened when it was supplied by hand: 21 failed / 2 passed and
 * 12.2 minutes, with the failures moving to `/devices/pair`.
 */
export const webServerEnv = (webPort: string, apiPort: string): Record<string, string> => ({
  PORT: webPort,
  DOSSIER_API_URL: `http://localhost:${apiPort}`,
  API_INTERNAL_URL: `http://localhost:${apiPort}`,
  MONGODB_URI: E2E_MONGODB_URI,
  REDIS_URL: E2E_REDIS_URL,
  JWT_SECRET: E2E_JWT_SECRET,
  DEV_LOGIN_ENABLED: 'true',
  DEV_LOGIN_EMAIL: E2E_DEV_LOGIN_EMAIL,
});
