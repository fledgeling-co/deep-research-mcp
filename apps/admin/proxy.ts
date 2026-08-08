import { NextResponse, type NextRequest } from 'next/server';

/**
 * Deny by default.
 *
 * On Next 16 this file is `proxy.ts`; it was `middleware.ts` before the rename
 * (CP §3). Four paths are public and everything else needs the admin session
 * cookie:
 *
 * - `/login` and `/api/admin-auth/*` — you cannot sign in through a gate that
 *   requires you to be signed in.
 * - `/api/health` — the deploy's own readiness check, which carries nothing.
 *
 * The check here is **presence of the cookie, not its validity**. Verifying the
 * JWT would mean importing `jose` and reading `ADMIN_JWT_SECRET` into the proxy
 * runtime, and it would still not be enough: this is defence in depth, and CP
 * §3 is explicit that a matcher change or a refactor can silently remove proxy
 * coverage. Every page calls `requireAdmin()` and every Server Action
 * re-derives the session, which is where authorization actually happens. What
 * this buys is that an unauthenticated request is redirected before any page
 * component runs, so a bug in one page cannot render anything.
 *
 * The matcher is a static literal, as Next requires — no variables, no
 * concatenation.
 */
const PUBLIC_PREFIXES = ['/login', '/api/admin-auth', '/api/health'];

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return NextResponse.next();
  }

  if (request.cookies.get('admin_session') !== undefined) {
    return NextResponse.next();
  }

  // An API route gets a 401 rather than a redirect: a fetch following a 307 to
  // an HTML sign-in page is how a caller ends up parsing a login form as JSON.
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });
  }

  const url = request.nextUrl.clone();
  url.pathname = '/login';
  // Nothing from the requested URL is carried into the redirect. A `?next=`
  // parameter is an open-redirect surface (CP §4 A01) and would also put a
  // subject id into a query string on the one app that must not do that.
  url.search = '';
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
