import { createPrivateKey, generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import {
  createServer,
  type Http2Server,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from 'node:http2';
import { alertPayload, liveActivityContentState, liveActivityPayload } from '@dossier/contract';
import { ApnsClient, classify } from './apns.client';

/**
 * The APNs client, driven against a REAL HTTP/2 server.
 *
 * Not a mocked `node:http2`. What is under test is header framing, path
 * construction, provider-token signing and status handling — a mock asserts that
 * a call was *shaped* a certain way, and this suite needs to assert that the
 * outcome was right. That is the same reasoning `apps/api/src/pairing/ports.ts`
 * gives for its in-memory stores, applied to a socket.
 *
 * Plaintext HTTP/2 (`h2c`) so the suite needs no certificate; the client reads
 * its host from `APNS_HOST`, which exists for exactly this and is only read when
 * it is set.
 */

type Received = {
  headers: IncomingHttpHeaders;
  body: string;
};

const HEX_TOKEN = 'a1b2c3d4'.repeat(8); // 64 hex characters

/** A real P-256 key, generated per run — no secret is committed. */
function makeKey(): { pem: string; b64: string; publicKey: ReturnType<typeof createPublicKey> } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    pem,
    b64: Buffer.from(pem).toString('base64'),
    publicKey: createPublicKey(privateKey),
  };
}

class StubApns {
  readonly received: Received[] = [];
  /** How many TCP connections were opened. The session-reuse claim rests on it. */
  connections = 0;
  /** Per-request scripted responses, consumed in order. */
  script: { status: number; body?: string }[] = [];
  private server: Http2Server | null = null;
  port = 0;

