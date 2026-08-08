import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from './proxy';

function visit(path: string, options: { signedIn?: boolean } = {}): NextRequest {
  const request = new NextRequest(`https://admin.dossier.test${path}`);
  if (options.signedIn === true) {
    request.cookies.set('admin_session', 'a-token');
  }
  return request;
}

/**
 * Deny by default. The properties asserted here are the brief's third
 * acceptance criterion at the outermost layer — every page and every action
 * checks again, because CP §3 is explicit that a matcher change can silently
 * remove this coverage.
 */
describe('proxy', () => {
  it('redirects an unauthenticated page request to the sign-in', () => {
    const response = proxy(visit('/'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://admin.dossier.test/login');
  });

  it('redirects a deep subject URL, not only the root', () => {
    const response = proxy(visit('/subject/account/acct_1'));
    expect(response.headers.get('location')).toBe('https://admin.dossier.test/login');
  });

  it('carries nothing from the requested URL into the redirect', () => {
    // A `?next=` parameter is an open-redirect surface (CP §4 A01), and it
    // would also put a subject id into a query string on the one app that must
    // not do that.
    const response = proxy(visit('/subject/account/acct_1'));
    expect(response.headers.get('location')).not.toContain('acct_1');
    expect(response.headers.get('location')).not.toContain('?');
  });

  it('answers an API route with 401 rather than an HTML redirect', () => {
    // A fetch following a 307 to a sign-in page is how a caller ends up parsing
    // a login form as JSON.
    const response = proxy(visit('/api/admin/anything'));
    expect(response.status).toBe(401);
  });

  it('lets the sign-in page through', () => {
    expect(proxy(visit('/login')).status).toBe(200);
  });

  it('lets the sign-in endpoints through — you cannot sign in through a gate that needs a session', () => {
    expect(proxy(visit('/api/admin-auth/request-code')).status).toBe(200);
    expect(proxy(visit('/api/admin-auth/verify')).status).toBe(200);
  });

  it('lets the health check through', () => {
    expect(proxy(visit('/api/health')).status).toBe(200);
  });

  it('does not treat a lookalike path as public', () => {
    // The prefix match is anchored on a full segment, so `/loginish` and
    // `/api/admin-auth-bypass` are denied — each in the form its caller can
    // read, a redirect for a page and a 401 for an API path.
    expect(proxy(visit('/loginish')).status).toBe(307);
    expect(proxy(visit('/api/admin-auth-bypass')).status).toBe(401);
  });

  it('lets a request carrying the session cookie through', () => {
    expect(proxy(visit('/subject/account/acct_1', { signedIn: true })).status).toBe(200);
  });
});
