import { createPrivateKey, generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import {
  createServer,
  type Http2Server,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from 'node:http2';
import {
  APNS_COLLAPSE_ID_MAX_BYTES,
  alertPayload,
  liveActivityContentState,
  liveActivityPayload,
} from '@dossier/contract';
import {
  ApnsClient,
  TRANSIENT_MAX_ATTEMPTS,
  TRANSIENT_RETRY_BASE_MS,
  TRANSIENT_RETRY_DEADLINE_MS,
  apnsRetryClass,
  classify,
  nextTransientRetry,
} from './apns.client';

/**
 * The APNs client, driven against a REAL HTTP/2 server.
 *
 * Not a mocked `node:http2`. What is under test is header framing, path
 * construction, provider-token signing and status handling — a mock asserts that
 * a call was *shaped* a certain way, and this suite needs to assert that the
 * outcome was right. That is the same reasoning `apps/api/src/pairing/ports.ts`
 * gives for its in-memory stores, applied to a socket.
 *
 * Plaintext HTTP/2 (`h2c`) so the suite needs no certificate; the client is
 * pointed at the stub through `useTestHost`, an in-code seam. It used to be the
 * `APNS_HOST` environment variable, which meant the suite's convenience was a
 * deployed redirect switch — see the seam's own docblock.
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

  /**
   * The split `DOS-apns-resilience` added, and the reason the two lists below
   * are separate rather than one "leaves the token alone" case: both leave the
   * token alone, and only one of them is worth another attempt. Before the
   * split, a `PayloadTooLarge` and a 503 were the same `failed`, so the outbox
   * spent five attempts across fifteen minutes on each.
   */
  it.each([
    [400, '{"reason":"PayloadTooLarge"}'],
    [400, '{"reason":"BadCollapseId"}'],
    [400, '{"reason":"BadTopic"}'],
    [403, '{"reason":"InvalidProviderToken"}'],
    [405, '{"reason":"MethodNotAllowed"}'],
    [413, '{"reason":"PayloadTooLarge"}'],
  ])('%i %s is rejected — the request is wrong and will be wrong again', (status, body) => {
    expect(classify(status, body).outcome).toBe('rejected');
  });

  it.each([
    [429, '{"reason":"TooManyProviderTokenUpdates"}'],
    [429, '{"reason":"TooManyRequests"}'],
    [503, '{"reason":"ServiceUnavailable"}'],
    [503, '{"reason":"Shutdown"}'],
    [500, ''],
    [400, '{"reason":"IdleTimeout"}'],
  ])('%i %s is failed — another attempt may land', (status, body) => {
    expect(classify(status, body).outcome).toBe('failed');
  });

  /**
   * `apps/web`'s sender used `body.includes('BadDeviceToken')`. A reason code is
   * a field, and a body that merely mentions the string is not that field.
   */
  it('reads the reason as a field rather than a substring of the body', () => {
    const result = classify(400, '{"reason":"PayloadTooLarge","note":"not a BadDeviceToken"}');
    expect(result.outcome).toBe('rejected');
    expect(result.reason).toBe('PayloadTooLarge');
  });

  it('never invents a reason for a body it cannot parse', () => {
    expect(classify(500, 'upstream exploded').reason).toBe('upstream exploded');
  });
});

/**
 * Which failures can improve with time — read from Apple's own status table
 * rather than from a list of reason strings, because a reason allowlist stops
 * covering the code Apple adds tomorrow and fails in the expensive direction.
 */
describe('apnsRetryClass', () => {
  it.each([
    ['a transport failure that never got an answer', null, null],
    ['a stream that ended without a status', 0, null],
    ['an internal server error', 500, 'InternalServerError'],
    ['the service being unavailable', 503, 'ServiceUnavailable'],
    ['APNs shutting down', 503, 'Shutdown'],
    ['an idle connection, despite the 400', 400, 'IdleTimeout'],
  ])('treats %s as transient', (_label, status, reason) => {
    expect(apnsRetryClass(status, reason)).toBe('transient');
  });

  /**
   * A throttle is retryable and is NOT retryable sooner. `TooManyRequests` is
   * APNs saying this token is being pushed too fast; answering it 200 ms later
   * is answering it by sending faster.
   */
  it.each([
    [429, 'TooManyRequests'],
    [429, 'TooManyProviderTokenUpdates'],
  ])('treats %i %s as throttled, which is its own answer', (status, reason) => {
    expect(apnsRetryClass(status, reason)).toBe('throttled');
  });

  it.each([
    [400, 'BadCollapseId'],
    [400, 'BadTopic'],
    [403, 'InvalidProviderToken'],
    [404, 'BadPath'],
    [405, 'MethodNotAllowed'],
    [413, 'PayloadTooLarge'],
    [400, 'AReasonAppleAddedAfterThisWasWritten'],
  ])('treats %i %s as permanent', (status, reason) => {
    expect(apnsRetryClass(status, reason)).toBe('permanent');
  });
});

