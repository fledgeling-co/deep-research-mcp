import { test, expect, type APIRequestContext } from '@playwright/test';
import mongoose, { type Connection } from 'mongoose';
import Redis from 'ioredis';

// Acceptance suite for DOS-reports, against a running app and a real database.
//
// Needs Mongo and Redis (see playwright.config.ts for the two docker lines).
//
// SCOPE, stated rather than implied. Everything here is exercised end to end
// except the 200 render of a published report, which needs the artifact bytes
// to come back from Vercel Blob — there is no local Blob emulator, and adding a
// test-only bypass to `isBlobUrl` would weaken the SSRF guard that is the whole
// point of that function. So a seeded report whose blob does not resolve proves
// the availability gate PASSED and storage then failed (502), and the markup of
// the 200 page is covered precisely by the 34 unit tests in
// app/r/[slug]/document.test.tsx.

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6399';
const MONGODB_URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27099/dossier_e2e';

// Fixtures are seeded through mongoose's own connection rather than the raw
// driver. mongoose is a declared dependency; `mongodb` is only present because
// mongoose brings it, and importing a package you did not declare is the kind of
// thing that works locally and breaks the moment the resolver gets stricter.
//
// The app's models are NOT imported here: they carry `import 'server-only'`, and
// a fixture that went through them would be testing the schema against itself
// rather than testing what the routes do with what is actually in the database.
let connection: Connection;

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const randomSlug = (): string =>
  Array.from({ length: 22 }, () => B64URL[Math.floor(Math.random() * B64URL.length)]).join('');

/** A blob URL of the right SHAPE that does not resolve — enough for every state below. */
const blobUrl = (name: string): string =>
  `https://e2e0000000000000.public.blob.vercel-storage.com/reports/e2e/${name}`;

type SeedOptions = {
  /** The paired device the report belongs to. Defaults to one nobody holds. */
  owner?: Pick<PairedDevice, 'deviceId' | 'fleetId'>;
  status?: 'published' | 'revoked';
  revokedAt?: Date | null;
  expiresAt?: Date | null;
};

/** An owner no test holds the credential for — used for "someone else's report". */
const strangerOwner = (): Pick<PairedDevice, 'deviceId' | 'fleetId'> => ({
  deviceId: `dev_${randomSlug().slice(0, 16)}`,
  fleetId: `fleet-${randomSlug().slice(0, 8)}`,
});

