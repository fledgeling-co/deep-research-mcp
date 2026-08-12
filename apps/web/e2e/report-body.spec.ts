import { test, expect } from '@playwright/test';
import { type Connection } from 'mongoose';
import {
  API_BASE,
  auth,
  connect,
  pairDevice,
  randomSlug,
  seedReport as seed,
  siblingOwner,
  strangerOwner,
  type PairedDevice,
  type SeedOptions,
} from './support/reports';

/**
 * Acceptance suite for `DOS-api-report-body`, against a running API, a running
 * web app and a real database.
 *
 * **This is the suite that proves the feature exists.** Every unit test around
 * it asserts a predicate, a signature or a status mapping; none of them executes
 * the widening. `readableByFleet` returning `{ fleetId }` is only interesting if
 * a query built from it actually matches a row that `ownedBy` would not — and
 * that needs Mongo, two device ids and one fleet.
 *
 * ### How a pass is distinguished from a pass-shaped accident
 *
 * There is no local Vercel Blob, so a readable report's artifact URL does not
 * resolve: `apps/web`'s internal route answers 502, `HttpReportBody` maps a
 * non-ok response to `failed`, and the API answers **503**. **404** means the
 * fleet filter matched nothing. The two are exactly the question this feature
 * turns on, and the existing `reports.spec.ts` uses the same distinction for
 * the same reason.
 *
 * A 503 alone is not enough, though, and this is the trap worth naming: an
 * **unconfigured** deployment answers 503 as well, so a suite asserting only
 * the status would pass just as happily against a stack where
 * `INTERNAL_REPORT_SECRET` was never wired — agreeing with its own
 * misconfiguration and proving nothing about the fleet read. The two carry
 * different sentences, so the readable cases assert the sentence: reaching
 * "could not read that report right now" means the hop was signed, accepted,
 * the fleet filter matched a row and the availability gate passed.
 */

/** What the API says when the hop worked and only the byte fetch failed. */
const REACHED_THE_STORE = /could not read that report right now/i;
/** What it says when the deployment was never wired — a false pass if accepted. */
const NEVER_WIRED = /not available on this deployment/i;

const SLUG_KIND = 'distilled';

let connection: Connection;
let device: PairedDevice;

const seedReport = (options: SeedOptions = {}): Promise<string> => seed(connection, options);

test.beforeAll(async ({ playwright }) => {
  connection = await connect();
  const request = await playwright.request.newContext();
  device = await pairDevice(request);
  await request.dispose();
});

test.afterAll(async () => {
  await connection.close();
});

const bodyUrl = (slug: string, kind = SLUG_KIND, query = ''): string =>
  `${API_BASE}/v1/reports/${slug}/body/${kind}${query}`;

