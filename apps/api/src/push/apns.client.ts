import { Injectable, Logger } from '@nestjs/common';
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { connect, constants, type ClientHttp2Session } from 'node:http2';
import {
  APNS_COLLAPSE_ID_MAX_BYTES,
  apnsPriorityFor,
  apnsPushTypeFor,
  apnsTopicFor,
  pushTokenSchema,
  type ApnsEnvironment,
  type LiveActivityEvent,
  type PushOutcome,
  type PushTokenKind,
} from '@dossier/contract';

/**
 * APNs over HTTP/2, with ES256 provider-token auth.
 *
 * ## Why this lives in `apps/api` and not in `apps/web`
 *
 * `apps/web` has a sender already. It caches its JWT in a module variable, which
 * is correct in a long-lived process and close to meaningless in a Next.js route
 * handler: a cold invocation mints a fresh JWT and opens a fresh HTTP/2
 * connection. APNs rejects more than one provider-token mint per minute per key
 * with `TooManyProviderTokenUpdates`, so the pattern that works on a server is
 * the pattern that gets rate-limited on a function. `apps/api` is a Nest process
 * that already holds a Redis connection and a Mongo pool; a kept HTTP/2 session
 * belongs here.
 *
 * That sender is also keyed on accounts, which most users of this product do not
 * have. See `docs/specs/spec-DOS-push-transport.md` §2.
 *
 * ## Why `node:crypto` and not `jose`
 *
 * A JOSE ES256 signature is the raw `R‖S` pair, 64 bytes. Node's default for an
 * EC key is DER, and APNs answers a DER signature with `InvalidProviderToken` —
 * an error that reads like a bad key and is not. `dsaEncoding: 'ieee-p1363'`
 * asks for exactly `R‖S`, so the whole signer is four lines and adds no
 * dependency. Not adding one also means not editing `pnpm-lock.yaml`, which
 * ORCHESTRATOR.md names as this fleet's conflict surface.
 */

export type ApnsConfig = {
  keyId: string;
  teamId: string;
  bundleId: string;
  environment: ApnsEnvironment;
  host: string;
  privateKeyPem: string;
};

export type ApnsRequest = {
  token: string;
  kind: PushTokenKind;
  payload: Record<string, unknown>;
  /** Live Activity only; decides priority and whether a dismissal is allowed. */
  event?: LiveActivityEvent;
  /**
   * Coalescing key. APNs keeps only the most recent notification carrying a
   * given id, which is what stops a 60-minute run's progress queueing up behind
   * a phone that was in a tunnel.
   */
  collapseId?: string;
  /** Epoch seconds after which APNs stops trying. 0 means "try once". */
  expirationSeconds?: number;
};

export type ApnsResult = {
  outcome: PushOutcome;
  /** APNs' own reason string, or the transport error. Never invented. */
  reason: string | null;
  status: number | null;
};

/** APNs rejects a provider token older than an hour; 50 minutes leaves room. */
const JWT_MAX_AGE_MS = 50 * 60 * 1000;

/** How long to wait on one push before giving up (CP §6.12: always explicit). */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Attempts one `send` may make against a transient failure, including the first.
 *
 * Deliberately small. This retry exists to survive a BLIP on a kept session — a
 * GOAWAY mid-request, a reset, one 503 — not an outage. An outage is minutes
 * long, and minutes belong to `DOS-notice-durability`'s outbox, which survives
 * the process this loop dies with.
 */
export const TRANSIENT_MAX_ATTEMPTS = 3;

/** First backoff ceiling; doubles per attempt. 200 ms, then 400 ms. */
export const TRANSIENT_RETRY_BASE_MS = 200;

/**
 * Wall-clock bound on one `send`, measured from the first attempt.
 *
 * The attempt count alone is not a bound worth having here, because one attempt
 * can itself take `REQUEST_TIMEOUT_MS`. `PushService.fanOut` sends serially over
 * every registration, so without this a four-device fleet against a black-holing
 * APNs would hold one request open for two minutes. At 15 s a timed-out attempt
 * may be retried once and never twice, which caps one token at about 25 s.
 */
