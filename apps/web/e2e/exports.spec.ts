import { test, expect, type APIRequestContext } from '@playwright/test';
import { type Connection } from 'mongoose';
import Redis from 'ioredis';
import {
  auth,
  connect,
  pairDevice,
  randomSlug,
  REDIS_URL,
  seedReport as seed,
  type PairedDevice,
  type SeedOptions,
} from './support/reports';

// Acceptance suite for DOS-exports, against a running app and a real database.
//
// SCOPE, stated rather than implied. A successful send is NOT exercised here and
// cannot be: it needs the artifact bytes back from Vercel Blob, and there is no
// local Blob emulator — adding a test-only bypass to `isBlobUrl` would weaken
// the SSRF guard that is the whole point of that function. What that costs is
// precise and small: a live report reaches 502 `unfetchable`, which proves every
// gate BEFORE the fetch passed — origin, session, rate limit, availability and
// ownership — and the archive's own contents are pinned by
// lib/reports/export.test.ts and lib/reports/zip.test.ts, the second of which
// hands the bytes to unzip(1).

let connection: Connection;
const seedReport = (options: SeedOptions = {}): Promise<string> => seed(connection, options);

const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? '3100'}`;

/** A browser session, through the app's own dev-login rather than a test shortcut. */
async function signIn(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/auth/dev-login');
  expect(res.status(), 'dev-login must be enabled for this suite (DEV_LOGIN_ENABLED=true)').toBe(
    200,
  );
}

/** Claim a device to the signed-in account — what gives a device an address. */
async function claim(request: APIRequestContext, device: PairedDevice): Promise<void> {
  const res = await request.post('/api/reports/claim', {
    headers: { ...auth(device), Origin: ORIGIN },
  });
  expect(res.status()).toBe(200);
}

test.beforeAll(async () => {
  connection = await connect();
});

test.beforeEach(async () => {
  // Both export counters, cleared so a rerun against a warm Redis starts clean
  // rather than inheriting a previous run's count and 429-ing the happy path.
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
  try {
    await redis.connect();
    const keys = await redis.keys('export:email:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
});

test.afterAll(async () => {
  await connection?.close();
});

// ---------------------------------------------------------------------------
// AC6 — the control on the published page
// ---------------------------------------------------------------------------

test.describe('the published page permits the form it draws', () => {
  test('serves form-action self, and still no script at all', async ({ request }) => {
    const res = await request.get(`/r/${randomSlug()}`);
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("default-src 'none'");
    // The widening is exactly one directive. Script is still absent, so no
    // script may run on this page under `default-src 'none'`.
    expect(csp).not.toContain('script-src');
  });
});

// ---------------------------------------------------------------------------
// AC2 / AC3 — the browser route
// ---------------------------------------------------------------------------

test.describe('zip by email, from the page', () => {
  test('refuses a submission that did not come from our own page', async ({ request }) => {
    const slug = await seedReport();
    const res = await request.post(`/r/${slug}/email`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(403);
  });

  test('refuses a submission with no Origin at all', async ({ request }) => {
    // This route is reachable only from a form on our own page, and every
    // browser sends Origin on a cross-origin form POST. A missing header here is
    // not a native client — those use the device route.
    const slug = await seedReport();
    expect((await request.post(`/r/${slug}/email`)).status()).toBe(403);
  });

  test('tells a signed-out reader to sign in, and that the downloads do not need it', async ({
    request,
  }) => {
    const slug = await seedReport();
    const res = await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } });
    expect(res.status()).toBe(401);
    const body = await res.text();
    expect(body).toContain('Sign in to email yourself a copy');
    expect(body).toContain('need no account at all');
    expect(body).toContain('HTTP 401');
  });

  test('a withdrawn report cannot be emailed, and says a human withdrew it (AC3)', async ({
    request,
  }) => {
    await signIn(request);
    const slug = await seedReport({ status: 'revoked', revokedAt: new Date('2026-08-08T00:00:00Z') });
    const res = await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } });
    // The same availability decision the page runs. An emailable archive of a
    // report the page 410s is the split-brain that decision exists to prevent.
    expect(res.status()).toBe(410);
    expect(await res.text()).toContain('no longer published');
  });

  test('an expired report cannot be emailed either (AC3)', async ({ request }) => {
    await signIn(request);
    const slug = await seedReport({ expiresAt: new Date('2026-01-01T00:00:00Z') });
    const res = await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } });
    expect(res.status()).toBe(410);
    expect(await res.text()).toContain('retention window');
  });

  test('a slug that was never issued is answered as such', async ({ request }) => {
    await signIn(request);
    const res = await request.post(`/r/${randomSlug()}/email`, { headers: { Origin: ORIGIN } });
    expect(res.status()).toBe(404);
    expect(await res.text()).toContain('No report at this address');
  });

  test('a live report passes every gate and reports the storage failure honestly', async ({
    request,
  }) => {
    await signIn(request);
    const slug = await seedReport({ expiresAt: new Date('2099-01-01T00:00:00Z') });
    const res = await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } });
    // 502 unfetchable is the boundary this suite can reach: origin, session,
    // rate limit and availability all passed, and the blob then did not resolve.
    expect(res.status()).toBe(502);
    expect(await res.text()).toContain('could not be loaded');
  });

  test('caps archives per account and says so rather than failing silently', async ({ request }) => {
    await signIn(request);
    const slug = await seedReport({ expiresAt: new Date('2099-01-01T00:00:00Z') });
    let sawLimit = false;
    // The ceiling is 10/hour; the eleventh must be refused. Every attempt before
    // it reaches the storage failure, which still counts against the limit —
    // that is deliberate, since the expensive work has already been done.
    for (let i = 0; i < 12; i += 1) {
      const res = await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } });
      if (res.status() === 429) {
        sawLimit = true;
        expect(await res.text()).toContain('That is enough archives for now');
        break;
      }
    }
    expect(sawLimit).toBe(true);
  });

  test('the result document has no form on it and cannot resubmit itself', async ({ request }) => {
    const slug = await seedReport();
    const body = await (await request.post(`/r/${slug}/email`, { headers: { Origin: ORIGIN } })).text();
    expect(body).not.toContain('<form');
    expect(body).not.toContain('<script');
  });
});

// ---------------------------------------------------------------------------
// AC2 / AC4 — the device route
// ---------------------------------------------------------------------------

test.describe('zip by email, from a paired device', () => {
  test('requires a device credential', async ({ request }) => {
    const slug = await seedReport();
    expect((await request.post(`/api/reports/${slug}/email`)).status()).toBe(401);
  });

  test('refuses a body that names a recipient (AC2)', async ({ request }) => {
    const device = await pairDevice(request);
    const slug = await seedReport({ owner: device });
    for (const data of [
      { to: 'attacker@example.com' },
      { email: 'attacker@example.com' },
      { cc: 'attacker@example.com' },
    ]) {
      const res = await request.post(`/api/reports/${slug}/email`, {
        headers: auth(device),
        data,
      });
      // 400, not a 200 that quietly ignored the field: a caller told "sent" has
      // been told their address was honoured.
      expect(res.status()).toBe(400);
      expect(await res.text()).toContain('to no other address');
    }
  });

  test('an unclaimed device is unaddressable, not a delivered send (AC4)', async ({ request }) => {
    const device = await pairDevice(request);
    const slug = await seedReport({ owner: device });
    const res = await request.post(`/api/reports/${slug}/email`, { headers: auth(device) });
    expect(res.status()).toBe(202);
    const body = (await res.json()) as { ok: boolean; unaddressable: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.unaddressable).toBe(true);
    expect(body.reason).toContain('No account has claimed this device');
  });

  test('a claimed device may email its own report, and gets no further than storage', async ({
    request,
  }) => {
    await signIn(request);
    const device = await pairDevice(request);
    await claim(request, device);

    const slug = await seedReport({ owner: device, expiresAt: new Date('2099-01-01T00:00:00Z') });
    const res = await request.post(`/api/reports/${slug}/email`, { headers: auth(device) });
    // Past unaddressable, past ownership, past availability — stopped by the
    // blob that does not resolve, which is the honest ceiling of this harness.
    expect(res.status()).toBe(502);
  });

  test('another device’s report is answered exactly as one that never existed', async ({
    request,
  }) => {
    await signIn(request);
    const device = await pairDevice(request);
    await claim(request, device);

    const theirs = await seedReport(); // owned by a stranger
    const foreign = await request.post(`/api/reports/${theirs}/email`, { headers: auth(device) });
    const absent = await request.post(`/api/reports/${randomSlug()}/email`, {
      headers: auth(device),
    });

    // Identical answers. A distinct 403 would make this endpoint an ownership
    // oracle over the whole slug space.
    expect(foreign.status()).toBe(404);
    expect(absent.status()).toBe(404);
    expect(await foreign.text()).toBe(await absent.text());
  });

  test('a claimed device cannot email its own withdrawn report (AC3)', async ({ request }) => {
    await signIn(request);
    const device = await pairDevice(request);
    await claim(request, device);

    const slug = await seedReport({ owner: device, status: 'revoked', revokedAt: new Date() });
    const res = await request.post(`/api/reports/${slug}/email`, { headers: auth(device) });
    expect(res.status()).toBe(410);
  });

  test('caps archives per device', async ({ request }) => {
    const device = await pairDevice(request);
    const slug = await seedReport({ owner: device });
    let sawLimit = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await request.post(`/api/reports/${slug}/email`, { headers: auth(device) });
      if (res.status() === 429) {
        sawLimit = true;
        break;
      }
    }
    expect(sawLimit).toBe(true);
  });
});
