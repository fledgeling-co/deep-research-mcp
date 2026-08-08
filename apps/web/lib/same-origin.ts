/**
 * Origin-vs-Host check for cookie-authenticated mutations.
 *
 * Route Handlers have no built-in CSRF protection (CP §3). The device-
 * authenticated routes in this feature do not need this: they authenticate on
 * an `Authorization` header, which a cross-site form cannot set and which
 * forces a preflight this app never answers. The one route that authenticates
 * on a *cookie* — claiming reports to an account — does need it, because a
 * cookie rides along on a cross-site POST whether the user meant it or not.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  // Same-origin non-CORS requests may omit Origin entirely; fail closed rather
  // than treat "absent" as "fine", since that is the whole attack shape.
  if (!origin) return false;
  const host = req.headers.get('host');
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