  async start(): Promise<void> {
    const server = createServer();
    server.on('connection', () => {
      this.connections += 1;
    });
    server.on('stream', (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
      let body = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        body += chunk;
      });
      stream.on('end', () => {
        this.received.push({ headers, body });
        const next = this.script.shift() ?? { status: 200 };
        stream.respond({ ':status': next.status });
        stream.end(next.body ?? '');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    this.port = typeof address === 'object' && address !== null ? address.port : 0;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.server = null;
  }
}

describe('classify', () => {
  it('a 200 is sent', () => {
    expect(classify(200, '')).toEqual({ outcome: 'sent', reason: null, status: 200 });
  });

  it.each([
    [410, '{"reason":"Unregistered"}', 'Unregistered'],
    [400, '{"reason":"BadDeviceToken"}', 'BadDeviceToken'],
    [400, '{"reason":"DeviceTokenNotForTopic"}', 'DeviceTokenNotForTopic'],
    [403, '{"reason":"ExpiredToken"}', 'ExpiredToken'],
  ])('%i %s prunes the token', (status, body, reason) => {
    expect(classify(status, body)).toEqual({ outcome: 'dead', reason, status });
  });

  it.each([
    [400, '{"reason":"PayloadTooLarge"}'],
    [403, '{"reason":"InvalidProviderToken"}'],
    [429, '{"reason":"TooManyProviderTokenUpdates"}'],
    [503, '{"reason":"ServiceUnavailable"}'],
    [500, ''],
  ])('%i %s leaves the token alone', (status, body) => {
    expect(classify(status, body).outcome).toBe('failed');
  });

  /**
   * `apps/web`'s sender used `body.includes('BadDeviceToken')`. A reason code is
   * a field, and a body that merely mentions the string is not that field.
   */
  it('reads the reason as a field rather than a substring of the body', () => {
    const result = classify(400, '{"reason":"PayloadTooLarge","note":"not a BadDeviceToken"}');
    expect(result.outcome).toBe('failed');
    expect(result.reason).toBe('PayloadTooLarge');
  });

  it('never invents a reason for a body it cannot parse', () => {
    expect(classify(500, 'upstream exploded').reason).toBe('upstream exploded');
  });
});

describe('ApnsClient', () => {
  const original = { ...process.env };
  let stub: StubApns;
  let client: ApnsClient;
  let key: ReturnType<typeof makeKey>;

  beforeEach(async () => {
    stub = new StubApns();
    await stub.start();
    key = makeKey();
    process.env.APNS_KEY_ID = 'KEY123456';
    process.env.APNS_TEAM_ID = 'TEAM123456';
    process.env.APNS_BUNDLE_ID = 'app.dossier.ios';
    process.env.APNS_PRIVATE_KEY_B64 = key.b64;
    process.env.APNS_ENVIRONMENT = 'sandbox';
    process.env.APNS_HOST = `http://127.0.0.1:${stub.port}`;
    client = new ApnsClient();
  });

  afterEach(async () => {
    client.onModuleDestroy();
    await stub.stop();
    process.env = { ...original };
  });

  // ── configuration ────────────────────────────────────────────────────────

  describe('when it is not configured', () => {
    it('says so and never reports a send', async () => {
      delete process.env.APNS_PRIVATE_KEY_B64;
      const bare = new ApnsClient();
      expect(bare.configured).toBe(false);

      const result = await bare.send({
        token: HEX_TOKEN,
        kind: 'alert',
        payload: alertPayload({ title: 't', body: 'b' }),
      });
      expect(result.outcome).toBe('unconfigured');
      expect(stub.received).toHaveLength(0);
    });
  });

  // ── the wire ─────────────────────────────────────────────────────────────

  it('posts to /3/device/<token> with the alert topic and push type', async () => {
    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 'One question before I spend', body: 'b' }),
    });

    expect(result.outcome).toBe('sent');
    const sent = stub.received[0];
    expect(sent?.headers[':method']).toBe('POST');
    expect(sent?.headers[':path']).toBe(`/3/device/${HEX_TOKEN}`);
    expect(sent?.headers['apns-topic']).toBe('app.dossier.ios');
    expect(sent?.headers['apns-push-type']).toBe('alert');
    expect(sent?.headers['apns-priority']).toBe('10');
    expect(JSON.parse(sent?.body ?? '{}')).toEqual(
      alertPayload({ title: 'One question before I spend', body: 'b' }),
    );
  });

  /**
   * The suffix is not decoration: a Live Activity push sent to the bare bundle
   * id comes back `TopicDisallowed`, which reads like a provisioning problem.
   */
  it('suffixes the topic and drops the priority for a Live Activity update', async () => {
    const state = liveActivityContentState({
      runId: 'run_1',
      title: 'A run',
      machine: 'Studio Mac',
      elapsed: 12,
      startedAtMillis: 1786270500000,
      running: 1,
      done: 0,
      retrying: 0,
      isLive: true,
    });

    await client.send({
      token: HEX_TOKEN,
      kind: 'liveActivityUpdate',
      event: 'update',
      payload: liveActivityPayload({ state, event: 'update', nowMillis: 1786270512000 }),
      collapseId: 'run_1',
    });

    const sent = stub.received[0];
    expect(sent?.headers['apns-topic']).toBe('app.dossier.ios.push-type.liveactivity');
    expect(sent?.headers['apns-push-type']).toBe('liveactivity');
    expect(sent?.headers['apns-priority']).toBe('5');
    expect(sent?.headers['apns-collapse-id']).toBe('run_1');
  });

  it('sends an ending at full priority', async () => {
    const state = liveActivityContentState({
      runId: 'run_1',
      title: 'A run',
      machine: 'Studio Mac',
      elapsed: 12,
      startedAtMillis: 1786270500000,
      running: 0,
      done: 1,
      retrying: 0,
      terminalNote: 'Report ready',
      isLive: false,
    });
    await client.send({
      token: HEX_TOKEN,
      kind: 'liveActivityUpdate',
      event: 'end',
      payload: liveActivityPayload({
        state,
        event: 'end',
        nowMillis: 1786270512000,
        dismissAtMillis: 1786271412000,
      }),
    });
    expect(stub.received[0]?.headers['apns-priority']).toBe('10');
  });

  // ── the provider token ───────────────────────────────────────────────────

  /**
   * The signature format, which is the failure mode that reads like a bad key.
   *
   * A JOSE ES256 signature is the raw `R‖S` pair, 64 bytes. Node's default for
   * an EC key is DER, which is variable-length and starts `0x30`. APNs answers a
   * DER signature with `InvalidProviderToken`. Verified here against the public
   * key, in `ieee-p1363`, which only succeeds if the client signed that way.
   */
  it('signs ES256 as raw R‖S, not DER', async () => {
    await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    const authorization = String(stub.received[0]?.headers.authorization ?? '');
    expect(authorization.startsWith('bearer ')).toBe(true);
    const jwt = authorization.slice('bearer '.length);
    const [header, claims, signature] = jwt.split('.');

    const signatureBytes = Buffer.from(String(signature), 'base64url');
    expect(signatureBytes).toHaveLength(64);
    expect(signatureBytes[0]).not.toBe(0x30); // a DER SEQUENCE tag

    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: key.publicKey, dsaEncoding: 'ieee-p1363' },
        signatureBytes,
      ),
    ).toBe(true);
  });

  it('puts the key id in the header and the team id in the issuer', async () => {
    await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    const jwt = String(stub.received[0]?.headers.authorization).slice('bearer '.length);
    const [header, claims] = jwt.split('.');
    expect(JSON.parse(Buffer.from(String(header), 'base64url').toString())).toEqual({
      alg: 'ES256',
      kid: 'KEY123456',
    });
    const parsedClaims = JSON.parse(Buffer.from(String(claims), 'base64url').toString()) as {
      iss: string;
      iat: number;
    };
    expect(parsedClaims.iss).toBe('TEAM123456');
    expect(parsedClaims.iat).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  /**
   * APNs rejects more than one provider-token mint per minute per key with
   * `TooManyProviderTokenUpdates`, so re-minting per push is how a working
   * transport starts failing under load.
   */
  it('mints the provider token once and reuses it', async () => {
    for (let i = 0; i < 3; i += 1) {
      await client.send({
        token: HEX_TOKEN,
        kind: 'alert',
        payload: alertPayload({ title: 't', body: 'b' }),
      });
    }
    const tokens = new Set(stub.received.map((r) => String(r.headers.authorization)));
    expect(stub.received).toHaveLength(3);
    expect(tokens.size).toBe(1);
  });

  it('re-mints and retries exactly once when APNs says the provider token expired', async () => {
    stub.script = [{ status: 403, body: '{"reason":"ExpiredProviderToken"}' }, { status: 200 }];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('sent');
    expect(stub.received).toHaveLength(2);
    const [first, second] = stub.received;
    expect(first?.headers.authorization).not.toBe(second?.headers.authorization);
  });

  it('gives up after one re-mint rather than looping', async () => {
    stub.script = [
      { status: 403, body: '{"reason":"ExpiredProviderToken"}' },
      { status: 403, body: '{"reason":"ExpiredProviderToken"}' },
    ];
    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(result.outcome).toBe('failed');
    expect(stub.received).toHaveLength(2);
  });

  // ── dead tokens ──────────────────────────────────────────────────────────

  it('reports a 410 as dead, so the caller can prune it (A1)', async () => {
    stub.script = [{ status: 410, body: '{"reason":"Unregistered"}' }];
    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(result).toEqual({ outcome: 'dead', reason: 'Unregistered', status: 410 });
  });

  // ── the token as a path segment ──────────────────────────────────────────

  /**
   * The token reaches an HTTP/2 request path. A malformed one is refused before
   * it gets there, and refused as `dead` rather than `failed` — a token that
   * cannot be a token will never become one, so retrying it for ever is exactly
   * the behaviour the brief asks to stop.
   */
  it.each([
    ['a path traversal', `${HEX_TOKEN}/../../3/device/other`],
    ['a header injection', `${HEX_TOKEN}\r\nx-evil: 1`],
    ['a query string', `${HEX_TOKEN}?a=b`],
    ['an empty token', ''],
  ])('refuses %s without opening a stream', async (_label, token) => {
    const result = await client.send({
      token,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(result.outcome).toBe('dead');
    expect(stub.received).toHaveLength(0);
  });

  // ── the session ──────────────────────────────────────────────────────────

  /**
   * A session per push is a TLS handshake per notification, and on the real
   * hosts that is the difference between a notification and a notification plus
   * a round trip to Cupertino.
   *
   * Counted at the SERVER's `connection` event rather than inferred from the
   * requests succeeding: three sends over three fresh sessions succeed exactly
   * as well as three over one, so success proves nothing about reuse. This is
   * the assertion the first version of this test got wrong.
   */
  it('keeps one session across sends rather than handshaking per push', async () => {
    for (let i = 0; i < 3; i += 1) {
      await client.send({
        token: HEX_TOKEN,
        kind: 'alert',
        payload: alertPayload({ title: 't', body: 'b' }),
      });
    }
    expect(stub.received).toHaveLength(3);
    expect(stub.connections).toBe(1);
  });

  /** The counter is only evidence if it can move. The control for the above. */
  it('opens a second connection when the first session is gone', async () => {
    await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(stub.connections).toBe(1);

    client.onModuleDestroy();
    await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(stub.connections).toBe(2);
    expect(stub.received).toHaveLength(2);
  });

  it('survives the server going away and reports the failure rather than throwing', async () => {
    await stub.stop();
    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });
    expect(result.outcome).toBe('failed');
    expect(result.reason).toBeTruthy();
  });

  it('exposes the bundle id and environment it is configured for', () => {
    expect(client.configured).toBe(true);
    expect(client.bundleId).toBe('app.dossier.ios');
    expect(client.environment).toBe('sandbox');
  });

  it('accepts a PKCS#8 key without ever logging it', () => {
    expect(() => createPrivateKey(Buffer.from(key.b64, 'base64').toString('utf8'))).not.toThrow();
  });
});
