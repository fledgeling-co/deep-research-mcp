import { describe, expect, it } from 'vitest';
import {
  CODE_TTL_MS,
  HEARTBEAT_INTERVAL_MS,
  MAX_REDEEM_ATTEMPTS,
  REACHABLE_WINDOW_MS,
  REDEEM_LOCKOUT_MS,
  attemptsRemaining,
  decideRedemption,
  formatCountdown,
  isReachable,
  millisUntilExpiry,
  pairingCodeState,
  type PairingCodeRecord,
} from './policy';

const T0 = 1_754_640_000_000; // a fixed clock; nothing here reads the wall clock

const liveCode = (over: Partial<PairingCodeRecord> = {}): PairingCodeRecord => ({
  issuedAt: T0,
  expiresAt: T0 + CODE_TTL_MS,
  consumedAt: null,
  ...over,
});

describe('the constants the mock settles', () => {
  it('matches "Codes last five minutes" and "Issued 14:21, expired 14:26"', () => {
    expect(CODE_TTL_MS).toBe(5 * 60_000);
  });

  it('matches "4 of 5 attempts left · then this device waits 15 minutes"', () => {
    expect(MAX_REDEEM_ATTEMPTS).toBe(5);
    expect(REDEEM_LOCKOUT_MS).toBe(15 * 60_000);
    expect(attemptsRemaining(1)).toBe(4);
  });

  it('treats a machine as unreachable after three missed beats', () => {
    expect(REACHABLE_WINDOW_MS).toBe(3 * HEARTBEAT_INTERVAL_MS);
  });
});

describe('pairingCodeState', () => {
  it('is live inside the window', () => {
    expect(pairingCodeState(liveCode(), T0 + 1)).toBe('live');
  });

  it('is expired at the boundary, not one tick after it', () => {
    expect(pairingCodeState(liveCode(), T0 + CODE_TTL_MS)).toBe('expired');
  });

  it('is spent in preference to expired — a used code did not time out', () => {
    const used = liveCode({ consumedAt: T0 + 1_000 });
    expect(pairingCodeState(used, T0 + CODE_TTL_MS + 60_000)).toBe('spent');
  });
});

describe('the countdown', () => {
  it('renders "4:51", the mock\'s own value', () => {
    expect(formatCountdown(291_000)).toBe('4:51');
  });

  it('pads the seconds and floors at zero', () => {
    expect(formatCountdown(65_000)).toBe('1:05');
    expect(millisUntilExpiry(liveCode(), T0 + CODE_TTL_MS + 10_000)).toBe(0);
    expect(formatCountdown(0)).toBe('0:00');
  });
});

describe('decideRedemption — A1: refused WITH a reason', () => {
  const attempts = { attemptsUsed: 1, lockedUntil: null };

  it('accepts a live code', () => {
    const d = decideRedemption({
      submittedCode: 'K7M · 4QP · 92X',
      record: liveCode(),
      attempts,
      now: T0 + 1_000,
    });
    expect(d.ok).toBe(true);
  });

  it('refuses an expired code and states WHEN it was issued and expired', () => {
    const record = liveCode();
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record,
      attempts,
      now: T0 + CODE_TTL_MS + 1,
    });
    expect(d.ok).toBe(false);
    if (d.ok) throw new Error('unreachable');
    expect(d.reason).toBe('expired');
    // The reason IS the acceptance criterion: the surface renders
    // "That code expired at 14:26" from these two fields.
    expect(d).toMatchObject({ issuedAt: record.issuedAt, expiresAt: record.expiresAt });
    expect(d).toHaveProperty('attemptsRemaining', 4);
  });

  it('refuses an already-redeemed code as spent, not as wrong', () => {
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: liveCode({ consumedAt: T0 + 2_000 }),
      attempts,
      now: T0 + 3_000,
    });
    expect(d).toMatchObject({ ok: false, reason: 'spent', consumedAt: T0 + 2_000 });
  });

  it('refuses an unknown code with the attempts that remain', () => {
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: null,
      attempts: { attemptsUsed: 2, lockedUntil: null },
      now: T0,
    });
    expect(d).toMatchObject({ ok: false, reason: 'unknown', attemptsRemaining: 3 });
  });

  it('refuses malformed input before it can cost a lookup', () => {
    expect(
      decideRedemption({ submittedCode: 'nope', record: liveCode(), attempts, now: T0 }),
    ).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses everything while locked out, even the correct code', () => {
    const lockedUntil = T0 + REDEEM_LOCKOUT_MS;
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: liveCode(),
      attempts: { attemptsUsed: 5, lockedUntil },
      now: T0 + 1_000,
    });
    expect(d).toEqual({ ok: false, reason: 'locked-out', lockedUntil });
  });

  it('lets the correct code through once the lockout has elapsed', () => {
    const lockedUntil = T0 + REDEEM_LOCKOUT_MS;
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: liveCode({ expiresAt: T0 + REDEEM_LOCKOUT_MS + CODE_TTL_MS }),
      attempts: { attemptsUsed: 0, lockedUntil },
      now: lockedUntil + 1,
    });
    expect(d.ok).toBe(true);
  });

  it('locks out on the attempt past the cap', () => {
    const d = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: null,
      attempts: { attemptsUsed: MAX_REDEEM_ATTEMPTS + 1, lockedUntil: null },
      now: T0,
    });
    expect(d).toMatchObject({ ok: false, reason: 'locked-out' });
  });

  it('costs an attempt identically whichever way it fails', () => {
    // A counter that only rises on one branch is itself an oracle (CP §6.1).
    // The caller increments unconditionally, so the decision reports the same
    // remaining count for a wrong code and for an expired one.
    const at = { attemptsUsed: 3, lockedUntil: null };
    const wrong = decideRedemption({ submittedCode: 'K7M4QP92X', record: null, attempts: at, now: T0 });
    const stale = decideRedemption({
      submittedCode: 'K7M4QP92X',
      record: liveCode(),
      attempts: at,
      now: T0 + CODE_TTL_MS + 1,
    });
    expect(wrong).toHaveProperty('attemptsRemaining', 2);
    expect(stale).toHaveProperty('attemptsRemaining', 2);
  });
});

describe('isReachable — A3: unreachable is a state, not a deletion', () => {
  it('holds through three missed beats and drops after', () => {
    expect(isReachable(T0, T0 + REACHABLE_WINDOW_MS)).toBe(true);
    expect(isReachable(T0, T0 + REACHABLE_WINDOW_MS + 1)).toBe(false);
  });

  it('treats a device that never beat as unreachable rather than throwing', () => {
    expect(isReachable(null, T0)).toBe(false);
  });
});
