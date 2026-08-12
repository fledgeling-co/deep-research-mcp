import { assertAdminConfig } from './lib/admin-config';

/**
 * Fail at boot, not at sign-in.
 *
 * An unset `ADMIN_JWT_SECRET` or an empty `ADMIN_EMAILS` currently presents as
 * "the code never arrived", which an operator will spend an afternoon debugging
 * as an email problem. BP §6.8's rule is that a security-sensitive env var
 * fails loudly when absent rather than silently degrading — and for a console
 * nobody can sign into, loudly means at deploy time.
 *
 * Production throws, which fails the deploy. Development warns, because a
 * contributor running `pnpm dev` to look at the styling should not be blocked
 * by a Resend key they do not have; the console will still refuse every
 * sign-in, which is the correct behaviour and is now explained rather than
 * mysterious.
 *
 * This file runs in EVERY runtime the app builds — Node and Edge both, because
 * the app has a `proxy.ts`. It imports `./lib/admin-config` rather than
 * `./lib/auth-admin` for that reason: the latter reaches `node:crypto`, `jose`,
 * `resend` and `ioredis`, none of which belong in an Edge bundle, and pulling
 * them in raised `node-module-in-edge-runtime` on every build
 * (DOS-admin-build-error). `instrumentation.test.ts` asserts the boundary
 * holds.
 */
export function register(): void {
  try {
    assertAdminConfig();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'admin config is invalid';
    if (process.env.NODE_ENV === 'production') throw new Error(message);
    console.warn(`[admin] ${message} — sign-in will refuse every address.`);
  }
}