export const TRANSIENT_RETRY_DEADLINE_MS = 15_000;

/**
 * Reasons that mean **this token will never work again**.
 *
 * The distinction from a plain failure is the whole of acceptance A1: a `dead`
 * token is pruned, a `failed` one is left alone. Getting it wrong in either
 * direction is bad — pruning on a transient failure silently unsubscribes a
 * working device, and retrying a dead one for ever is what the brief asks to
 * stop.
 */
const DEAD_TOKEN_REASONS = new Set([
  'BadDeviceToken',
  'Unregistered',
  'DeviceTokenNotForTopic',
  'ExpiredToken',
]);

/**
 * The one documented 4xx that is about the connection rather than the request.
 *
 * `400 IdleTimeout` says the session went quiet, not that the push was wrong, so
 * it is the single case where the status axis below needs the reason to correct
 * it.
 */
const TRANSIENT_REASONS = new Set(['IdleTimeout']);

export type ApnsRetryClass = 'transient' | 'throttled' | 'permanent';

/**
 * Can this failure improve with time?
 *
 * Read from Apple's *Handling notification responses from APNs*, and keyed on
 * the **status** rather than on a list of reason strings. A reason allowlist
 * goes stale the day Apple adds a code, and the way it fails is the expensive
 * direction: a new permanent error treated as transient is retried for ever.
 *
 * - **transient** — no answer at all (a throw, a timeout, a reset, a GOAWAY mid
 *   request), or `5xx`. Nothing was learned about the request itself.
 * - **throttled** — `429`. Retryable, but *not sooner*: `TooManyRequests` is APNs
 *   saying this token is being pushed too fast, and answering that 200 ms later
 *   is answering it by sending faster. Reported as `failed` so the outbox may
 *   try it in a minute, which is the right scale for a throttle, and excluded
 *   from the fast loop below.
 * - **permanent** — every other `4xx`. `BadCollapseId`, `BadTopic`,
 *   `PayloadTooLarge`, `InvalidProviderToken`: an identical request is wrong
 *   identically.
 */
export function apnsRetryClass(status: number | null, reason: string | null): ApnsRetryClass {
  if (reason !== null && TRANSIENT_REASONS.has(reason)) return 'transient';
  // `null` is a transport failure and `0` is a stream that ended without ever
  // carrying a `:status`. Neither is an answer.
  if (status === null || status === 0) return 'transient';
  if (status === 429) return 'throttled';
  if (status >= 500) return 'transient';
  if (status >= 400) return 'permanent';
  // A status APNs does not document. Nothing was decided, so nothing is closed.
  return 'transient';
}

/**
 * Whether to try once more, and how long to wait first — the whole retry policy,
 * as a pure function.
 *
 * Pure and exported for the reason `classify` and `decideNoticeOutcome` are: a
 * bound asserted through a socket is a bound tested at one remove from itself.
 * The client is the loop around this and holds no policy of its own.
 *
 * The jitter is **full** — uniform in `[0, ceiling)` rather than `ceiling ±` a
 * bit — so a fleet of Macs that all failed on the same APNs blip do not all
 * retry on the same millisecond and reproduce it.
 *
 * @param attempt the attempt that just failed, counting from 1
 * @param elapsedMs since the first attempt started
 * @param random uniform in `[0, 1)`
 */
export function nextTransientRetry(input: {
  attempt: number;
  elapsedMs: number;
  random: number;
}): { delayMs: number } | null {
  if (input.attempt >= TRANSIENT_MAX_ATTEMPTS) return null;
  if (input.elapsedMs >= TRANSIENT_RETRY_DEADLINE_MS) return null;
  const ceiling = TRANSIENT_RETRY_BASE_MS * 2 ** (input.attempt - 1);
  return { delayMs: Math.floor(ceiling * input.random) };
}

@Injectable()
export class ApnsClient {
  private readonly logger = new Logger(ApnsClient.name);

