import type { CloudAccess, DeviceKind, DevicePushToken, PushTokenKind } from '@dossier/contract';

/**
 * The storage ports.
 *
 * The pairing rules are pure and live in `@dossier/contract`; what remains in a
 * service is orchestration plus persistence. Persistence enters through these
 * interfaces rather than through Mongoose and ioredis directly, for one reason
 * that is worth the indirection: the correctness this feature turns on —
 * "two phones racing one code, one wins" and "an attempt counter that cannot
 * strand a TTL-less key" — is only testable if a test can drive the store. A
 * mocked Mongoose model asserts that a query was *shaped* a certain way; an
 * in-memory store asserts that the outcome was right.
 *
 * The Mongo and Redis adapters live in `../persistence`; the in-memory ones the
 * tests use live beside them, so the two stay in step.
 */

export const PAIRING_CODE_STORE = Symbol('PairingCodeStore');
export const REDEEM_ATTEMPT_STORE = Symbol('RedeemAttemptStore');
export const DEVICE_STORE = Symbol('DeviceStore');
export const ENTITLEMENTS = Symbol('Entitlements');

// ── pairing codes ────────────────────────────────────────────────────────────

export type PairingCodeDoc = {
  codeId: string;
  /** HMAC of the normalised code. The code itself is never stored. */
  codeHmac: string;
  fleetId: string;
  transport: 'lan' | 'cloud';
  lanHost: string | null;
  issuedAt: number;
  expiresAt: number;
  consumedAt: number | null;
};

export interface PairingCodeStore {
  insert(doc: PairingCodeDoc): Promise<void>;

  /** For the issuer polling its own code's state. Scoped to the fleet. */
  findByCodeId(fleetId: string, codeId: string): Promise<PairingCodeDoc | null>;

  /** For redemption's *read* — the decision needs issuedAt/expiresAt/consumedAt. */
  findByHmac(codeHmac: string): Promise<PairingCodeDoc | null>;

  /**
   * The atomic single-use claim: mark consumed **iff** still unconsumed, in one
   * operation, and return the document only to the caller that won.
   *
   * This is the whole of the "two phones race one code" guarantee. A `find`
   * followed by an `update` cannot provide it however carefully it is written
   * (CP §6.3).
   */
  claim(codeHmac: string, consumedAt: number): Promise<PairingCodeDoc | null>;

  /** Live (unconsumed, unexpired) codes held by a fleet — the per-issuer cap. */
  countLive(fleetId: string, now: number): Promise<number>;
}

// ── redemption attempts ──────────────────────────────────────────────────────

export type AttemptState = {
  attemptsUsed: number;
  lockedUntil: number | null;
};

export interface RedeemAttemptStore {
  /**
   * Increment and read back in ONE operation, setting the window's TTL in the
   * same call.
   *
   * An `INCR` followed by a separate `EXPIRE` strands a TTL-less key whenever
   * the process dies between the two, and a TTL-less attempt counter locks a
   * device out for ever (CP §6.11). The Redis adapter does this in a MULTI and
   * re-asserts the TTL when the key comes back with `ttl < 0`.
   */
  recordAttempt(key: string, now: number): Promise<AttemptState>;

  /** Read without incrementing — used to answer "am I locked out?" up front. */
  peek(key: string, now: number): Promise<AttemptState>;

  lock(key: string, until: number): Promise<void>;

  /** A successful pair clears the counter; the device has proved it is not guessing. */
  clear(key: string): Promise<void>;
}

// ── devices ──────────────────────────────────────────────────────────────────

export type DeviceDoc = {
  id: string;
  fleetId: string;
  kind: DeviceKind;
  name: string;
  credentialHmac: string;
  pairedAt: number;
  lastSeenAt: number | null;
  keyCount: number;
  signedInRunners: number;
  runningCount: number;
  /**
   * Where a push goes.
   *
   * A field on the device rather than its own collection, for one reason with
   * a consequence: **unpairing must revoke it**, and `remove()` already deletes
   * this document. A separate collection would be a second lifecycle to keep in
   * step, and the way that fails is a token that outlives the pairing it was
   * granted under.
   *
   * Optional so every existing document — and every test that builds one — is
   * still a valid `DeviceDoc`. Readers treat absent as empty.
   */
  pushTokens?: DevicePushToken[];
};

