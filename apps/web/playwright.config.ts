import { defineConfig } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webServerEnv } from './e2e/support/env';

// The project's own e2e harness — the acceptance-e2e skill builds suites in here.
// Run: pnpm --filter web test:e2e   (starts the web app AND the API itself)
//
// Ports are overridable because more than one checkout of this repo is often
// running at once (a parallel branch, a reviewer's worktree). With fixed ports
// and `reuseExistingServer`, a second run silently ATTACHES to the first
// checkout's app and reports failures against code it never built.
const WEB_PORT = process.env.E2E_WEB_PORT ?? '3100';
const API_PORT = process.env.E2E_API_PORT ?? '3101';

// `.env.local` is loaded here as well as by Next, so a developer's own keys
// (an AI key, a Sentry DSN) reach the app under test.
//
// **Six names are deliberately NOT taken from it.** They are the ones the
// harness owns, and letting the file win on any of them is what made this
// suite unrunnable:
//
//   - `.env.local` is gitignored, so it exists on exactly ONE machine. A suite
//     that can only run there is a suite no runner and no CI job can use. Its
//     `JWT_SECRET` was also empty, so even that machine could not sign in.
//   - `MONGODB_URI` is worse than absent here: a Playwright `webServer` child
//     inherits this process's environment, and `apps/api` selects Mongo over
//     its in-memory stores on `process.env.MONGODB_URI !== undefined`
//     (`apps/api/src/persistence/persistence.module.ts`). Setting it to give
//     the WEB app a database silently re-platforms the API mid-suite. Measured:
//     21 failed / 2 passed over 12.2 minutes, against 17/5 without it.
//
// Everything the harness needs is in `e2e/support/env.ts`, committed, and not a
// secret. See `docs/specs/spec-DOS-e2e-worktree-env.md`.
//
// Playwright transpiles this config to CommonJS before running it, so
// `import.meta` is not available here however the file is written. Playwright
// resolves the config relative to the package root and runs from it, so
// `process.cwd()` is that same directory.
const HARNESS_OWNED = new Set([
  'MONGODB_URI',
  'REDIS_URL',
  'JWT_SECRET',
  'DEV_LOGIN_ENABLED',
  'DEV_LOGIN_EMAIL',
  'NODE_ENV',
]);
const envFile = resolve(process.cwd(), '.env.local');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1] && !HARNESS_OWNED.has(match[1]) && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2] ?? '';
    }
  }
}

export default defineConfig({
  testDir: './e2e',
  // Fails the run with ONE sentence when the workspace is unbuilt or Mongo or
  // Redis is down, instead of letting those surface as 17 assertion failures
  // that each name a different symptom and none of them the cause.
  globalSetup: './e2e-global-setup.ts',
  // Fails the run when the browser-session lane did not execute. A skip is
  // reported as a skip here, never as a pass.
  reporter: [['list'], ['./e2e/support/session-guard.ts']],
  retries: 1,
  // One worker. The reports suite shares one database and one Redis
  // rate-limit namespace, and its `beforeEach` clears the registration counter
  // — parallel workers would race on both and produce failures that say nothing
  // about the code. Serial is also what makes "device A cannot see device B's
  // reports" mean what it says.
  workers: 1,
  use: { baseURL: `http://localhost:${WEB_PORT}` },
  webServer: [
    {
      // The device surfaces are useless without it: every page reads the fleet.
      //
      // `env -u` rather than a plain command, and it is load-bearing. This child
      // inherits the harness's environment, and `PersistenceModule.forRoot()`
      // switches all 13 store adapters from memory to Mongo on
      // `MONGODB_URI !== undefined` — an EMPTY string would not disarm it, it
      // would hand Mongoose an unparseable URI. Unsetting is the only way to
      // hold the API on the in-memory stores this suite was measured against,
      // and its Mongo adapters have their own contract suites against a real
      // mongod (`spec-DOS-e2e-hardening.md`), so nothing is going unproven.
      command: 'env -u MONGODB_URI -u REDIS_URL pnpm --filter api dev',
      url: `http://localhost:${API_PORT}/health`,
      env: {
        PORT: API_PORT,
        // Fixed so codes and credentials survive a restart mid-suite. Not a
        // secret: this value only ever exists on a developer's machine.
        PAIRING_HMAC_SECRET: 'e2e-only-pairing-secret-not-for-production-use',
        // Every request in a suite comes from loopback, so the per-address
        // ceilings that are right for a household are wrong here. Raised only
        // for the harness; the defaults are what production uses, and the real
        // control (the five-attempt lockout) is untouched either way.
        PAIRING_ISSUE_LIMIT: '2000',
        PAIRING_REDEEM_LIMIT: '2000',
        // The web → api billing hop. Both sides must hold the SAME value or
        // every signed call 401s; the fleet-link suite would then be asserting
        // against an unconfigured stack rather than against the feature.
        // Not a secret: this value only ever exists on a developer's machine.
        INTERNAL_BILLING_SECRET: 'e2e-only-internal-billing-secret-not-for-production',
        // The api → web report-body hop. Both sides must hold the SAME value,
        // and the api additionally needs to know where the web app is. Without
        // both, `HttpReportBody` reports `unconfigured` and every case in
        // report-body.spec.ts would assert 503 against a stack that was never
        // wired — a suite agreeing with its own misconfiguration.
        // Not a secret: this value only ever exists on a developer's machine.
        WEB_INTERNAL_URL: `http://localhost:${WEB_PORT}`,
        INTERNAL_REPORT_SECRET: 'e2e-only-internal-report-secret-not-for-production',
      },
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'pnpm dev',
      url: `http://localhost:${WEB_PORT}`,
      env: {
        ...webServerEnv(WEB_PORT, API_PORT),
        INTERNAL_BILLING_SECRET: 'e2e-only-internal-billing-secret-not-for-production',
        INTERNAL_REPORT_SECRET: 'e2e-only-internal-report-secret-not-for-production',
      },
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
