import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Acceptance for `DOS-fleet-account-link`, traced to `spec-DOS-fleet-account-link.md` §9.
 *
 * The item exists because `POST /v1/billing/link` had no caller: an anonymous
 * user who subscribed could not attach the Macs they had already paired, and
 * budget notices reported `unaddressable` because the only fleet→account route
 * was a claimed report.
 *
 * The fleet is seeded through the API and the session through the app's own
 * dev-login, matching `devices.spec.ts` and `exports.spec.ts` — the point of an
 * acceptance suite here is the real request, the real cookie and the real signed
 * hop, not a mock of any of them.
 */

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;
const BILLING_SECRET =
  process.env.INTERNAL_BILLING_SECRET ?? 'e2e-only-internal-billing-secret-not-for-production';

/** A browser session, through the app's own dev-login rather than a test shortcut. */
async function signIn(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/auth/dev-login');
  expect(res.status(), 'dev-login must be enabled for this suite (DEV_LOGIN_ENABLED=true)').toBe(
    200,
  );
}

/** Give this browser a fleet of its own, exactly as a first visit would. */
async function bootstrapFleet(page: Page): Promise<void> {
  await page.goto('/devices/pair');
  await expect(page.getByText(/Expires in/)).toBeVisible({ timeout: 15_000 });
}

/**
 * The fleet id this browser's credential belongs to, read the way the app reads
 * it.
 *
 * Through `GET /api/devices`, which returns the whole `Fleet`. Deliberately not
 * by widening `POST /api/pairing/codes`, which passes on only the code and its
 * URI — a route narrowed on purpose is not a thing to open up for a test.
 */
async function fleetIdOf(request: APIRequestContext): Promise<string> {
  const res = await request.get('/api/devices');
  expect(res.ok(), 'the browser must have a fleet before this suite can read it').toBeTruthy();
  return ((await res.json()) as { fleetId: string }).fleetId;
}

/**
 * Sign an internal billing call the way `apps/web` does, so a test can pose as
 * a DIFFERENT account without a second browser.
 */
async function signedLink(
  request: APIRequestContext,
  path: 'link' | 'link/status',
  payload: { fleetId: string; accountId: string },
): Promise<Record<string, unknown>> {
  const crypto = await import('node:crypto');
  const body = JSON.stringify(payload);
  const res = await request.post(`${API_URL}/v1/billing/${path}`, {
    headers: {
      'content-type': 'application/json',
      'x-dossier-signature': crypto.createHmac('sha256', BILLING_SECRET).update(body).digest('hex'),
    },
    data: payload,
  });
  expect(res.ok(), `${path} should answer 2xx, got ${res.status()}`).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

test.describe('attaching a fleet to an account', () => {
  test('a signed-in user attaches an unlinked fleet and sees it (A1)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);

    await page.goto('/claim');
    const attach = page.getByRole('button', { name: 'Attach these machines' });
    await expect(attach).toBeVisible();
    await expect(page.getByText(/paired to a device id rather than to an account/)).toBeVisible();

    await attach.click();

    await expect(page.getByText('Machines attached')).toBeVisible();
    await expect(attach).toHaveCount(0);

    // And it survives a reload, which is what "sees it in their account" means —
    // the state is read from the server, not held in the button that pressed it.
    await page.reload();
    await expect(page.getByText('Machines attached')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach these machines' })).toHaveCount(0);
  });

  test('linking is idempotent (A2)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);
    const fleetId = await fleetIdOf(request);

    const first = await request.post('/api/billing/link');
    expect(first.ok()).toBeTruthy();
    expect(await first.json()).toEqual({ kind: 'linked', adopted: 0 });

    const second = await request.post('/api/billing/link');
    expect(second.ok()).toBeTruthy();
    expect(await second.json()).toEqual({ kind: 'already-linked', adopted: 0 });

    // Still one account's fleet, and still the same one.
    expect(await signedLink(request, 'link/status', { fleetId, accountId: 'someone-else' })).toEqual(
      { state: 'owned-elsewhere' },
    );
  });

  /**
   * A3, and the reproduction the store fix exists for: before this item
   * `MongoFleetLinkStore.link` was an unconditional `$set`, so this call moved
   * the fleet and the first account silently lost the cloud access it had paid
   * for.
   */
  test('a fleet another account holds cannot be taken (A3)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);

    // Somebody else got there first.
    expect(await signedLink(request, 'link', { fleetId, accountId: 'acct_first_owner' })).toEqual({
      kind: 'linked',
      adopted: 0,
    });

    await signIn(request);
    const refused = await request.post('/api/billing/link');
    expect(refused.ok(), 'a refusal is a 200 the UI can render, not an error').toBeTruthy();
    expect(await refused.json()).toEqual({ kind: 'owned-elsewhere' });

    // The incumbent still holds it.
    expect(await signedLink(request, 'link/status', { fleetId, accountId: 'acct_first_owner' })).toEqual(
      { state: 'linked' },
    );
  });

  test('the refusal is stated on the page, with no control to retry', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);
    await signedLink(request, 'link', { fleetId, accountId: 'acct_first_owner' });
    await signIn(request);

    await page.goto('/claim');
    await expect(page.getByText('These machines belong to another account')).toBeVisible();
    // Pressing again could only fail the same way, so nothing invites it.
    await expect(page.getByRole('button', { name: 'Attach these machines' })).toHaveCount(0);
  });
});