  private config: ApnsConfig | null | undefined;
  private key: KeyObject | null = null;
  private jwt: { token: string; issuedAt: number } | null = null;
  private session: ClientHttp2Session | null = null;
  private warnedUnconfigured = false;
  private testHost: string | null = null;

  /** Whether a push can be sent at all. Callers report it rather than pretend. */
  get configured(): boolean {
    return this.readConfig() !== null;
  }

  get bundleId(): string | null {
    return this.readConfig()?.bundleId ?? null;
  }

  get environment(): ApnsEnvironment | null {
    return this.readConfig()?.environment ?? null;
  }

  /** Where sends go. Derived from `environment`, never from configuration. */
  get host(): string | null {
    return this.readConfig()?.host ?? null;
  }

  async send(request: ApnsRequest): Promise<ApnsResult> {
    const config = this.readConfig();
    if (config === null) {
      if (!this.warnedUnconfigured) {
        this.warnedUnconfigured = true;
        this.logger.warn(
          'APNS_KEY_ID / APNS_TEAM_ID / APNS_PRIVATE_KEY_B64 / APNS_BUNDLE_ID are unset — ' +
            'no push will be delivered. Reported as unconfigured rather than as a send.',
        );
      }
      return { outcome: 'unconfigured', reason: 'APNs is not configured', status: null };
    }

    // Validated here as well as at the edge. This is the last point before the
    // value becomes part of an HTTP/2 request path, and a guard written only at
    // the edge is a guard one new call site away from being absent.
    if (!pushTokenSchema.safeParse(request.token).success) {
      return { outcome: 'dead', reason: 'Malformed device token', status: null };
    }

    // The same argument, applied to the header APNs answers with
    // `400 BadCollapseId`. `apnsCollapseId` bounds every id the call sites
    // build; this refuses one that arrived any other way rather than spending a
    // round trip learning what the length already says.
    if (
      request.collapseId !== undefined &&
      new TextEncoder().encode(request.collapseId).length > APNS_COLLAPSE_ID_MAX_BYTES
    ) {
      return { outcome: 'rejected', reason: 'BadCollapseId', status: null };
    }

    return this.sendWithRetries(config, request);
  }

  /**
   * One send, with the transient failures retried and nothing else.
   *
   * Three things end this loop, and they are deliberately different questions:
   * an outcome that is not `failed` (the send is decided), a class that is not
   * `transient` (another attempt cannot change it), and `nextTransientRetry`
   * returning null (the attempt bound or the deadline).
   */
  private async sendWithRetries(config: ApnsConfig, request: ApnsRequest): Promise<ApnsResult> {
    const startedAt = Date.now();
    let attempt = 1;
    let reminted = false;

    for (;;) {
      const result = await this.attempt(config, request);

      // Checked BEFORE the outcome, because 403 now classifies as permanent and
      // would otherwise return before the re-mint it deserves. This is not a
      // retry of the delivery — the provider token aged out between mint and
      // use — so it does not consume the transient budget, and the `reminted`
      // flag is what stops it looping.
      if (result.reason === 'ExpiredProviderToken' && !reminted) {
        reminted = true;
        this.jwt = null;
        continue;
      }

      if (result.outcome !== 'failed') return result;
      if (apnsRetryClass(result.status, result.reason) !== 'transient') return result;

      const next = nextTransientRetry({
        attempt,
        elapsedMs: Date.now() - startedAt,
        random: Math.random(),
      });
      if (next === null) return result;

      this.logger.debug(
        `APNs attempt ${attempt} failed transiently (${result.reason ?? 'no reason given'}); ` +
          `retrying in ${next.delayMs}ms`,
      );
      attempt += 1;
      await sleep(next.delayMs);
    }
  }

  /** Closes the kept session. Nest calls this on shutdown. */
  onModuleDestroy(): void {
    this.session?.close();
    this.session = null;
  }

  // ── the request ────────────────────────────────────────────────────────────

