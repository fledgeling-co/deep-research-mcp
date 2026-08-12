import { describe, expect, it } from 'vitest';
import {
  MAX_VAULT_EXECUTOR,
  MAX_VAULT_HISTORY_RETURNED,
  VAULT_RELEASE_OUTCOMES,
  releasedKeyMaterial,
  vaultOutcomeDetail,
  vaultReleaseEventSchema,
  vaultReleaseHistorySchema,
  type VaultReleaseEvent,
} from './vault-history';

const EVENT: VaultReleaseEvent = {
  id: 'vrl_1',
  at: 1_760_000_000_000,
  provider: 'gemini',
  executor: 'cloud-executor@sandbox-7',
  outcome: 'released',
};

describe('the release outcome set', () => {
  /**
   * The three refusal strings here are the three `VaultService.release` already
   * returns as its `reason`. If that union gains a fourth, this test is what
   * says the log cannot record it — a release the log describes as something
   * else is worse than one it does not describe at all.
   */
  it('covers every reason a release can be refused, and success', () => {
    expect([...VAULT_RELEASE_OUTCOMES]).toEqual(['released', 'absent', 'revoked', 'unopenable']);
  });

  it('distinguishes the one outcome that handed over key material', () => {
    expect(releasedKeyMaterial('released')).toBe(true);
    for (const outcome of VAULT_RELEASE_OUTCOMES.filter((o) => o !== 'released')) {
      expect(releasedKeyMaterial(outcome)).toBe(false);
    }
  });

  it('says what each outcome means, in a sentence, for every member', () => {
    for (const outcome of VAULT_RELEASE_OUTCOMES) {
      expect(vaultOutcomeDetail(outcome).length).toBeGreaterThan(10);
    }
  });
});

describe('the admin wire row', () => {
  it('accepts a well-formed event', () => {
    expect(vaultReleaseEventSchema.safeParse(EVENT).success).toBe(true);
  });

  /**
   * The redaction, asserted on the schema as well as on the response.
   *
   * `spec-DOS-vault-history` D5: the stored row carries `fleetId` and `runId`
   * and the wire row carries neither. `.strict()` is what makes a future spread
   * a parse failure rather than a silent ship, and this is the test that fails
   * if somebody relaxes it.
   */
  it('refuses a tenant identifier outright', () => {
    expect(vaultReleaseEventSchema.safeParse({ ...EVENT, fleetId: 'flt_1' }).success).toBe(false);
    expect(vaultReleaseEventSchema.safeParse({ ...EVENT, runId: 'run_1' }).success).toBe(false);
  });

  it('refuses a key, however it is spelled', () => {
    expect(vaultReleaseEventSchema.safeParse({ ...EVENT, key: 'sk-live-1' }).success).toBe(false);
    expect(vaultReleaseEventSchema.safeParse({ ...EVENT, maskedKey: 'sk-••1' }).success).toBe(false);
  });

  it('requires an executor, and bounds it', () => {
    expect(vaultReleaseEventSchema.safeParse({ ...EVENT, executor: '' }).success).toBe(false);
    const long = { ...EVENT, executor: 'x'.repeat(MAX_VAULT_EXECUTOR + 1) };
    expect(vaultReleaseEventSchema.safeParse(long).success).toBe(false);
    expect(
      vaultReleaseEventSchema.safeParse({ ...EVENT, executor: 'x'.repeat(MAX_VAULT_EXECUTOR) })
        .success,
    ).toBe(true);
  });
});

describe('one key’s history', () => {
  const history = {
    provider: 'gemini' as const,
    events: [EVENT],
    firstAt: EVENT.at,
    lastAt: EVENT.at,
    released: 1,
    refused: 0,
    truncated: false,
    readAt: EVENT.at + 5,
  };

  it('accepts a well-formed history', () => {
    expect(vaultReleaseHistorySchema.safeParse(history).success).toBe(true);
  });

  /**
   * A key that has never been read is a real answer, not an absent one — which
   * is why the timestamps are nullable rather than the whole history being.
   */
  it('represents a key nothing has ever read', () => {
    const never = { ...history, events: [], firstAt: null, lastAt: null, released: 0, refused: 0 };
    expect(vaultReleaseHistorySchema.safeParse(never).success).toBe(true);
  });

  it('refuses a tenant identifier at the top level too', () => {
    expect(vaultReleaseHistorySchema.safeParse({ ...history, fleetId: 'flt_1' }).success).toBe(
      false,
    );
  });

  it('bounds what a single read may return', () => {
    expect(MAX_VAULT_HISTORY_RETURNED).toBeLessThanOrEqual(50);
  });

  /**
   * `truncated` is required, not optional, and this is the test that keeps it
   * so. On a security log "when did it start" and "the oldest row I am showing
   * you" are opposite conclusions in an incident, and a surface that cannot
   * tell them apart will state the wrong one confidently.
   */
  it('cannot describe a window without saying whether it is the whole story', () => {
    const { truncated: _omitted, ...withoutFlag } = history;
    expect(vaultReleaseHistorySchema.safeParse(withoutFlag).success).toBe(false);
  });
});
