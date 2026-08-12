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
  path: 'link' | 'link/status' | 'link/release',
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
   * `DOS-fleet-link-surface` — the date crosses to the holder and to nobody
   * else, asserted over a REAL signed HTTP round trip.
   *
   * The unit suites prove `standingOf` builds no date for a non-holder and that
   * the schema refuses one. Neither can see what the running API actually put on
   * the wire: a serialiser, an interceptor or a future field could add one after
   * the service returned. So this reads the response body as TEXT and searches
   * it, which is the only check in the chain positioned after everything that
   * could put something there.
   */
  test('the status read dates the holder and never a claimant', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);

    // A distinctive holder id, so the search below can look for a fragment of
    // it as well as the whole thing — an account id is not opaque to whoever
    // reads the response, and DOS-vault-history found a leak through an id's
    // STRUCTURE that every field-level check passed.
    const HOLDER = 'acct_zephyrine_the_holder';
    expect(await signedLink(request, 'link', { fleetId, accountId: HOLDER })).toEqual({
      kind: 'linked',
      adopted: 0,
    });

    const holder = await signedLink(request, 'link/status', { fleetId, accountId: HOLDER });
    expect(holder.state).toBe('linked');
    expect(typeof holder.linkedAt).toBe('number');

    // The same fleet, asked about by somebody who does not hold it.
    const claimant = await signedLink(request, 'link/status', {
      fleetId,
      accountId: 'acct_some_other_person',
    });
    const bytes = JSON.stringify(claimant);

    expect(bytes).toBe('{"state":"owned-elsewhere"}');
    expect(bytes).not.toContain(String(holder.linkedAt));
    expect(bytes).not.toContain(HOLDER);
    expect(bytes).not.toContain('zephyrine');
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
      { state: 'linked', linkedAt: expect.any(Number) },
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

/**
 * Acceptance for `DOS-fleet-unlink`, traced to `spec-DOS-fleet-unlink.md` §9.
 *
 * The parent made linking a claim, which was right and left `owned-elsewhere`
 * stated with nothing behind it. These cases are about the way back out, and the
 * asymmetry that makes it safe: the holder may release, the claimant may not.
 */