  private async attempt(config: ApnsConfig, request: ApnsRequest): Promise<ApnsResult> {
    let session: ClientHttp2Session;
    let jwt: string;
    try {
      session = this.openSession(config);
      jwt = this.providerToken(config);
    } catch (error) {
      return { outcome: 'failed', reason: describe(error), status: null };
    }

    const headers: Record<string, string | number> = {
      [constants.HTTP2_HEADER_METHOD]: 'POST',
      [constants.HTTP2_HEADER_PATH]: `/3/device/${request.token}`,
      [constants.HTTP2_HEADER_AUTHORIZATION]: `bearer ${jwt}`,
      'apns-topic': apnsTopicFor(config.bundleId, request.kind),
      'apns-push-type': apnsPushTypeFor(request.kind),
      'apns-priority': apnsPriorityFor(request.kind, request.event),
    };
    if (request.collapseId !== undefined) headers['apns-collapse-id'] = request.collapseId;
    if (request.expirationSeconds !== undefined) {
      headers['apns-expiration'] = request.expirationSeconds;
    }

    return new Promise<ApnsResult>((resolve) => {
      let settled = false;
      const finish = (result: ApnsResult): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const stream = session.request(headers);
      stream.setTimeout(REQUEST_TIMEOUT_MS, () => {
        stream.close(constants.NGHTTP2_CANCEL);
        finish({ outcome: 'failed', reason: 'APNs request timed out', status: null });
      });

      let status = 0;
      let body = '';
      stream.on('response', (responseHeaders) => {
        status = Number(responseHeaders[constants.HTTP2_HEADER_STATUS] ?? 0);
      });
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        // Bounded: a body is a small JSON object, and an unbounded accumulator
        // on a socket somebody else controls is a memory sink.
        if (body.length < 4096) body += chunk;
      });
      stream.on('end', () => finish(classify(status, body)));
      stream.on('error', (error) =>
        finish({ outcome: 'failed', reason: describe(error), status: null }),
      );

      stream.end(JSON.stringify(request.payload));
    });
  }

  /**
   * One session, kept.
   *
   * A session per push is a TLS handshake per notification. `destroyed` and
   * `closed` are both checked because a session that has received a GOAWAY is
   * closed but not yet destroyed, and requesting on it throws.
   */
  private openSession(config: ApnsConfig): ClientHttp2Session {
    const existing = this.session;
    if (existing !== null && !existing.destroyed && !existing.closed) return existing;

    const session = connect(config.host);
    // Without a handler an `error` on a session is an unhandled exception that
    // takes the process down — the worst possible outcome for a subsystem whose
    // contract is "a failure to notify must never fail the run".
    session.on('error', (error) => {
      this.logger.warn(`APNs session error: ${describe(error)}`);
      if (this.session === session) this.session = null;
    });
    session.on('close', () => {
      if (this.session === session) this.session = null;
    });
    // The session must not hold the process open on its own.
    session.unref();
    this.session = session;
    return session;
  }

  // ── the provider token ─────────────────────────────────────────────────────

  private providerToken(config: ApnsConfig): string {
    const cached = this.jwt;
    if (cached !== null && Date.now() - cached.issuedAt < JWT_MAX_AGE_MS) return cached.token;

    this.key ??= createPrivateKey(config.privateKeyPem);

    const issuedAt = Date.now();
    const header = base64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
    const claims = base64url(
      JSON.stringify({ iss: config.teamId, iat: Math.floor(issuedAt / 1000) }),
    );
    const signingInput = `${header}.${claims}`;
    // `ieee-p1363` is the raw R‖S a JOSE signature is. Node's default is DER,
    // and APNs answers DER with `InvalidProviderToken`.
    const signature = sign('sha256', Buffer.from(signingInput), {
      key: this.key,
      dsaEncoding: 'ieee-p1363',
    });

    const token = `${signingInput}.${signature.toString('base64url')}`;
    this.jwt = { token, issuedAt };
    return token;
  }

  // ── configuration ──────────────────────────────────────────────────────────

  /**
   * Read once and remembered, including the "not configured" answer.
   *
   * `undefined` means "not looked yet" and `null` means "looked, and it is not
   * configured" — two states one nullable field cannot hold, which is why there
   * are two.
   */
  private readConfig(): ApnsConfig | null {
    if (this.config !== undefined) return this.config;

    const keyId = process.env.APNS_KEY_ID;
    const teamId = process.env.APNS_TEAM_ID;
    const bundleId = process.env.APNS_BUNDLE_ID;
    const encodedKey = process.env.APNS_PRIVATE_KEY_B64;

    if (!keyId || !teamId || !bundleId || !encodedKey) {
      this.config = null;
      return null;
    }

    const environment: ApnsEnvironment =
      process.env.APNS_ENVIRONMENT === 'production' ? 'production' : 'sandbox';

    this.config = {
      keyId,
      teamId,
      bundleId,
      environment,
      host:
        this.testHost ??
        (environment === 'production'
          ? 'https://api.push.apple.com'
          : 'https://api.sandbox.push.apple.com'),
      privateKeyPem: Buffer.from(encodedKey, 'base64').toString('utf8'),
    };
    return this.config;
  }

  /**
   * Test seam: send to a local HTTP/2 server instead of Apple.
   *
   * This used to be `APNS_HOST`, an environment variable read right here, with a
   * comment saying it was not a production switch. A comment is not a control:
   * the variable shipped in deployed source, so anything that could set
   * environment on this process could silently redirect every device token and
   * every notification payload to a host of its choosing — a push client's whole
   * output stream, rerouted by one config line, with no code change and nothing
   * in a diff to review.
   *
   * The override is now unreachable from configuration. Reaching it takes code
   * running inside this process that names this method, which is the suite and
   * nothing else, and it refuses outright under `NODE_ENV=production` so the
   * property holds even if a later caller does name it. `readConfig` reads the
   * environment for the four credentials and the sandbox/production choice, and
   * derives the host from that choice alone.
   */
  useTestHost(host: string): void {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ApnsClient.useTestHost is a test seam and is refused in production');
    }
    this.testHost = host;
    this.reset();
  }

  /** Test seam: forget the cached config, session and JWT. */
  reset(): void {
    this.config = undefined;
    this.key = null;
    this.jwt = null;
    this.session?.close();
    this.session = null;
    this.warnedUnconfigured = false;
  }
}

