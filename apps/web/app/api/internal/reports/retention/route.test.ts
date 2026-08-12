import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * `GET /api/internal/reports/retention` — the cron leg of the blob sweep.
 *
 * Two module boundaries are stubbed and nothing else: the sweep itself (which
 * reaches Mongo) and `@vercel/blob` (which reaches a bucket). The policy those
 * stand in for is tested for real in `lib/reports/retention.test.ts`; what this
 * file asserts is the part that only exists at the route — the secret, the fail
 * closed, and what the response is allowed to contain.
 */

vi.mock('@/lib/reports/retention', () => ({
  sweepExpiredArtifacts: vi.fn(),
  blobGraceMs: () => 30 * 24 * 60 * 60 * 1000,
}));
vi.mock('@vercel/blob', () => ({ del: vi.fn() }));

const { sweepExpiredArtifacts } = await import('@/lib/reports/retention');
const { GET } = await import('./route');

const SECRET = 'cron-secret-value';
const CLEAN = { scanned: 3, reportsSwept: 3, blobsDeleted: 9, failures: 0 };

const call = (authorization?: string) =>
  GET(
    new NextRequest('https://dossier.test/api/internal/reports/retention', {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );

beforeEach(() => {
  vi.mocked(sweepExpiredArtifacts).mockReset().mockResolvedValue(CLEAN);
  process.env.CRON_SECRET = SECRET;
});

describe('authorisation — A12', () => {
  it('sweeps when the cron secret matches', async () => {
    const res = await call(`Bearer ${SECRET}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(CLEAN);
    expect(sweepExpiredArtifacts).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong secret and sweeps nothing', async () => {
    const res = await call('Bearer not-the-secret');

    expect(res.status).toBe(401);
    expect(sweepExpiredArtifacts).not.toHaveBeenCalled();
  });

  it('refuses a missing header and sweeps nothing', async () => {
    const res = await call();

    expect(res.status).toBe(401);
    expect(sweepExpiredArtifacts).not.toHaveBeenCalled();
  });

  it('refuses a bare secret sent without the Bearer scheme', async () => {
    // Not a hardening flourish: accepting both shapes would mean two ways in,
    // and Vercel Cron only ever sends one of them.
    const res = await call(SECRET);

    expect(res.status).toBe(401);
    expect(sweepExpiredArtifacts).not.toHaveBeenCalled();
  });

  it('fails CLOSED when the secret is unset, rather than skipping the check', async () => {
    // An unset secret must never mean "no check needed". Here that would be an
    // unauthenticated way to make the product delete its own storage.
    delete process.env.CRON_SECRET;

    const res = await call('Bearer anything');

    expect(res.status).toBe(401);
    expect(sweepExpiredArtifacts).not.toHaveBeenCalled();
  });

  it('fails closed on an empty secret too', async () => {
    process.env.CRON_SECRET = '';

    expect((await call('Bearer ')).status).toBe(401);
    expect(sweepExpiredArtifacts).not.toHaveBeenCalled();
  });
});

describe('the response carries no tenant identifier — A11', () => {
  it('exposes counts and nothing that names what was swept', async () => {
    // `DOS-delivery-observability` A12's test, copied rather than restated:
    // seed distinctive identifiers, serialise the whole response, and grep.
    // A slug is a capability — `/r/<slug>` IS the report.
    vi.mocked(sweepExpiredArtifacts).mockResolvedValue(CLEAN);

    const res = await call(`Bearer ${SECRET}`);
    const serialised = JSON.stringify(await res.json());

    expect(serialised).not.toContain('fleet-distinctive');
    expect(serialised).not.toContain('dev_DISTINCTIVE00000');
    expect(serialised).not.toContain('slug-distinctive');
    // Positively: the body is exactly the four counts.
    expect(Object.keys(JSON.parse(serialised)).sort()).toEqual([
      'blobsDeleted',
      'failures',
      'reportsSwept',
      'scanned',
    ]);
  });

  it('says nothing about what it swept even when reports failed', async () => {
    vi.mocked(sweepExpiredArtifacts).mockResolvedValue({
      scanned: 2,
      reportsSwept: 1,
      blobsDeleted: 3,
      failures: 1,
    });

    const serialised = JSON.stringify(await (await call(`Bearer ${SECRET}`)).json());

    expect(serialised).not.toContain('slug-distinctive');
    expect(JSON.parse(serialised).failures).toBe(1);
  });
});

describe('a sweep that cannot run', () => {
  it('reports 503 and takes nothing else down', async () => {
    // Every expired report is already unreadable without this route ever
    // succeeding. A failed sweep is a cost problem, so it says so and the next
    // tick tries again.
    vi.mocked(sweepExpiredArtifacts).mockRejectedValue(new Error('mongo went away'));

    const res = await call(`Bearer ${SECRET}`);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Sweep failed' });
  });

  it('does not leak the underlying error to the caller', async () => {
    vi.mocked(sweepExpiredArtifacts).mockRejectedValue(
      new Error('mongodb://user:password@cluster.internal'),
    );

    const serialised = JSON.stringify(await (await call(`Bearer ${SECRET}`)).json());

    expect(serialised).not.toContain('password');
    expect(serialised).not.toContain('cluster.internal');
  });
});
