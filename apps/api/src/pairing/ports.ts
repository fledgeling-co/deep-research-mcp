import type { CloudAccess, DeviceKind } from '@dossier/contract';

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
