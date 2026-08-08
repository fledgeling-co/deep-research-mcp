import { defineConfig } from '@playwright/test';

// The project's own e2e harness — the acceptance-e2e skill builds suites in here.
// Run: pnpm --filter web test:e2e   (starts the web app AND the API itself)
//
// Ports are overridable because more than one checkout of this repo is often
// running at once (a parallel branch, a reviewer's worktree). With fixed ports
// and `reuseExistingServer`, a second run silently ATTACHES to the first
// checkout's app and reports failures against code it never built.
const WEB_PORT = process.env.E2E_WEB_PORT ?? '3100';
const API_PORT = process.env.E2E_API_PORT ?? '3101';

export default defineConfig({
  testDir: './e2e',
  retries: 1,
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
      },
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
