import type { NextRequest } from 'next/server';

/**
 * Origin-vs-Host, for every state-mutating request that authenticates by cookie.
 *
 * CP §3: Route Handlers have no built-in CSRF protection, and CP §3 again: a
 * Server Action is reachable as a direct POST, not only through the UI it was
 * rendered in. `sameSite: 'strict'` covers most of it; this is the explicit
 * belt-and-braces CP §6.2 asks for, and it costs four lines.
 *
 * Unlike the web app's version, a **missing `Origin` is rejected here**. That
 * app deliberately admits one because its device routes serve native macOS and
 * iOS clients that send no `Origin` at all. This console has exactly one client
 * — a browser — so a request without an `Origin` is either not a browser or is
 * a browser hiding where it came from, and neither has business suspending an
 * account.
 */
export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (origin === null) return false;
  const host = request.headers.get('host');
  if (host === null) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * The caller's address, for the per-IP rate limits.
 *
 * **Defence in depth, never the only guard** (CP §6.4): `x-forwarded-for` is
 * attacker-controlled outside a trusted edge, so a determined attacker rotates
 * it. What it does buy is the property the per-email bucket cannot have on its
 * own — an ordinary attacker knowing an admin's address cannot lock that admin
 * out from one machine, because the two buckets are independent.
 *
 * The LEFTMOST token is taken, which is the client's claim; behind Vercel's
 * edge that value is rewritten and trustworthy, and elsewhere it is a hint.
 * `unknown` is a real bucket rather than a bypass — a caller sending no
 * forwarding header shares one limit with every other such caller.
 */
export function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  if (first !== undefined && first.length > 0) return first;
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}
