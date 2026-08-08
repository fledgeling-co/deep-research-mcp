import { NextResponse, type NextRequest } from 'next/server';

/**
 * Origin-vs-Host check for cookie-authenticated mutations.
 *
 * CP §3: Route Handlers have no built-in CSRF protection, so a POST that
 * authenticates by cookie alone is callable from any page on the internet.
 *
 * The report API is deliberately split on this. The device routes authenticate
 * with `Authorization: Bearer …` and are NOT cookie-authenticated, so a
 * cross-origin page cannot forge them — it cannot set that header without a
 * preflight, and we send no CORS headers to pass one. They also serve the
 * native macOS and iOS clients, which send no `Origin` at all; requiring one
 * there would break them for no security gain.
 *
 * So this is applied to the one route that reads a session cookie: `/claim`.
 * A missing `Origin` passes, because a non-browser client legitimately omits it
 * and `/claim` additionally requires a device credential a browser attack
 * cannot supply. What this rejects is the case that is unambiguously an attack:
 * a browser that sent an `Origin`, and it is not ours.
 */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('host');
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * The refusal for a request whose device credential did not resolve.
 *
 * 401 means "your credential did not resolve"; 502 means "we could not ask" —
 * `apps/api` is where a pairing credential is verified, and it can be down.
 * Collapsing the two would have a caller retrying an outage as though it were
 * their own bad credential, for ever. Written once so all four report routes
 * cannot answer the same condition differently.
 */
export function ownerRefusal(status: 401 | 502): NextResponse {
  return status === 401
    ? NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
    : NextResponse.json({ error: 'Could not verify the device right now' }, { status: 502 });
}