test.describe('the two identities, neither of them asserted', () => {
  /**
   * A6. The route reads no body, so a caller naming another fleet is ignored
   * rather than obeyed. If this ever regressed, any signed-in user could take
   * the machines — and the subscription — of a stranger they had never paired
   * with.
   */
  test('a body naming another fleet is ignored, not honoured (A6)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const mine = await fleetIdOf(request);
    await signIn(request);

    // A fleet that is not this browser's, held by nobody.
    const victim = 'flt_someone_elses_machines';

    const res = await request.post('/api/billing/link', {
      data: { fleetId: victim, accountId: 'acct_whoever' },
    });
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toEqual({ kind: 'linked', adopted: 0 });

    // The browser's OWN fleet moved; the named one was never touched.
    expect(await signedLink(request, 'link/status', { fleetId: victim, accountId: 'acct_a' })).toEqual(
      { state: 'unlinked' },
    );
    expect(await signedLink(request, 'link/status', { fleetId: mine, accountId: 'acct_a' })).toEqual(
      { state: 'owned-elsewhere' },
    );
  });

  test('an unauthenticated caller cannot link anything', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await request.post('/api/auth/signout').catch(() => undefined);

    const res = await request.post('/api/billing/link');
    expect(res.status()).toBe(401);
  });

  test('a cross-origin request is refused', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);

    const res = await request.post('/api/billing/link', {
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(403);
  });

  test('the status read attaches nothing', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);

    // Read it twice, then check it is still claimable by anyone.
    expect(await signedLink(request, 'link/status', { fleetId, accountId: 'acct_a' })).toEqual({
      state: 'unlinked',
    });
    expect(await signedLink(request, 'link/status', { fleetId, accountId: 'acct_a' })).toEqual({
      state: 'unlinked',
    });
    expect(await signedLink(request, 'link', { fleetId, accountId: 'acct_b' })).toEqual({
      kind: 'linked',
      adopted: 0,
    });
  });

  test('an unsigned internal call is refused', async ({ request }) => {
    const res = await request.post(`${API_URL}/v1/billing/link`, {
      data: { fleetId: 'flt_x', accountId: 'acct_x' },
    });
    expect(res.status()).toBe(401);
  });
});

test.describe('the accent budget on /claim', () => {
  /**
   * DESIGN.md, checked in review: ONE proof-red filled moment per viewport.
   *
   * Measured on computed backgrounds rather than on class names, so a later
   * restyle that reintroduces the fill is caught rather than passing because the
   * class was renamed. The comparison resolves `--proof` through a probe element
   * so the browser normalises both sides to the same colour format.
   */
  async function filledRedCount(page: Page): Promise<number> {
    return page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--proof)';
      document.body.appendChild(probe);
      const proof = getComputedStyle(probe).backgroundColor;
      probe.remove();

      return [...document.querySelectorAll('button, a')].filter(
        (node) => getComputedStyle(node).backgroundColor === proof,
      ).length;
    });
  }

  test('the attach control adds no second filled red', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);
    await page.goto('/claim');

    await expect(page.getByRole('button', { name: 'Attach these machines' })).toBeVisible();

    // `/claim` with nothing to claim: the claim button is absent, so the attach
    // control is the only candidate — and it must not be filled.
    expect(await filledRedCount(page)).toBeLessThanOrEqual(1);

    const attachBackground = await page
      .getByRole('button', { name: 'Attach these machines' })
      .evaluate((node) => getComputedStyle(node).backgroundColor);
    const proof = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--proof)';
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });

    expect(proof, '--proof must resolve for this assertion to mean anything').not.toBe('');
    expect(attachBackground).not.toBe(proof);
  });

  test('the refusal is a notice, not a filled red bar', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);
    await signedLink(request, 'link', { fleetId, accountId: 'acct_first_owner' });
    await signIn(request);

    await page.goto('/claim');
    await expect(page.getByText('These machines belong to another account')).toBeVisible();
    expect(await filledRedCount(page)).toBeLessThanOrEqual(1);
  });
});
