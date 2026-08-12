import { defineConfig } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The project's own e2e harness — the acceptance-e2e skill builds suites in here.
// Run: pnpm --filter web test:e2e   (starts the web app AND the API itself)
//
// Ports are overridable because more than one checkout of this repo is often
// running at once (a parallel branch, a reviewer's worktree). With fixed ports
// and `reuseExistingServer`, a second run silently ATTACHES to the first
// checkout's app and reports failures against code it never built.
const WEB_PORT = process.env.E2E_WEB_PORT ?? '3100';
const API_PORT = process.env.E2E_API_PORT ?? '3101';

// `.env.local` is loaded here as well as by Next, because the report suite seeds
// its fixtures straight into Mongo and has to reach the SAME database the dev
// server is using. Reading it in one place is what stops the two drifting apart
// and producing a suite that passes against an empty database.
//
// The reports suite needs Mongo and Redis. Locally:
//   docker run -d -p 27099:27017 --name dossier-e2e-mongo mongo:7
//   docker run -d -p 6399:6379  --name dossier-e2e-redis redis:7-alpine
// These ports must match the defaults in e2e/reports.spec.ts, or following the
// documented setup produces containers the suite cannot reach.
// Playwright transpiles this config to CommonJS before running it, so
// `import.meta` is not available here however the file is written. Playwright
// resolves the config relative to the package root and runs from it, so
// `process.cwd()` is that same directory.
const envFile = resolve(process.cwd(), '.env.local');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1] && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2] ?? '';
    }
  }
}

export default defineConfig({
  testDir: './e2e',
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
      command: 'pnpm --filter api dev',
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
        PORT: WEB_PORT,
        DOSSIER_API_URL: `http://localhost:${API_PORT}`,
        API_INTERNAL_URL: `http://localhost:${API_PORT}`,
        INTERNAL_BILLING_SECRET: 'e2e-only-internal-billing-secret-not-for-production',
        INTERNAL_REPORT_SECRET: 'e2e-only-internal-report-secret-not-for-production',
      },
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
