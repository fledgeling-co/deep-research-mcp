import { Injectable, Logger } from '@nestjs/common';
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { connect, constants, type ClientHttp2Session } from 'node:http2';
import {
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

@Injectable()
export class ApnsClient {
  private readonly logger = new Logger(ApnsClient.name);

  private config: ApnsConfig | null | undefined;
  private key: KeyObject | null = null;
  private jwt: { token: string; issuedAt: number } | null = null;
  private session: ClientHttp2Session | null = null;
  private warnedUnconfigured = false;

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

    const first = await this.attempt(config, request);
    if (first.reason !== 'ExpiredProviderToken') return first;

    // The one retry worth making, and it is not a retry of the delivery: the
    // provider token aged out between mint and use. Re-mint and go once more.
    this.jwt = null;
    return this.attempt(config, request);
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
      // `APNS_HOST` exists so the suite can point a real client at a real local
      // HTTP/2 server. It is NOT a production switch and is only read when it is
      // set, so the default stays Apple's own hosts.
      host:
        process.env.APNS_HOST ??
        (environment === 'production'
          ? 'https://api.push.apple.com'
          : 'https://api.sandbox.push.apple.com'),
      privateKeyPem: Buffer.from(encodedKey, 'base64').toString('utf8'),
    };
    return this.config;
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
 * the part with the consequence in it: `dead` prunes a registration.
 */
export function classify(status: number, body: string): ApnsResult {
  if (status === 200) return { outcome: 'sent', reason: null, status };

  const reason = readReason(body);

  // 410 is APNs' own "this token is gone", and it arrives with `Unregistered`.
  if (status === 410) return { outcome: 'dead', reason: reason ?? 'Unregistered', status };
  if (reason !== null && DEAD_TOKEN_REASONS.has(reason)) {
    return { outcome: 'dead', reason, status };
  }

  return { outcome: 'failed', reason: reason ?? (body || String(status)), status };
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
