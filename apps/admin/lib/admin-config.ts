import 'server-only';

/**
 * Admin configuration, and nothing else.
 *
 * This module exists to keep `instrumentation.ts` out of `auth-admin.ts`'s
 * dependency graph. `instrumentation.ts` runs in EVERY runtime the app builds —
 * Node and Edge both, because the app has a `proxy.ts` — and all it needs at
 * boot is to read two environment variables. Importing `auth-admin.ts` to do
 * that dragged `node:crypto`, `jose`, `resend`, `ioredis` and `next/headers`
 * into the Edge graph, which is what raised
 * `node-module-in-edge-runtime` (DOS-admin-build-error).
 *
 * Turbopack's tree-shaker removed all of it from the emitted chunk, so the
 * bundle was correct — but that is a property of the optimiser, not an
 * invariant of the code. Keeping these three functions in a leaf with no
 * runtime dependencies makes it structural: nothing heavier CAN reach an Edge
 * entry, whatever the bundler does next release.
 *
 * `server-only` is the one import, and it is a build-time marker rather than a
 * runtime dependency: `ADMIN_EMAILS` is not `NEXT_PUBLIC_`, so a client bundle
 * would silently see an empty allowlist. Failing the build is the honest
 * outcome.
 */

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string): boolean {
  return adminEmails().includes(email.trim().toLowerCase());
}

/**
 * Fail loudly at boot rather than quietly at sign-in.
 *
 * An empty `ADMIN_EMAILS` is a console nobody can reach — the safe direction,
 * but it currently presents as "the code never arrived", which an operator will
 * spend an afternoon debugging as an email problem. BP §13 and CP §6.8: env is
 * validated once, centrally, and a security-sensitive value fails closed with a
 * message that says which key is wrong.
 */
export function assertAdminConfig(): void {
  const missing: string[] = [];
  if (!process.env.ADMIN_JWT_SECRET) missing.push('ADMIN_JWT_SECRET');
  if (adminEmails().length === 0) missing.push('ADMIN_EMAILS');
  if (missing.length > 0) {
    throw new Error(`Admin console is not configured: ${missing.join(', ')} unset or empty`);
  }
}