test.describe('GET /v1/reports/:slug/body/:kind', () => {
  test('reads a report a SIBLING device in the same fleet published', async ({ request }) => {
    // The acceptance criterion the whole item exists for. This report's
    // deviceId is not the calling device's, so every device-scoped query in the
    // store misses it — the Mac's Reports section cannot see it today.
    const slug = await seedReport({ owner: siblingOwner(device) });

    const response = await request.get(bodyUrl(slug), { headers: auth(device) });
    const body = await response.text();

    // Not 404: the fleet filter matched a row the device-scoped filter would
    // have missed. That single assertion is the feature.
    expect(response.status()).not.toBe(404);
    expect(response.status()).toBe(503);
    // And the stack was actually wired, so the 503 is the absent blob rather
    // than an absent secret.
    expect(body).toMatch(REACHED_THE_STORE);
    expect(body).not.toMatch(NEVER_WIRED);
  });

  test('reads a report the CALLING device published', async ({ request }) => {
    // The widening is additive: nothing a device could read before stopped
    // being readable.
    const slug = await seedReport({ owner: { deviceId: device.deviceId, fleetId: device.fleetId } });

    const response = await request.get(bodyUrl(slug), { headers: auth(device) });
    const body = await response.text();

    expect(response.status()).not.toBe(404);
    expect(response.status()).toBe(503);
    expect(body).toMatch(REACHED_THE_STORE);
    expect(body).not.toMatch(NEVER_WIRED);
  });

  test("refuses a report in ANOTHER fleet, exactly as for a slug that never existed", async ({
    request,
  }) => {
    // The boundary. Both answers must be byte-identical: any difference is an
    // oracle for what other fleets hold.
    const foreign = await seedReport({ owner: strangerOwner() });

    const toForeign = await request.get(bodyUrl(foreign), { headers: auth(device) });
    const toNothing = await request.get(bodyUrl(randomSlug()), { headers: auth(device) });

    expect(toForeign.status()).toBe(404);
    expect(toNothing.status()).toBe(404);
    expect(await toForeign.text()).toBe(await toNothing.text());
  });

  test('refuses a REVOKED report in its own fleet, without reaching the bytes', async ({
    request,
  }) => {
    // 410 rather than 502 is the proof that the availability gate ran BEFORE
    // the artifact fetch. A withdrawn report that 410s on the public page and
    // still streams its bytes here would be exactly the split-brain CP §4 A01
    // exists to prevent.
    const slug = await seedReport({
      owner: siblingOwner(device),
      status: 'revoked',
      revokedAt: new Date('2026-08-02T00:00:00Z'),
    });

    const response = await request.get(bodyUrl(slug), { headers: auth(device) });

    expect(response.status()).toBe(410);
    expect(await response.text()).toMatch(/withdrawn/i);
  });

  test('refuses an EXPIRED report in its own fleet — retention is not bypassed', async ({
    request,
  }) => {
    // Retention is enforced at read time (DOS-reports), so a new reader must not
    // become a way past it.
    const slug = await seedReport({
      owner: siblingOwner(device),
      expiresAt: new Date('2026-01-01T00:00:00Z'),
    });

    const response = await request.get(bodyUrl(slug), { headers: auth(device) });

    expect(response.status()).toBe(410);
    expect(await response.text()).toMatch(/retention/i);
  });

  test('refuses an unauthenticated caller before any report is looked up', async ({ request }) => {
    const slug = await seedReport({ owner: siblingOwner(device) });

    const noHeader = await request.get(bodyUrl(slug));
    expect(noHeader.status()).toBe(401);

    const wrongCredential = await request.get(bodyUrl(slug), {
      headers: { Authorization: 'Bearer not-a-real-credential-at-all' },
    });
    expect(wrongCredential.status()).toBe(401);
  });

  test('refuses the html artifact as text, and says where to get it', async ({ request }) => {
    const slug = await seedReport({ owner: siblingOwner(device) });

    const response = await request.get(bodyUrl(slug, 'html'), { headers: auth(device) });

    expect(response.status()).toBe(400);
    expect(await response.text()).toMatch(/download URL/i);
  });

  test('refuses a malformed slug or kind without a round trip to the store', async ({ request }) => {
    for (const bad of ['too-short', `${randomSlug()}x`]) {
      const response = await request.get(bodyUrl(bad), { headers: auth(device) });
      expect(response.status()).toBe(400);
    }

    const slug = await seedReport({ owner: siblingOwner(device) });
    const badKind = await request.get(bodyUrl(slug, 'registry'), { headers: auth(device) });
    expect(badKind.status()).toBe(400);
  });

  test('refuses a maxChars that is not a positive number', async ({ request }) => {
    const slug = await seedReport({ owner: siblingOwner(device) });

    for (const bad of ['0', '-5', 'lots']) {
      const response = await request.get(bodyUrl(slug, SLUG_KIND, `?maxChars=${bad}`), {
        headers: auth(device),
      });
      expect(response.status()).toBe(400);
    }

    // An absent query string is not a zero.
    const none = await request.get(bodyUrl(slug), { headers: auth(device) });
    expect(none.status()).not.toBe(400);
  });
});
