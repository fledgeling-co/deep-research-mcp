import { defineConfig } from '@playwright/test';

/**
 * The console's own e2e harness.
 *
 * `apps/web` has had one since `DOS-reports`; `apps/admin` shipped with 51 unit
 * tests, rendered snapshots and no persisted harness at all — the last of the
 * five holes `DOS-e2e-hardening` collected. A snapshot proves a component
 * renders; it cannot prove that an unauthenticated request never reaches a page
 * component, because that decision is made by the proxy before any component
 * runs.
 *
 * **What this suite covers, and why it is the deny-by-default gate.** Every
 * other console flow needs a live `apps/api` AND a signed-in admin, and signing
 * in needs Redis and a Resend delivery — three dependencies deep before the
 * first assertion. The gate needs none of them: it is the one behaviour that is
 * fully determined by this app, it is the one whose failure is unauthenticated
 * access to a support console, and the `apps/api` half of the console is
 * already driven over a real socket by `apps/api/test/admin-hop.spec.ts`.
 *
 * The port is overridable for the reason `apps/web`'s config gives at length:
 * more than one checkout of this repo is usually running, and with a fixed port
 * plus `reuseExistingServer` a second run silently attaches to the first
 * checkout's app and reports failures against code it never built. This fleet
 * has already lost a contrast sweep to exactly that — see `spec-DOS-admin.md`,
 * where a probe measured a 404 because port 3222 was held by a sibling
 * worktree, and the negative control still reported CAUGHT.
 */
const PORT = process.env.E2E_ADMIN_PORT ?? '3102';

export default defineConfig({
  testDir: './e2e',
  retries: 1,
  // One worker. The console's rate limits are per-address and every request
  // here comes from loopback, so parallel workers would race one bucket and
  // produce failures that say nothing about the code.
  workers: 1,
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    // `pnpm dev`, matching `apps/web`'s harness. Not a shortcut: `next start`
    // does not serve this app at all, because `next.config.ts` sets
    // `output: 'standalone'` and Next answers that combination with
    // "use node .next/standalone/server.js instead". Standing up the
    // standalone bundle would put a second, differently-built artifact under
    // test, and the proxy — which is all this suite asserts — runs identically
    // either way.
    command: 'pnpm dev',
    url: `http://localhost:${PORT}/api/health`,
    env: {
      PORT,
      // Present so `assertAdminConfig()` does not refuse at boot. Values that
      // exist only on a developer's machine and in CI, and no test here signs
      // in — the gate is asserted from the unauthenticated side.
      ADMIN_EMAILS: 'admin@dossier.test',
      ADMIN_JWT_SECRET: 'e2e-only-admin-jwt-secret-not-for-production-use',
      ADMIN_API_SECRET: 'e2e-only-admin-api-secret-not-for-production-use',
      ADMIN_WEB_SECRET: 'e2e-only-admin-web-secret-not-for-production-use',
      ADMIN_API_URL: 'http://localhost:3101',
      ADMIN_WEB_URL: 'http://localhost:3100',
    },
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
