import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  fetchArtifactText,
  isFresh,
  MAX_BODY_BYTES,
  REQUEST_SKEW_MS,
  reportBodyRequestSchema,
  signReportBodyRequest,
  verifyReportBodyRequest,
} from './fleet-body';

const SECRET = 'a-test-secret-for-the-internal-report-hop';

describe('the internal hop signature', () => {
  it('round-trips over the exact bytes', () => {
    const raw = JSON.stringify({ slug: 'abc', kind: 'source' });
    expect(verifyReportBodyRequest(raw, SECRET, signReportBodyRequest(raw, SECRET))).toBe(true);
  });

  it('refuses a signature made with a different secret', () => {
    const raw = '{"slug":"abc"}';
    expect(verifyReportBodyRequest(raw, SECRET, signReportBodyRequest(raw, 'other'))).toBe(false);
  });

  it('refuses a signature over different bytes', () => {
    // The property that makes signing the RAW body worth the awkwardness: a
    // re-serialisation with the keys in another order is a different message.
    const signed = signReportBodyRequest('{"a":1,"b":2}', SECRET);
    expect(verifyReportBodyRequest('{"b":2,"a":1}', SECRET, signed)).toBe(false);
  });

  it('refuses a truncated signature by returning false, not by throwing', () => {
    // `timingSafeEqual` throws on a length mismatch. Without the length check
    // first, a one-character signature is a 500 rather than a 401 — and a
    // distinguishable one, which is an oracle.
    const raw = '{"slug":"abc"}';
    const full = signReportBodyRequest(raw, SECRET);
    expect(() => verifyReportBodyRequest(raw, SECRET, full.slice(0, 10))).not.toThrow();
    expect(verifyReportBodyRequest(raw, SECRET, full.slice(0, 10))).toBe(false);
    expect(verifyReportBodyRequest(raw, SECRET, '')).toBe(false);
    expect(verifyReportBodyRequest(raw, SECRET, `${full}0`)).toBe(false);
  });
});

describe('freshness', () => {
  const NOW = 1_700_000_000_000;

  it('accepts a request inside the window', () => {
    expect(isFresh(NOW, NOW)).toBe(true);
    expect(isFresh(NOW - REQUEST_SKEW_MS + 1, NOW)).toBe(true);
  });

  it('refuses a stale request', () => {
    expect(isFresh(NOW - REQUEST_SKEW_MS - 1, NOW)).toBe(false);
  });

  it('refuses a FUTURE request as firmly as a stale one', () => {
    // An attacker who can choose the timestamp would otherwise mint a request
    // valid for as long as they like, which is the replay this bound exists
    // to stop.
    expect(isFresh(NOW + REQUEST_SKEW_MS + 1, NOW)).toBe(false);
    expect(isFresh(NOW + 86_400_000, NOW)).toBe(false);
  });

  it('refuses a timestamp that is not a finite number', () => {
    expect(isFresh(Number.NaN, NOW)).toBe(false);
    expect(isFresh(Number.POSITIVE_INFINITY, NOW)).toBe(false);
  });
});

describe('the request schema', () => {
  const VALID = { slug: 'abc', kind: 'source', fleetId: 'flt_1', issuedAt: 1_700_000_000_000 };

  it('accepts the two markdown kinds and refuses html', () => {
    expect(reportBodyRequestSchema.safeParse(VALID).success).toBe(true);
    expect(reportBodyRequestSchema.safeParse({ ...VALID, kind: 'distilled' }).success).toBe(true);
    // The rendered report is untrusted client-generated HTML served under a
    // sandbox CSP. It is linked, never returned as text.
    expect(reportBodyRequestSchema.safeParse({ ...VALID, kind: 'html' }).success).toBe(false);
  });

  it('refuses an unexpected field rather than ignoring it', () => {
    // `.strict()`. A field nobody expected arriving inside a signed body is a
    // sign the two sides disagree about the wire, and silently dropping it is
    // how that disagreement ships.
    expect(reportBodyRequestSchema.safeParse({ ...VALID, deviceId: 'dev_x' }).success).toBe(false);
  });

  it('requires the fleet id and the timestamp', () => {
    for (const missing of ['fleetId', 'issuedAt', 'slug', 'kind'] as const) {
      const body: Record<string, unknown> = { ...VALID };
      delete body[missing];
      expect(reportBodyRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('bounds every string', () => {
    expect(reportBodyRequestSchema.safeParse({ ...VALID, slug: 'x'.repeat(65) }).success).toBe(false);
    expect(reportBodyRequestSchema.safeParse({ ...VALID, fleetId: 'x'.repeat(65) }).success).toBe(
      false,
    );
  });
});

describe('fetching the artifact bytes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(impl: (url: string) => Promise<Response> | Response): void {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => Promise.resolve(impl(url))),
    );
  }

  it('returns the text', async () => {
    stubFetch(() => new Response('# a report', { status: 200 }));
    await expect(fetchArtifactText('https://example.test/a')).resolves.toEqual({
      ok: true,
      text: '# a report',
    });
  });

  it('reports a non-ok response as unreachable rather than as empty text', async () => {
    // An empty 200 would look to a reader like a report with nothing in it.
    stubFetch(() => new Response('gone', { status: 404 }));
    await expect(fetchArtifactText('https://example.test/a')).resolves.toEqual({
      ok: false,
      reason: 'unreachable',
    });
  });

  it('reports a thrown fetch as unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('socket hang up'))),
    );
    await expect(fetchArtifactText('https://example.test/a')).resolves.toEqual({
      ok: false,
      reason: 'unreachable',
    });
  });

  it('refuses an oversized artifact on the declared length, before buffering it', async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        seen.push(url);
        return Promise.resolve(
          new Response('short', {
            status: 200,
            headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
          }),
        );
      }),
    );
    await expect(fetchArtifactText('https://example.test/a')).resolves.toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(seen).toHaveLength(1);
  });

  it('still refuses an oversized artifact that declared no length', async () => {
    // Chunked responses carry no Content-Length, so the header check is an
    // early exit rather than the guarantee.
    stubFetch(() => new Response('x'.repeat(200), { status: 200 }));
    await expect(fetchArtifactText('https://example.test/a', 100)).resolves.toEqual({
      ok: false,
      reason: 'too-large',
    });
  });
});
