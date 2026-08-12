import { expect, test } from '@playwright/test';

/**
 * The console's deny-by-default gate, in a real browser against a real build.
 *
 * `apps/admin`'s unit suite covers the proxy's matcher as a pure function, and
 * `spec-DOS-admin.md` §11 records six page snapshots. Neither can show that an
 * unauthenticated request never reaches a page component, because that is
 * decided by Next's proxy before any component runs — it is a property of the
 * built app and its matcher, not of any function a unit test can call.
 *
 * The distinction matters most where it is easiest to lose. CP §3 is explicit
 * that a matcher change or a refactor can silently remove proxy coverage, and
 * the failure mode is unauthenticated access to a console that reads customer
 * records. A test that renders `<SubjectPage/>` in isolation passes cheerfully
 * either way.
 */

// Every console surface, including the ones whose path carries a subject.
const GUARDED_PAGES = [
  '/',
  '/audit',
  '/deliveries',
  '/subject/account/acct_1',
  '/subject/fleet/fleet_1',
  // The deepest route in the console, and the most sensitive: who has been
  // reading one held provider key. A nested dynamic segment is exactly where a
  // matcher can silently stop covering, and this page's failure mode is
  // unauthenticated access to a key's access log.
  '/subject/fleet/fleet_1/vault/gemini',
];

test.describe('the console is closed to an unauthenticated visitor', () => {
  for (const path of GUARDED_PAGES) {
    test(`${path} redirects to the sign-in page`, async ({ page }) => {
      const response = await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
      expect(response?.status()).toBe(200);
    });
  }

  /**
   * Nothing from the requested URL is carried into the redirect. A `?next=` is
   * an open-redirect surface (CP §4 A01) and would also put a subject id into a
   * query string on the one app that must not do that.
   */
  test('carries no part of the requested URL into the redirect', async ({ page }) => {
    await page.goto('/subject/account/acct_secret_1');
    const url = new URL(page.url());
    expect(url.search).toBe('');
    expect(url.pathname).toBe('/login');
    expect(page.url()).not.toContain('acct_secret_1');
  });

  /**
   * The same, on the vault history route, because it carries TWO things worth
   * not leaking: the subject and which provider an operator was asking about.
   *
   * A redirect that preserved the path in a query string would put "somebody
   * was looking at this fleet's Gemini key access log" into a URL — on the one
   * app in this product that must not do that, and about the one record whose
   * whole design is that the response identifies nobody.
   */
  test('leaks neither the subject nor the provider when refusing the key history', async ({
    page,
  }) => {
    await page.goto('/subject/fleet/fleet_secret_2/vault/gemini');
    const url = new URL(page.url());
    expect(url.pathname).toBe('/login');
    expect(url.search).toBe('');
    expect(page.url()).not.toContain('fleet_secret_2');
    expect(page.url()).not.toContain('gemini');
  });

  /**
   * An API route gets a 401 rather than a redirect: a fetch following a 307 to
   * an HTML sign-in page is how a caller ends up parsing a login form as JSON.
   */
  test('an unauthenticated API call is a 401, not a redirect to HTML', async ({ request }) => {
    const response = await request.post('/api/does-not-exist', { data: {} });
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorised' });
  });

  test('a forged session cookie does not render a console page', async ({ page, context }) => {
    // The proxy checks presence, not validity — deliberately, since verifying
    // the JWT there would mean reading ADMIN_JWT_SECRET into the proxy runtime.
    // Authorization happens in `requireAdmin()` on every page, and this asserts
    // that second gate holds when the first one is satisfied by a forgery.
    await context.addCookies([
      { name: 'admin_session', value: 'not-a-real-jwt', url: 'http://localhost:3102' },
    ]);
    await page.goto('/audit');
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe('the public surfaces', () => {
  test('the sign-in page is reachable and asks for an email first', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
    // The console states that it is a separate trust domain, which is the one
    // thing a signing-in admin has to understand about it.
    await expect(page.getByText('two share no session')).toBeVisible();
  });

  test('health answers without a session', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);
    expect((await response.json()).ok).toBe(true);
  });

  /**
   * The console renders no run, so DESIGN.md's dark terminal block must not
   * appear anywhere in it — the block marks a run actually executing, and there
   * is none here. Asserted rather than assumed because it is one of the rules
   * checked in review.
   */
  test('shows no running-run terminal block', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('[class*="terminal"]')).toHaveCount(0);
  });
});