async function seedReport(options: SeedOptions = {}): Promise<string> {
  const slug = randomSlug();
  const owner = options.owner ?? strangerOwner();
  await connection.collection('reports').insertOne({
    slug,
    deviceId: owner.deviceId,
    fleetId: owner.fleetId,
    userId: null,
    title: 'Vector DB memory claims, vendor by vendor',
    summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
    panel: ['gemini', 'perplexity', 'openai'],
    sourceCount: 41,
    domainCount: 23,
    citationsCheckedAt: new Date('2026-08-08T00:00:00Z'),
    sources: [{ n: 4, label: 'ANN-benchmarks', kind: 'benchmark', live: true }],
    artifacts: {
      source: {
        pathname: 'reports/e2e/u/source.md',
        url: blobUrl('source.md'),
        size: 1024,
        contentType: 'text/markdown',
      },
      distilled: {
        pathname: 'reports/e2e/u/distilled.md',
        url: blobUrl('distilled.md'),
        size: 512,
        contentType: 'text/markdown',
      },
      html: {
        pathname: 'reports/e2e/u/html.html',
        url: blobUrl('html.html'),
        size: 2048,
        contentType: 'text/html',
      },
    },
    status: options.status ?? 'published',
    publishedAt: new Date('2026-08-01T00:00:00Z'),
    revokedAt: options.revokedAt ?? null,
    expiresAt: options.expiresAt ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return slug;
}

/**
 * A device identity, obtained the way the product actually obtains one.
 *
 * There is no report-specific device registration any more: ORCHESTRATOR.md
 * § ARBITRATION gave the device vocabulary to `packages/contract`, so a report
 * owner is a device paired through `apps/api`. These helpers drive the real
 * pairing endpoints rather than a test-only shortcut, which is what makes
 * "ownership survives" mean something.
 */
type PairedDevice = { deviceId: string; fleetId: string; credential: string };

const API_BASE = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;

async function pairDevice(request: APIRequestContext): Promise<PairedDevice> {
  // An unauthenticated issue creates a fleet; the caller then redeems its own
  // code, which is exactly how a first Mac — or the browser — bootstraps.
  const issued = await request.post(`${API_BASE}/v1/pairing/codes`, {
    data: { transport: 'cloud' },
  });
  expect(issued.status()).toBe(201);
  const { code } = (await issued.json()) as { code: string };

  const redeemed = await request.post(`${API_BASE}/v1/pairing/redeem`, {
    data: {
      code,
      kind: 'mac',
      name: 'E2E publisher',
      // Unique per device: the redeem lockout counts against this, and a shared
      // value would lock the suite out of its own fixtures after five pairings.
      installationId: `e2e-${randomSlug()}`,
    },
  });
  expect(redeemed.status()).toBe(200);
  const body = (await redeemed.json()) as
    | { ok: true; fleetId: string; device: { id: string }; credential: string }
    | { ok: false; message: string };
  if (!body.ok) throw new Error(`pairing failed: ${body.message}`);

  return { deviceId: body.device.id, fleetId: body.fleetId, credential: body.credential };
}

const auth = (d: PairedDevice): Record<string, string> => ({
  Authorization: `Bearer ${d.credential}`,
});

test.beforeAll(async () => {
  connection = await mongoose.createConnection(MONGODB_URI).asPromise();
});

/**
 * Clear the per-device upload-token counter between tests.
 *
 * The per-IP registration limit this used to reset no longer exists — device
 * registration went with the device table. What remains is the upload-token
 * ceiling, which is per device and therefore already independent per test; the
 * reset is kept so a rerun against a warm Redis starts clean rather than
 * inheriting a previous run's count.
 */
test.beforeEach(async () => {
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
  try {
    await redis.connect();
    const keys = await redis.keys('device:upload-token:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
});

test.afterAll(async () => {
  await connection?.close();
});

// ---------------------------------------------------------------------------
// AC1 / AC6 — the public page and the states it can be in
// ---------------------------------------------------------------------------

test.describe('the published report URL', () => {
  test('a well-formed but unissued slug says nothing was ever published here (AC6)', async ({
    request,
  }) => {
    const res = await request.get(`/r/${randomSlug()}`);
    expect(res.status()).toBe(404);
    const body = await res.text();
    expect(body).toContain('No report at this address');
    expect(body).toContain('HTTP 404');
  });

  test('a malformed slug is answered identically, without reaching the database', async ({
    request,
  }) => {
    for (const bad of ['short', '../../etc/passwd', 'a'.repeat(40)]) {
      const res = await request.get(`/r/${encodeURIComponent(bad)}`);
      expect(res.status()).toBe(404);
    }
  });

  test('a withdrawn report says a human withdrew it, and when (AC6)', async ({ request }) => {
    const slug = await seedReport({
      status: 'revoked',
      revokedAt: new Date('2026-08-08T00:00:00Z'),
    });
    const res = await request.get(`/r/${slug}`);
    expect(res.status()).toBe(410);
    const body = await res.text();
    expect(body).toContain('This report is no longer published');
    expect(body).toContain('withdrew it on 8 August 2026');
    // Not a 404 pretending it never existed.
    expect(body).not.toContain('No report at this address');
  });

  test('an expired report says it aged out, and what would have kept it (AC6)', async ({
    request,
  }) => {
    const slug = await seedReport({ expiresAt: new Date('2026-01-01T00:00:00Z') });
    const res = await request.get(`/r/${slug}`);
    expect(res.status()).toBe(410);
    const body = await res.text();
    expect(body).toContain('passed its retention window');
    expect(body).toContain('Claiming reports to an account is what keeps them');
  });

  test('withdrawal outranks expiry — a reader is told what actually happened', async ({
    request,
  }) => {
    const slug = await seedReport({
      status: 'revoked',
      revokedAt: new Date('2026-08-08T00:00:00Z'),
      expiresAt: new Date('2026-01-01T00:00:00Z'),
    });
    const body = await (await request.get(`/r/${slug}`)).text();
    expect(body).toContain('no longer published');
    expect(body).not.toContain('retention window');
  });

  test('a live report passes the availability gate and reports a storage failure honestly', async ({
    request,
  }) => {
    // The blob URL is well-formed and does not resolve, so this is the exact
    // boundary: availability said yes, storage said no.
    const slug = await seedReport({ expiresAt: new Date('2099-01-01T00:00:00Z') });
    const res = await request.get(`/r/${slug}`);
    expect(res.status()).toBe(502);
    const body = await res.text();
    expect(body).toContain('could not be loaded');
    expect(body).toContain('has not been withdrawn');
  });

  test('is readable with no session, no account and no device credential (AC1)', async ({
    request,
  }) => {
    const slug = await seedReport({ status: 'revoked' });
    const res = await request.get(`/r/${slug}`);
    // A 410 is a real answer from the public page: it was served without any
    // credential at all, which is what AC1 asserts about this surface.
    expect(res.status()).toBe(410);
    expect(res.headers()['set-cookie']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// AC8 / AC4 — the security posture of the public surface
// ---------------------------------------------------------------------------

test.describe('the public surface is locked down', () => {
  test('serves a deny-by-default CSP with no script permitted at all (AC8)', async ({ request }) => {
    const res = await request.get(`/r/${randomSlug()}`);
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toContain('script-src');
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expect(res.headers()['referrer-policy']).toBe('no-referrer');
  });

  test('ships no JavaScript to the reader of a document', async ({ request }) => {
    const slug = await seedReport({ status: 'revoked' });
    const body = await (await request.get(`/r/${slug}`)).text();
    expect(body).not.toContain('<script');
  });

  test('never exposes a blob pathname or URL to a reader (AC4)', async ({ request }) => {
    const slug = await seedReport({ status: 'revoked' });
    const body = await (await request.get(`/r/${slug}`)).text();
    expect(body).not.toContain('blob.vercel-storage.com');
  });

  test('keeps report pages out of search indexes', async ({ request }) => {
    const body = await (await request.get(`/r/${randomSlug()}`)).text();
    expect(body).toContain('noindex');
  });
});

// ---------------------------------------------------------------------------
// AC2 / AC6 — the download routes
// ---------------------------------------------------------------------------

test.describe('downloads', () => {
  test('refuse a kind that is not one of the three', async ({ request }) => {
    const slug = await seedReport();
    expect((await request.get(`/r/${slug}/download/pdf`)).status()).toBe(404);
    expect((await request.get(`/r/${slug}/download/../../etc/passwd`)).status()).toBe(404);
  });

  test('a withdrawn report withdraws its files with it (AC6)', async ({ request }) => {
    const slug = await seedReport({ status: 'revoked', revokedAt: new Date() });
    for (const kind of ['source', 'distilled', 'html']) {
      const res = await request.get(`/r/${slug}/download/${kind}`);
      // The same availability decision the page ran. A withdrawn report that
      // 410s on the page and still streams bytes here is the split-brain the
      // single loader exists to prevent.
      expect(res.status()).toBe(410);
    }
  });

  test('an expired report withdraws its files too', async ({ request }) => {
    const slug = await seedReport({ expiresAt: new Date('2026-01-01T00:00:00Z') });
    for (const kind of ['source', 'distilled', 'html']) {
      expect((await request.get(`/r/${slug}/download/${kind}`)).status()).toBe(410);
    }
  });

  test('an unknown slug 404s on every kind', async ({ request }) => {
    const slug = randomSlug();
    for (const kind of ['source', 'distilled', 'html']) {
      expect((await request.get(`/r/${slug}/download/${kind}`)).status()).toBe(404);
    }
  });
});

// ---------------------------------------------------------------------------
// AC3 / AC7 — the device API and its authorisation
// ---------------------------------------------------------------------------

test.describe('report ownership by a paired device', () => {
  test('a device pairs with no account and owns reports by that id (AC3)', async ({ request }) => {
    const a = await pairDevice(request);
    // The contract's id shape, not a second one minted by this app. There is no
    // report-specific device registration to test any more, and that is the
    // point of the arbitration: one device identity in the product.
    expect(a.deviceId).toMatch(/^dev_[A-Za-z0-9_-]{16}$/);
    expect(a.fleetId).not.toHaveLength(0);

    // No session, no account, no cookie — just the pairing credential.
    const res = await request.get('/api/reports', { headers: auth(a) });
    expect(res.status()).toBe(200);
  });

  test('the removed registration endpoint is gone, not merely unused', async ({ request }) => {
    // A leftover POST here would be the second device table growing back.
    const res = await request.post('/api/devices');
    expect(res.status()).toBe(405);
  });

  test('refuses to list reports without a credential (AC7)', async ({ request }) => {
    expect((await request.get('/api/reports')).status()).toBe(401);
  });

  test('refuses a malformed or wrong credential without saying which (AC7)', async ({ request }) => {
    const real = await pairDevice(request);
    // A credential of the right SHAPE that was never issued, and one that was
    // issued to nobody. Both must answer identically to a valid one's owner.
    const unknown = `Bearer ${real.credential.slice(0, -4)}AAAA`;
    for (const header of ['Bearer nonsense', unknown, 'Basic abc']) {
      const res = await request.get('/api/reports', { headers: { Authorization: header } });
      // One generic 401 for every failure — no oracle distinguishing an unknown
      // device from a wrong credential.
      expect(res.status()).toBe(401);
      expect(await res.text()).toContain('Unauthorised');
    }
  });

  test('lists only this device’s own reports (AC3, AC7)', async ({ request }) => {
    const a = await pairDevice(request);
    const b = await pairDevice(request);

    const mine = await seedReport({ owner: a });
    const theirs = await seedReport();

    const res = await request.get('/api/reports', { headers: auth(a) });
    expect(res.status()).toBe(200);
    const { reports } = (await res.json()) as { reports: { slug: string; url: string }[] };
    const slugs = reports.map((r) => r.slug);
    expect(slugs).toContain(mine);
    expect(slugs).not.toContain(theirs);

    // Device B, with a valid credential of its own, still sees neither.
    const other = await request.get('/api/reports', { headers: auth(b) });
    const body = (await other.json()) as { reports: { slug: string }[] };
    expect(body.reports.map((r) => r.slug)).not.toContain(mine);
  });

  test('never serialises a blob URL into the list response (AC4)', async ({ request }) => {
    const a = await pairDevice(request);
    await seedReport({ owner: a });
    const body = await (await request.get('/api/reports', { headers: auth(a) })).text();
    expect(body).not.toContain('blob.vercel-storage.com');
  });
});

// ---------------------------------------------------------------------------
// AC6 / AC7 — revocation
// ---------------------------------------------------------------------------

test.describe('revocation', () => {
  test('a device can withdraw its own report, and the page goes 410 (AC6)', async ({ request }) => {
    const a = await pairDevice(request);
    const slug = await seedReport({ owner: a });

    // Live beforehand: 502 is the storage failure, which means it was readable.
    expect((await request.get(`/r/${slug}`)).status()).toBe(502);

    const res = await request.post(`/api/reports/${slug}/revoke`, { headers: auth(a) });
    expect(res.status()).toBe(200);

    const after = await request.get(`/r/${slug}`);
    expect(after.status()).toBe(410);
    expect(await after.text()).toContain('no longer published');
  });

  test('another device gets the same 404 as a slug that does not exist (AC7)', async ({
    request,
  }) => {
    const a = await pairDevice(request);
    const b = await pairDevice(request);
    const slug = await seedReport({ owner: a });

    const foreign = await request.post(`/api/reports/${slug}/revoke`, { headers: auth(b) });
    const absent = await request.post(`/api/reports/${randomSlug()}/revoke`, { headers: auth(b) });
    // Identical answers. A distinct 403 would confirm which slugs are real.
    expect(foreign.status()).toBe(404);
    expect(absent.status()).toBe(404);
    expect(await foreign.text()).toBe(await absent.text());

    // And it is genuinely still published.
    expect((await request.get(`/r/${slug}`)).status()).toBe(502);
  });

  test('revoking twice does not move the date the reader is shown', async ({ request }) => {
    const a = await pairDevice(request);
    const slug = await seedReport({ owner: a });

    expect((await request.post(`/api/reports/${slug}/revoke`, { headers: auth(a) })).status()).toBe(
      200,
    );
    const first = await connection.collection('reports').findOne({ slug });
    expect((await request.post(`/api/reports/${slug}/revoke`, { headers: auth(a) })).status()).toBe(
      404,
    );
    const second = await connection.collection('reports').findOne({ slug });
    expect(second!.revokedAt).toEqual(first!.revokedAt);
  });

  test('requires a credential', async ({ request }) => {
    const slug = await seedReport();
    expect((await request.post(`/api/reports/${slug}/revoke`)).status()).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// AC7 — publishing refuses what it cannot vouch for
// ---------------------------------------------------------------------------

test.describe('publishing', () => {
  const body = {
    title: 'A title',
    summary: 'A summary',
    panel: ['gemini'],
    sourceCount: 3,
    domainCount: 2,
    citationsCheckedAt: null,
    sources: [],
    artifacts: {
      source: { url: 'https://x.public.blob.vercel-storage.com/reports/a/b/source.md' },
      distilled: { url: 'https://x.public.blob.vercel-storage.com/reports/a/b/distilled.md' },
      html: { url: 'https://x.public.blob.vercel-storage.com/reports/a/b/html.html' },
    },
  };

  test('requires a device credential', async ({ request }) => {
    expect((await request.post('/api/reports', { data: body })).status()).toBe(401);
  });

  test('refuses a URL that is not in our own blob store — the SSRF guard', async ({ request }) => {
    const a = await pairDevice(request);
    for (const url of [
      'https://evil.example/payload.md',
      'http://169.254.169.254/latest/meta-data/',
      'https://evil.com/?x=.blob.vercel-storage.com',
    ]) {
      const res = await request.post('/api/reports', {
        headers: auth(a),
        data: { ...body, artifacts: { ...body.artifacts, source: { url } } },
      });
      // Rejected at the Zod boundary or by head() — either way, never stored.
      expect([400, 403]).toContain(res.status());
    }
  });

  test('refuses a body with unknown fields or missing artifacts', async ({ request }) => {
    const a = await pairDevice(request);
    for (const data of [
      { ...body, unexpected: true },
      { ...body, artifacts: { source: body.artifacts.source } },
      { ...body, title: '' },
      {},
    ]) {
      const res = await request.post('/api/reports', { headers: auth(a), data });
      expect(res.status()).toBe(400);
    }
  });

  test('refuses an upload token for a pathname outside the device’s own prefix', async ({
    request,
  }) => {
    const a = await pairDevice(request);
    const res = await request.post('/api/reports/upload-token', {
      headers: auth(a),
      data: {
        type: 'blob.generate-client-token',
        payload: {
          pathname: `reports/dev_${'Z'.repeat(16)}/${'u'.repeat(22)}/source.md`,
          multipart: false,
          clientPayload: null,
        },
      },
    });
    // Another device's prefix: this is the check that makes report theft
    // impossible at register time.
    expect(res.status()).toBe(403);
  });

  test('refuses an upload token without a credential', async ({ request }) => {
    const res = await request.post('/api/reports/upload-token', {
      data: {
        type: 'blob.generate-client-token',
        payload: { pathname: 'reports/x/y/source.md', multipart: false, clientPayload: null },
      },
    });
    expect(res.status()).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// AC6 — claiming
// ---------------------------------------------------------------------------

test.describe('claiming reports to an account', () => {
  test('requires both a session and a device credential', async ({ request }) => {
    const a = await pairDevice(request);
    // Device credential but no session.
    expect((await request.post('/api/reports/claim', { headers: auth(a) })).status()).toBe(401);
    // Neither.
    expect((await request.post('/api/reports/claim')).status()).toBe(401);
  });
});
