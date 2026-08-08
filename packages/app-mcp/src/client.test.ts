import { describe, expect, it, vi } from 'vitest';
import {
  API_URL_VAR,
  CLOUD_URL_VAR,
  CREDENTIAL_VAR,
  loadConfig,
  type AppConfig,
} from './config.js';
import {
  DossierClient,
  MAX_TEXT_BYTES,
  UnsafeSegmentError,
  safeSegment,
  type FetchLike,
} from './client.js';

const CREDENTIAL = 'cred_NEVERAPPEARSINOUTPUT0123456789';

function config(): AppConfig {
  return loadConfig({
    [CLOUD_URL_VAR]: 'http://localhost:3100',
    [API_URL_VAR]: 'http://localhost:3101',
    [CREDENTIAL_VAR]: CREDENTIAL,
  });
}

type Recorded = { url: string; init: RequestInit };

function stub(response: Response | Error): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  };
  return { fetch: fetchImpl, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('safeSegment', () => {
  it.each(['dr_8fe3a686', 'dev_AbCd0123efgh4567', 'gemini'])('accepts %s', (value) => {
    expect(safeSegment(value)).toBe(value);
  });

  // Narrowed rather than escaped: an escaped `../../admin` is still not the id
  // anyone meant, and the 404 it produces reads like missing data.
  it.each(['../../admin', 'a/b', 'a b', '', 'x'.repeat(129), 'run?id=1', '%2e%2e'])(
    'refuses %s before any request is built',
    (value) => {
      expect(() => safeSegment(value)).toThrow(UnsafeSegmentError);
    },
  );
});

describe('DossierClient routing and headers', () => {
  it('sends the credential as a bearer token, once', async () => {
    const { fetch, calls } = stub(json({ ok: true }));
    await new DossierClient(config(), fetch).json('/v1/fleet');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
  });

  it('routes to the api origin by default and the cloud origin on request', async () => {
    const { fetch, calls } = stub(json({}));
    const client = new DossierClient(config(), fetch);
    await client.json('/v1/fleet');
    await client.json('/api/reports', { origin: 'cloud' });
    expect(calls[0]?.url).toBe('http://localhost:3101/v1/fleet');
    expect(calls[1]?.url).toBe('http://localhost:3100/api/reports');
  });

  it('attaches a timeout signal to every request (CP §6.12)', async () => {
    const { fetch, calls } = stub(json({}));
    await new DossierClient(config(), fetch).json('/v1/fleet');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('serialises a body and sets the content type only when there is one', async () => {
    const { fetch, calls } = stub(json({}));
    const client = new DossierClient(config(), fetch);
    await client.json('/v1/runs', { method: 'POST', body: { question: 'why' } });
    await client.json('/v1/fleet');
    expect(calls[0]?.init.body).toBe('{"question":"why"}');
    expect((calls[0]?.init.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect((calls[1]?.init.headers as Record<string, string>)['content-type']).toBeUndefined();
  });
});

describe('DossierClient failure classification', () => {
  it('reads 401 and 403 as refused, and says what to check', async () => {
    for (const status of [401, 403]) {
      const { fetch } = stub(json({ error: 'Unauthorised' }, status));
      const result = await new DossierClient(config(), fetch).json('/v1/fleet');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.kind).toBe('refused');
      expect(result.message).toMatch(/DOSSIER_DEVICE_CREDENTIAL/);
    }
  });

  // The distinction this feature rests on (spec D6): a 404 from /v1/runs is
  // "DOS-run-lifecycle has not landed", which is a fact to state.
  it.each([404, 501])('reads %i as absent rather than as an error', async (status) => {
    const { fetch } = stub(new Response('no route', { status }));
    const result = await new DossierClient(config(), fetch).json('/v1/runs');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('absent');
    expect(result.message).toContain('/v1/runs');
  });

  it('separates a broken deployment from an unreachable one', async () => {
    const broken = await new DossierClient(config(), stub(new Response('boom', { status: 502 })).fetch).json(
      '/v1/fleet',
    );
    expect(broken.ok === false && broken.kind).toBe('upstream');

    const gone = await new DossierClient(
      config(),
      stub(Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' })).fetch,
    ).json('/v1/fleet');
    expect(gone.ok === false && gone.kind).toBe('unreachable');
    expect(gone.ok === false && gone.message).toMatch(/Could not reach http:\/\/localhost:3101/);
  });

  it('names the timeout as ours and names the knob that changes it', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    const result = await new DossierClient(config(), stub(timeout).fetch).json('/v1/fleet');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('unreachable');
    expect(result.message).toMatch(/DOSSIER_TIMEOUT_MS/);
  });

  it('reports a non-JSON body as unreadable rather than throwing', async () => {
    const { fetch } = stub(new Response('<html>hello</html>', { status: 200 }));
    const result = await new DossierClient(config(), fetch).json('/v1/fleet');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('unreadable');
    expect(result.message).toMatch(/not JSON/);
  });

  it('reads 429 as rejected, not as an outage', async () => {
    const { fetch } = stub(new Response('slow down', { status: 429 }));
    const result = await new DossierClient(config(), fetch).json('/v1/fleet');
    expect(result.ok === false && result.kind).toBe('rejected');
  });
});

// AC10. Every failure path builds a message; each one is checked, because a
// single interpolation of the wrong variable is all it takes.
describe('the credential never reaches a message', () => {
  const cases: Array<[string, Response | Error]> = [
    ['401', json({ error: 'no' }, 401)],
    ['404', new Response('no route', { status: 404 })],
    ['500', new Response('bang', { status: 500 })],
    ['429', new Response('slow', { status: 429 })],
    ['418', new Response('teapot', { status: 418 })],
    ['bad json', new Response('nope', { status: 200 })],
    ['network', new Error('connect ECONNREFUSED 127.0.0.1:3101')],
  ];

  it.each(cases)('%s', async (_name, response) => {
    const result = await new DossierClient(config(), stub(response).fetch).json('/v1/fleet');
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain(CREDENTIAL);
    expect(serialised).not.toContain('NEVERAPPEARSINOUTPUT');
  });

  /**
   * The negative control.
   *
   * Every assertion above is a `not.toContain` over a string this code happens
   * not to build, and a `not.toContain` passes just as cheerfully when the
   * detection is broken as when the code is clean. This asserts the detection
   * itself fires — the same serialisation, over a value that genuinely carries
   * the credential — so a future refactor cannot leave a guard that is
   * structurally incapable of failing.
   */
  it('the check itself fires when a credential really is present', () => {
    const leaky = { ok: false, kind: 'refused', message: `Bearer ${CREDENTIAL} was rejected` };
    expect(JSON.stringify(leaky)).toContain(CREDENTIAL);
  });
});

describe('text responses are bounded', () => {
  it('refuses a body whose declared length is over the ceiling, without reading it', async () => {
    const readBody = vi.fn();
    const oversized = new Response('short', {
      status: 200,
      headers: { 'content-length': String(MAX_TEXT_BYTES + 1) },
    });
    Object.defineProperty(oversized, 'text', { value: readBody });

    const result = await new DossierClient(config(), stub(oversized).fetch).text('/r/x/download/source');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('rejected');
    expect(readBody).not.toHaveBeenCalled();
  });

  // A chunked response declares no length, so the header alone makes the
  // ceiling advisory. This is the measurement.
  it('refuses an oversized body that declared no length', async () => {
    const body = 'x'.repeat(MAX_TEXT_BYTES + 10);
    const result = await new DossierClient(config(), stub(new Response(body)).fetch).text('/r/x/download/source');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('rejected');
  });

  it('returns text with its content type', async () => {
    const response = new Response('# Report\n', {
      status: 200,
      headers: { 'content-type': 'text/markdown; charset=utf-8' },
    });
    const result = await new DossierClient(config(), stub(response).fetch).text('/r/x/download/source');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.text).toBe('# Report\n');
    expect(result.value.contentType).toBe('text/markdown; charset=utf-8');
  });
});

describe('urlFor', () => {
  it('builds absolute URLs on the configured origins', () => {
    const client = new DossierClient(config(), stub(json({})).fetch);
    expect(client.urlFor('cloud', '/r/abc')).toBe('http://localhost:3100/r/abc');
    expect(client.urlFor('api', '/v1/fleet')).toBe('http://localhost:3101/v1/fleet');
  });
});