/**
 * Status and reason → outcome.
 *
 * Exported and pure so the classification is testable without a socket. It is
 * the part with the consequences in it: `dead` prunes a registration, and
 * `rejected` tells the outbox to stop rather than spend five attempts across
 * fifteen minutes rediscovering what this answer already said.
 */
export function classify(status: number, body: string): ApnsResult {
  if (status === 200) return { outcome: 'sent', reason: null, status };

  const reason = readReason(body);

  // 410 is APNs' own "this token is gone", and it arrives with `Unregistered`.
  if (status === 410) return { outcome: 'dead', reason: reason ?? 'Unregistered', status };
  if (reason !== null && DEAD_TOKEN_REASONS.has(reason)) {
    return { outcome: 'dead', reason, status };
  }

  // The token is fine; the request or the service is not. Which of those it is
  // decides whether anyone should try again — `throttled` says yes but slowly,
  // so it reports `failed` and only the fast loop declines it.
  return {
    outcome: apnsRetryClass(status, reason) === 'permanent' ? 'rejected' : 'failed',
    reason: reason ?? (body || String(status)),
    status,
  };
}

/**
 * The reason field, parsed rather than substring-matched.
 *
 * `apps/web`'s sender used `body.includes('BadDeviceToken')`, which is true of a
 * body that merely mentions it — including, one day, a body explaining that
 * something is *not* a `BadDeviceToken`. A reason code is a field; read the
 * field.
 */
function readReason(body: string): string | null {
  if (body.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && 'reason' in parsed) {
      const reason = (parsed as { reason: unknown }).reason;
      if (typeof reason === 'string') return reason;
    }
  } catch {
    // Not JSON. Fall through to the raw body rather than inventing a reason.
  }
  return null;
}

function base64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

/** Unref'd so a pending backoff cannot hold the process open at shutdown. */
function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