export type HeartbeatPatch = {
  lastSeenAt: number;
  keyCount: number;
  signedInRunners: number;
  runningCount: number;
};

export interface DeviceStore {
  insert(doc: DeviceDoc): Promise<void>;

  /**
   * Every read is scoped by `fleetId` in the QUERY, never filtered after the
   * fetch (CP §4 A01). A post-fetch check is a broken-access-control bug one
   * refactor away from being dropped.
   */
  findById(fleetId: string, id: string): Promise<DeviceDoc | null>;

  listByFleet(fleetId: string): Promise<DeviceDoc[]>;

  /** Authenticating a request. The only lookup not scoped by fleet — it *establishes* the fleet. */
  findByCredentialHmac(credentialHmac: string): Promise<DeviceDoc | null>;

  rename(fleetId: string, id: string, name: string): Promise<DeviceDoc | null>;

  heartbeat(fleetId: string, id: string, patch: HeartbeatPatch): Promise<DeviceDoc | null>;

  /** Unpair. Returns false when the device was not in that fleet. */
  remove(fleetId: string, id: string): Promise<boolean>;

  countByFleet(fleetId: string): Promise<number>;

  // ── push registration (DOS-push-transport) ─────────────────────────────────

  /**
   * Register a token against ONE device, idempotently.
   *
   * Idempotent on the token itself: a phone re-registers on every launch, and an
   * append-only list would grow one row per launch until the cap evicted the
   * live run's token. Replacing by token also means a token whose `runId`
   * changed — the same Activity token cannot serve two runs — updates rather
   * than duplicating.
   *
   * Returns how many tokens the device holds afterwards. Never the tokens
   * themselves: no read path returns a token, which is what keeps "a token is
   * never echoed" checkable rather than promised.
   */
  registerPushToken(fleetId: string, id: string, token: DevicePushToken): Promise<number | null>;

  /** Explicit revocation — the phone knows the token is gone. */
  revokePushToken(fleetId: string, id: string, token: string): Promise<boolean>;

  /**
   * Remove a token APNs has declared dead, wherever it is.
   *
   * Deliberately NOT scoped by fleet, and it is the only device write that is
   * not. The scope rule exists so a caller cannot reach another tenant's data
   * with an id it chose; here the id is a value **APNs returned** about a token
   * it was given, and the device holding it is what has to be found. Requiring a
   * fleet would mean the sender knowing which device it was pushing to at prune
   * time, which is exactly the bookkeeping that goes wrong.
   */
  pruneDeadPushToken(token: string): Promise<boolean>;

  /**
   * Every token in a fleet that matches, with the device that holds it.
   *
   * Fleet-scoped in the query, like every other read.
   */
  listPushTokens(
    fleetId: string,
    filter: { deviceIds?: string[]; kinds?: PushTokenKind[]; runId?: string },
  ): Promise<{ deviceId: string; token: DevicePushToken }[]>;
}

// ── entitlement ──────────────────────────────────────────────────────────────

/**
 * Aliased to the contract's `CloudAccess` rather than restated.
 *
 * The shape was declared here first, before there was an entitlement model to
 * declare it beside. `DOS-auth-billing` gave the reconciliation a home in
 * `@dossier/contract`, and `reconcile()` now RETURNS this shape — so two
 * structurally identical declarations would be exactly the drift CP §6.10 is
 * about, one of them free to gain a field the other never hears about.
 */
export type CloudEntitlement = CloudAccess;

/**
 * Read-only here. `DOS-auth-billing` owns creating an entitlement — see
 * `apps/api/src/billing` — and this port is how the fleet reads one without
 * `DevicesService` learning anything about tills, webhooks or plans.
 */
export interface Entitlements {
  forFleet(fleetId: string): Promise<CloudEntitlement>;
}
