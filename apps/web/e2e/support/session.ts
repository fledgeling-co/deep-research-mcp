import { expect, type APIRequestContext } from '@playwright/test';

/**
 * A browser session, through the app's own dev-login rather than a test
 * shortcut. Shared by every suite that needs one.
 *
 * Extracted from `fleet-link.spec.ts` and `exports.spec.ts`, which held one
 * copy each — and both carried the same misleading assertion:
 *
 *     expect(res.status(), 'dev-login must be enabled for this suite
 *                          (DEV_LOGIN_ENABLED=true)').toBe(200)
 *
 * That message names a cause it never checks. `POST /api/auth/dev-login`
 * answers **404** when the flag is off, but **500** when the flag is on and
 * something behind it is missing — and there are two such things, neither of
 * them the flag: `findOrCreateUser` needs `MONGODB_URI`, and `mintSession`
 * needs `JWT_SECRET` *and* a reachable Redis. Seventeen cases in
 * `fleet-link.spec.ts` failed against that sentence and sent the next reader
 * looking for a feature flag that was already set.
 *
 * Reporting the status honestly is the whole change: a 500 says the harness is
 * misconfigured, and a 404 says the flag is off. They have different fixes.
 */
export async function signIn(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/auth/dev-login');
  const status = res.status();
  if (status === 200) return;

  const why =
    status === 404
      ? 'dev-login is DISABLED (DEV_LOGIN_ENABLED is not "true", or NODE_ENV is production)'
      : status === 500
        ? 'dev-login is enabled but threw. It needs MONGODB_URI, JWT_SECRET and a reachable ' +
          'Redis — the harness supplies all three from e2e/support/env.ts, so a 500 here means ' +
          'a service is down rather than a variable is unset. Body: ' +
          (await res.text()).slice(0, 200)
        : `dev-login answered ${status}. Body: ${(await res.text()).slice(0, 200)}`;

  expect(status, `could not sign the browser in — ${why}`).toBe(200);
}
