/**
 * The pairing and reachability policy — the rules both transports enforce.
 *
 * Constants come from `design/mocks/html/dossier-pairing-mock.html`, which is
 * authoritative on behaviour:
 *   "Issued 14:21, expired 14:26 ... Codes last five minutes"
 *   "4 of 5 attempts left · then this device waits 15 minutes"
 *   "unreachable · last seen 3 days ago" / "answered 3s ago"
 */

import { isWellFormedPairingCode, normalisePairingCode } from './pairing-code';

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_REDEEM_ATTEMPTS = 5;
export const REDEEM_LOCKOUT_MS = 15 * 60_000;

/** A device that can accept work beats every 15s and is reachable for 45s. */
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const REACHABLE_WINDOW_MS = 3 * HEARTBEAT_INTERVAL_MS;

/** How many live codes one issuer may hold at once. */
export const MAX_LIVE_CODES_PER_ISSUER = 3;

export const MAX_DEVICE_NAME_LENGTH = 60;

// ── code state ───────────────────────────────────────────────────────────────

/**
 * The three states the mock draws: a live code with a countdown, an expired one
 * struck through, and one already used. `spent` beats `expired` because a code
 * that paired something and then aged out is not a code that timed out.
 */
export type PairingCodeState = 'live' | 'expired' | 'spent';

export type PairingCodeRecord = {
  issuedAt: number;
  expiresAt: number;
  consumedAt: number | null;
};

export function pairingCodeState(record: PairingCodeRecord, now: number): PairingCodeState {
  if (record.consumedAt !== null) return 'spent';
  return now >= record.expiresAt ? 'expired' : 'live';
}

/** Milliseconds until expiry, floored at zero — the source of `Expires in 4:51`. */
export function millisUntilExpiry(record: PairingCodeRecord, now: number): number {
  return Math.max(0, record.expiresAt - now);
}

/** `291000` -> `4:51`. Mono, per DESIGN.md §3: every number is mono. */
export function formatCountdown(millis: number): string {
  const total = Math.floor(millis / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

// ── redemption ───────────────────────────────────────────────────────────────

/**
 * Why a redemption was refused. The brief's first acceptance criterion is that
 * an expired code is refused *with a reason* — the reason is the criterion, not
 * the refusal — so this is a discriminated union carrying the evidence each
 * refusal needs to render, never a bare boolean.
 */
export type RedeemRefusal =
  | { reason: 'malformed' }
  | { reason: 'locked-out'; lockedUntil: number }
  | { reason: 'unknown'; attemptsRemaining: number }
  | { reason: 'expired'; issuedAt: number; expiresAt: number; attemptsRemaining: number }
  | { reason: 'spent'; consumedAt: number; attemptsRemaining: number };

export type RedeemDecision = { ok: true } | ({ ok: false } & RedeemRefusal);

export type RedeemAttemptState = {
  /**
   * Attempts already used by THIS redeeming device, including the one being
   * decided. The caller increments unconditionally before deciding, so a wrong
   * code and an expired code cost exactly the same — an attempt counter that
   * only rises on one branch is itself an oracle (CP §6.1).
   */
  attemptsUsed: number;
  /** Set while a lockout is in force; `null` otherwise. */
  lockedUntil: number | null;
};

export function attemptsRemaining(attemptsUsed: number): number {
  return Math.max(0, MAX_REDEEM_ATTEMPTS - attemptsUsed);
}

export function lockoutExpiryFrom(now: number): number {
  return now + REDEEM_LOCKOUT_MS;
}

/**
 * The whole redemption rule, pure.
 *
 * On distinguishing `expired` from `unknown`: this does tell a guesser that
 * their guess named a real code. Unlike an email address, a pairing code is not
 * enumerable and carries no identity — with 43 bits and five attempts inside a
 * five-minute window the oracle is worth nothing, and the product requirement
 * ("That code expired at 14:26") is explicit. The leak-equalisation rule that
 * governs sign-in (CP §6.1) is deliberately not applied here, and this comment
 * is the stated reason rather than an oversight.
 */
export function decideRedemption(input: {
  submittedCode: string;
  record: PairingCodeRecord | null;
  attempts: RedeemAttemptState;
  now: number;
}): RedeemDecision {
  const { record, attempts, now } = input;

  if (attempts.lockedUntil !== null && now < attempts.lockedUntil) {
    return { ok: false, reason: 'locked-out', lockedUntil: attempts.lockedUntil };
  }

  const code = normalisePairingCode(input.submittedCode);
  if (!isWellFormedPairingCode(code)) return { ok: false, reason: 'malformed' };

  if (attempts.attemptsUsed > MAX_REDEEM_ATTEMPTS) {
    return { ok: false, reason: 'locked-out', lockedUntil: lockoutExpiryFrom(now) };
  }

  const remaining = attemptsRemaining(attempts.attemptsUsed);
  if (record === null) return { ok: false, reason: 'unknown', attemptsRemaining: remaining };

  const state = pairingCodeState(record, now);
  switch (state) {
    case 'spent':
      return {
        ok: false,
        reason: 'spent',
        // `pairingCodeState` returns 'spent' only when consumedAt is non-null.
        consumedAt: record.consumedAt ?? record.expiresAt,
        attemptsRemaining: remaining,
      };
    case 'expired':
      return {
        ok: false,
        reason: 'expired',
        issuedAt: record.issuedAt,
        expiresAt: record.expiresAt,
        attemptsRemaining: remaining,
      };
    case 'live':
      return { ok: true };
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

// ── reachability ─────────────────────────────────────────────────────────────

/**
 * Reachability is a heartbeat, not a ping. A machine that has missed three
 * beats is unreachable — and is kept and dimmed, never dropped: "a fleet that
 * silently drops a machine is how a user concludes the product is broken"
 * (DESIGN.md §7).
 */
export function isReachable(lastSeenAt: number | null, now: number): boolean {
  if (lastSeenAt === null) return false;
  return now - lastSeenAt <= REACHABLE_WINDOW_MS;
}