test.describe('detaching a fleet from an account', () => {
  /** Get to the attached state the honest way — through the button. */
  async function attachViaUi(page: Page): Promise<void> {
    await page.goto('/claim');
    await page.getByRole('button', { name: 'Attach these machines' }).click();
    await expect(page.getByText('Machines attached')).toBeVisible();
  }

  test('the holder detaches, and it survives a reload (B1)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);
    await attachViaUi(page);

    await page.getByRole('button', { name: 'Detach these machines' }).click();
    await page.getByRole('button', { name: 'Detach them' }).click();

    await expect(page.getByRole('button', { name: 'Attach these machines' })).toBeVisible();
    await expect(page.getByText('Machines attached')).toHaveCount(0);

    // Read back from the server, not from the button that pressed it.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Attach these machines' })).toBeVisible();
  });

  /**
   * A destructive act reached in one press is not deliberate. Pressing the
   * resting control must change nothing until the second press.
   */
  test('one press does not detach, and the confirm can be escaped', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);
    await attachViaUi(page);

    await page.getByRole('button', { name: 'Detach these machines' }).click();

    // Still attached, and the cost is stated before the decision is taken.
    await expect(page.getByText('Machines attached')).toBeVisible();
    await expect(page.getByText(/Cloud runs stop for these machines/)).toBeVisible();
    await expect(page.getByText(/Budget warnings stop reaching this account by email/)).toBeVisible();
    await expect(page.getByText(/goes back to them/)).toBeVisible();
    await expect(page.getByText(/a new attachment, not the old one restored/)).toBeVisible();

    await page.getByRole('button', { name: 'Keep them attached' }).click();

    await expect(page.getByText('Machines attached')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Detach these machines' })).toBeVisible();

    // And the server agrees it was never detached.
    await page.reload();
    await expect(page.getByText('Machines attached')).toBeVisible();
  });

  /**
   * B2, the half that carries the security. A claimant looking at a fleet
   * somebody else holds is offered no control at all — and the API refuses even
   * when asked directly, which is what stops release becoming a two-step
   * takeover.
   */
  test('a claimant is offered no control and is refused by the API (B2)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);
    await signedLink(request, 'link', { fleetId, accountId: 'acct_first_owner' });
    await signIn(request);

    await page.goto('/claim');
    await expect(page.getByText('These machines belong to another account')).toBeVisible();
    await expect(page.getByRole('button', { name: /Detach/ })).toHaveCount(0);

    // Asked directly, through this browser's own signed-in route.
    const res = await request.post('/api/billing/link/release');
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toEqual({ kind: 'owned-elsewhere' });

    // The incumbent still holds it.
    expect(
      await signedLink(request, 'link/status', { fleetId, accountId: 'acct_first_owner' }),
    ).toEqual({ state: 'linked', linkedAt: expect.any(Number) });
  });

  /** B3. A second press is 'there is nothing to detach', not an error. */
  test('detaching an unlinked fleet is not an error (B3)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);

    const res = await request.post('/api/billing/link/release');
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toEqual({ kind: 'not-linked' });
  });

  /**
   * B7. The route reads no body, so a caller naming another fleet cannot strand
   * a stranger's machines — the release-side twin of A6, and the worse of the
   * two: the victim never has to have met the caller.
   */
  test('a body naming another fleet cannot detach it (B7)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);
    await attachViaUi(page);

    const victim = 'flt_someone_elses_machines_release';
    await signedLink(request, 'link', { fleetId: victim, accountId: 'acct_victim' });

    const res = await request.post('/api/billing/link/release', {
      data: { fleetId: victim, accountId: 'acct_victim' },
    });
    expect(res.ok()).toBeTruthy();
    // This browser's OWN fleet was detached; the named one was never touched.
    expect(await res.json()).toEqual({ kind: 'released', restored: 0 });
    expect(
      await signedLink(request, 'link/status', { fleetId: victim, accountId: 'acct_victim' }),
    ).toEqual({ state: 'linked', linkedAt: expect.any(Number) });
  });

  test('an unauthenticated caller cannot detach anything', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await request.post('/api/auth/signout').catch(() => undefined);

    expect((await request.post('/api/billing/link/release')).status()).toBe(401);
  });

  test('a cross-origin detach is refused', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);

    const res = await request.post('/api/billing/link/release', {
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(403);
  });

  test('an unsigned internal release is refused', async ({ request }) => {
    const res = await request.post(`${API_URL}/v1/billing/link/release`, {
      data: { fleetId: 'flt_x', accountId: 'acct_x' },
    });
    expect(res.status()).toBe(401);
  });

  /** B6. A relink after a release is a NEW attachment, not a restored one. */
  test('re-attaching after a detach is a new attachment (B6)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);
    await signIn(request);
    await attachViaUi(page);

    await page.getByRole('button', { name: 'Detach these machines' }).click();
    await page.getByRole('button', { name: 'Detach them' }).click();
    await expect(page.getByRole('button', { name: 'Attach these machines' })).toBeVisible();

    // Detached means genuinely gone: a DIFFERENT account can now claim it, which
    // an emptied-but-surviving row could never allow.
    expect(await signedLink(request, 'link', { fleetId, accountId: 'acct_new_owner' })).toEqual({
      kind: 'linked',
      adopted: 0,
    });
  });

  /** B9. The refusal names a route rather than ending at the refusal. */
  test('the refusal states where a stranded user can go (B9)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    const fleetId = await fleetIdOf(request);
    await signedLink(request, 'link', { fleetId, accountId: 'acct_first_owner' });
    await signIn(request);

    await page.goto('/claim');
    await expect(page.getByText(/can detach them, and then you can attach them here/)).toBeVisible();
    await expect(page.getByText(/support can detach them for you/)).toBeVisible();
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

  /**
   * B10. The detach path is where a second red fill is most tempting — a
   * destructive confirm wants emphasis — so both of its states are measured, on
   * computed backgrounds rather than on class names.
   */
  test('neither detach state adds a second filled red (B10)', async ({ page }) => {
    const request = page.request;
    await bootstrapFleet(page);
    await signIn(request);

    await page.goto('/claim');
    await page.getByRole('button', { name: 'Attach these machines' }).click();
    await expect(page.getByRole('button', { name: 'Detach these machines' })).toBeVisible();
    expect(await filledRedCount(page)).toBeLessThanOrEqual(1);

    await page.getByRole('button', { name: 'Detach these machines' }).click();
    await expect(page.getByRole('button', { name: 'Detach them' })).toBeVisible();
    expect(await filledRedCount(page)).toBeLessThanOrEqual(1);

    const proof = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--proof)';
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    expect(proof, '--proof must resolve for this assertion to mean anything').not.toBe('');

    const confirmBackground = await page
      .getByRole('button', { name: 'Detach them' })
      .evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(confirmBackground).not.toBe(proof);
  });
});
