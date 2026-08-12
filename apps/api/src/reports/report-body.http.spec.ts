import { createHmac } from 'node:crypto';
import { HttpReportBody, signReportBody } from './report-body.http';

/**
 * The signed hop, without a network.
 *
 * Every case here is about the request this adapter SENDS or the answer it
 * maps, because those are the two things that can be wrong in a way no other
 * gate would see: a signature over the wrong bytes fails only against the real
 * web app, and a status collapsed into the wrong outcome shows up as a reader
 * displaying the wrong sentence.
 */
describe('HttpReportBody', () => {
  const REQUEST = { slug: 'a'.repeat(22), kind: 'distilled' as const, fleetId: 'flt_abc' };

  const realFetch = global.fetch;
  let sent: { url: string; init: RequestInit } | null;

  beforeEach(() => {
    sent = null;
    process.env.WEB_INTERNAL_URL = 'https://web.test/';
    process.env.INTERNAL_REPORT_SECRET = 'the-report-secret';
  });

  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.WEB_INTERNAL_URL;
    delete process.env.INTERNAL_REPORT_SECRET;
  });

  function respondWith(status: number, body: unknown): void {
    global.fetch = jest.fn((url: string, init: RequestInit) => {
      sent = { url, init };
      return Promise.resolve(
        new Response(body === null ? null : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;
  }

  it('signs the exact bytes it sends', async () => {
    respondWith(200, { text: 'hi', totalChars: 2, truncated: false, truncationNote: null });
    await new HttpReportBody().read(REQUEST);

    const body = sent!.init.body as string;
    const signature = (sent!.init.headers as Record<string, string>)['x-dossier-signature'];
    // Recomputed here from the literal bytes that went out. If the adapter ever
    // signed a re-serialised object, this passes locally and fails against the
    // real app intermittently, which is the trap CP §4 A08 names.
    expect(createHmac('sha256', 'the-report-secret').update(body).digest('hex')).toBe(signature);
    expect(signReportBody(body, 'the-report-secret')).toBe(signature);
  });

  it('sends the fleet id and a fresh timestamp, and never a credential', async () => {
    respondWith(200, { text: 'hi', totalChars: 2, truncated: false, truncationNote: null });
    const before = Date.now();
    await new HttpReportBody().read(REQUEST);

    const body = JSON.parse(sent!.init.body as string) as Record<string, unknown>;
    expect(body.fleetId).toBe('flt_abc');
    expect(body.slug).toBe(REQUEST.slug);
    expect(body.kind).toBe('distilled');
    expect(typeof body.issuedAt).toBe('number');
    expect(body.issuedAt as number).toBeGreaterThanOrEqual(before);
    // The device credential stays in this process. A compromise of the internal
    // secret must yield fleet-scoped reads, not credentials.
    expect(JSON.stringify(body)).not.toMatch(/credential|authorization|bearer/i);
  });

  it('omits maxChars entirely when the caller did not choose one', async () => {
    // Rather than sending `undefined`, which JSON.stringify drops anyway but
    // which a `.strict()` schema on the other side would see as a present key
    // if it were ever sent as null.
    respondWith(200, { text: 'hi', totalChars: 2, truncated: false, truncationNote: null });
    await new HttpReportBody().read(REQUEST);
    expect('maxChars' in JSON.parse(sent!.init.body as string)).toBe(false);

    await new HttpReportBody().read({ ...REQUEST, maxChars: 5_000 });
    expect(JSON.parse(sent!.init.body as string).maxChars).toBe(5_000);
  });

  it('joins the base URL without doubling the slash', async () => {
    respondWith(200, { text: 'hi', totalChars: 2, truncated: false, truncationNote: null });
    await new HttpReportBody().read(REQUEST);
    expect(sent!.url).toBe('https://web.test/api/internal/report-body');
  });

  it('reports unconfigured, and issues no request at all, when the secret is unset', async () => {
    delete process.env.INTERNAL_REPORT_SECRET;
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({ outcome: 'unconfigured' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('reports unconfigured for an empty secret, not just a missing one', async () => {
    // A committed `.env.example` carries `INTERNAL_REPORT_SECRET=` — present and
    // empty — and an empty HMAC key is a valid key that signs nothing anyone
    // else would accept. CP §6.8 names this exact trap.
    process.env.INTERNAL_REPORT_SECRET = '';
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({ outcome: 'unconfigured' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('maps 404 to absent', async () => {
    respondWith(404, { error: 'No such report' });
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({ outcome: 'absent' });
  });

  it('carries the 410 state through, both ways', async () => {
    respondWith(410, { error: 'No longer served', state: 'expired' });
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({
      outcome: 'unavailable',
      state: 'expired',
    });

    respondWith(410, { error: 'No longer served', state: 'revoked' });
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({
      outcome: 'unavailable',
      state: 'revoked',
    });
  });

  it('falls back to revoked when a 410 carries no readable state', async () => {
    // The safer wrong sentence: telling someone their report expired when a
    // human pulled it sends them hunting for a retention setting.
    respondWith(410, { error: 'No longer served' });
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({
      outcome: 'unavailable',
      state: 'revoked',
    });
  });

  it('passes the truncation contract through, and nulls the note when not truncated', async () => {
    respondWith(200, {
      text: 'abc',
      totalChars: 9_999,
      truncated: true,
      truncationNote: 'Truncated: showing the first 3 of 9999 characters.',
      contentType: 'text/markdown; charset=utf-8',
    });
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({
      outcome: 'ok',
      kind: 'distilled',
      contentType: 'text/markdown; charset=utf-8',
      text: 'abc',
      totalChars: 9_999,
      truncated: true,
      truncationNote: 'Truncated: showing the first 3 of 9999 characters.',
    });
  });

  it('refuses to carry a note across a hop that says it did not truncate', async () => {
    // The contract's promise is "non-null exactly when truncated". This hop is
    // the one place that could break it, so it is forced here rather than
    // trusted.
    respondWith(200, {
      text: 'abc',
      totalChars: 3,
      truncated: false,
      truncationNote: 'a note that should not exist',
    });
    const result = await new HttpReportBody().read(REQUEST);
    expect(result).toMatchObject({ outcome: 'ok', truncated: false, truncationNote: null });
  });

  it('reports an unreadable 200 body as failed rather than as empty text', async () => {
    // An empty 200 would reach a reader as a report with nothing in it.
    respondWith(200, { totalChars: 0 });
    const result = await new HttpReportBody().read(REQUEST);
    expect(result.outcome).toBe('failed');
  });

  it('reports a thrown fetch as failed, carrying only the message', async () => {
    global.fetch = jest.fn(() =>
      Promise.reject(new Error('socket hang up')),
    ) as unknown as typeof fetch;
    await expect(new HttpReportBody().read(REQUEST)).resolves.toEqual({
      outcome: 'failed',
      reason: 'socket hang up',
    });
  });

  it('reports an unexpected status as failed without echoing the body', async () => {
    respondWith(500, { error: 'stack trace and secrets' });
    const result = await new HttpReportBody().read(REQUEST);
    expect(result).toEqual({ outcome: 'failed', reason: 'the report store answered 500' });
  });
});