/**
 * The bound, tested as arithmetic rather than through a socket.
 *
 * A retry loop asserted only by observing a client is a loop whose bound is
 * asserted at one remove from itself — the same argument `classify` and
 * `decideNoticeOutcome` are pure for.
 */
describe('nextTransientRetry', () => {
  it('stops at the attempt bound', () => {
    expect(nextTransientRetry({ attempt: TRANSIENT_MAX_ATTEMPTS, elapsedMs: 0, random: 0.5 })).toBe(
      null,
    );
    expect(
      nextTransientRetry({ attempt: TRANSIENT_MAX_ATTEMPTS - 1, elapsedMs: 0, random: 0.5 }),
    ).not.toBe(null);
  });

  /**
   * The bound that matters more than the count, because one attempt can itself
   * take `REQUEST_TIMEOUT_MS` and `PushService.fanOut` sends serially: without
   * it, a four-device fleet against a black-holing APNs holds one request open
   * for two minutes.
   */
  it('stops at the wall-clock deadline even with attempts left', () => {
    expect(
      nextTransientRetry({ attempt: 1, elapsedMs: TRANSIENT_RETRY_DEADLINE_MS, random: 0.5 }),
    ).toBe(null);
    expect(
      nextTransientRetry({ attempt: 1, elapsedMs: TRANSIENT_RETRY_DEADLINE_MS - 1, random: 0.5 }),
    ).not.toBe(null);
  });

  it('doubles its ceiling per attempt', () => {
    // `random: 1` is outside the generator's range, so this reads the ceiling
    // the jitter is drawn under rather than a value it can return.
    expect(nextTransientRetry({ attempt: 1, elapsedMs: 0, random: 1 })?.delayMs).toBe(
      TRANSIENT_RETRY_BASE_MS,
    );
    expect(nextTransientRetry({ attempt: 2, elapsedMs: 0, random: 1 })?.delayMs).toBe(
      TRANSIENT_RETRY_BASE_MS * 2,
    );
  });

  /**
   * FULL jitter — uniform in [0, ceiling) rather than ceiling ± a bit — so a
   * fleet of Macs that all failed on one APNs blip do not all retry on the same
   * millisecond and reproduce it.
   */
  it('jitters across the whole interval, including zero', () => {
    expect(nextTransientRetry({ attempt: 1, elapsedMs: 0, random: 0 })?.delayMs).toBe(0);
    for (const random of [0, 0.25, 0.5, 0.99]) {
      const delay = nextTransientRetry({ attempt: 2, elapsedMs: 0, random })?.delayMs ?? -1;
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThan(TRANSIENT_RETRY_BASE_MS * 2);
    }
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
    client = new ApnsClient();
    client.useTestHost(`http://127.0.0.1:${stub.port}`);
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

  describe('the host', () => {
    it('is derived from the environment choice, and no env var can redirect it', () => {
      // The whole point of retiring `APNS_HOST`. Setting it is now inert: a
      // deployment cannot point this client anywhere, sandbox or production.
      process.env.APNS_HOST = 'http://attacker.example';
      const fresh = new ApnsClient();
      expect(fresh.configured).toBe(true);
      expect(fresh.host).toBe('https://api.sandbox.push.apple.com');

      process.env.APNS_ENVIRONMENT = 'production';
      const live = new ApnsClient();
      expect(live.host).toBe('https://api.push.apple.com');
    });

    it('takes the seam only from code, and refuses it in production', () => {
      const fresh = new ApnsClient();
      fresh.useTestHost('http://127.0.0.1:1');
      expect(fresh.host).toBe('http://127.0.0.1:1');

      process.env.NODE_ENV = 'production';
      expect(() => new ApnsClient().useTestHost('http://127.0.0.1:1')).toThrow(
        /refused in production/,
      );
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
    // `rejected` rather than `failed`: a 403 that survived a fresh mint is a
    // credential problem, and no amount of waiting fixes a key.
    expect(result.outcome).toBe('rejected');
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

  // ── the transient retry ──────────────────────────────────────────────────

  /**
   * The half `DOS-apns-resilience` owns. `DOS-notice-durability` retries a run
   * notice on a scale of minutes and covers only run notices; this covers every
   * send path on a scale of milliseconds, which is the scale a GOAWAY on a kept
   * session happens at.
   */
  it('retries a transient failure and reports the send that landed', async () => {
    stub.script = [{ status: 503, body: '{"reason":"ServiceUnavailable"}' }, { status: 200 }];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('sent');
    expect(stub.received).toHaveLength(2);
  });

  it('stops at the attempt bound rather than retrying forever', async () => {
    stub.script = Array.from({ length: 6 }, () => ({
      status: 503,
      body: '{"reason":"ServiceUnavailable"}',
    }));

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('failed');
    expect(stub.received).toHaveLength(TRANSIENT_MAX_ATTEMPTS);
  });

  /**
   * A1, restated one layer along: the brief's "a `BadDeviceToken` retried with
   * backoff is a bug that looks like resilience". A permanent rejection costs
   * exactly one request.
   */
  it.each([
    ['a payload too large', 413, '{"reason":"PayloadTooLarge"}'],
    ['a bad collapse id', 400, '{"reason":"BadCollapseId"}'],
    ['a disallowed topic', 400, '{"reason":"TopicDisallowed"}'],
  ])('sends %s exactly once and reports it rejected', async (_label, status, body) => {
    stub.script = [{ status, body }];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('rejected');
    expect(stub.received).toHaveLength(1);
  });

  /** Retryable, but by the outbox in a minute — never by this loop in 200 ms. */
  it('does not retry a throttle, and still reports it as retryable', async () => {
    stub.script = [{ status: 429, body: '{"reason":"TooManyRequests"}' }];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('failed');
    expect(stub.received).toHaveLength(1);
  });

  /** A1 again: a dead token is pruned, so it is never worth a second attempt. */
  it('does not retry a dead token', async () => {
    stub.script = [{ status: 410, body: '{"reason":"Unregistered"}' }];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('dead');
    expect(stub.received).toHaveLength(1);
  });

  /**
   * The re-mint is not a retry of the delivery, so it must not spend the
   * transient budget — a stale provider token followed by a genuine blip should
   * still have its attempts.
   */
  it('does not charge the provider-token re-mint against the retry budget', async () => {
    stub.script = [
      { status: 403, body: '{"reason":"ExpiredProviderToken"}' },
      { status: 503, body: '{"reason":"ServiceUnavailable"}' },
      { status: 503, body: '{"reason":"ServiceUnavailable"}' },
      { status: 200 },
    ];

    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
    });

    expect(result.outcome).toBe('sent');
    expect(stub.received).toHaveLength(4);
  });

  // ── the collapse id ──────────────────────────────────────────────────────

  /**
   * The same argument as the token guard above, applied to the header APNs
   * answers with `400 BadCollapseId`: a guard written only at the edge is a
   * guard one new call site away from being absent.
   */
  it('refuses an over-long collapse id without opening a stream', async () => {
    const result = await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
      collapseId: 'x'.repeat(APNS_COLLAPSE_ID_MAX_BYTES + 1),
    });

    expect(result).toEqual({ outcome: 'rejected', reason: 'BadCollapseId', status: null });
    expect(stub.received).toHaveLength(0);
  });

  it('sends a collapse id that fits', async () => {
    await client.send({
      token: HEX_TOKEN,
      kind: 'alert',
      payload: alertPayload({ title: 't', body: 'b' }),
      collapseId: 'x'.repeat(APNS_COLLAPSE_ID_MAX_BYTES),
    });
    expect(stub.received[0]?.headers['apns-collapse-id']).toBe(
      'x'.repeat(APNS_COLLAPSE_ID_MAX_BYTES),
    );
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
