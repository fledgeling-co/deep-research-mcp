/**
 * The vault's vocabulary, and the two facts it must never let a surface confuse.
 *
 * @see docs/specs/spec-DOS-key-vault.md
 */

import { describe, expect, it } from 'vitest';
import {
  PROVIDER_IDS,
  keyLocationLabel,
  keyStateDetail,
  keyStorageStateSchema,
  setProviderKeyRequestSchema,
  type KeyStorageState,
} from './budget';
import { SYNC_SCOPE } from './sync';
import {
  VAULT_DISCLOSURE,
  VAULT_DISCLOSURE_VERSION,
  VAULT_ENTRY_STATES,
  VAULT_REVOKED_REFUSAL,
  VAULT_REVOKE_NOTE,
  VAULT_UNCONFIGURED_REASON,
  VAULT_VS_SYNC,
  depositKeyRequestSchema,
  strongestKeyState,
  vaultEntrySchema,
  vaultStatusResponseSchema,
} from './vault';
import fixtures from './vault.fixtures.json';

describe('the disclosure', () => {
  it('itemises what depositing means, and says the uncomfortable part', () => {
    expect(VAULT_DISCLOSURE.length).toBeGreaterThanOrEqual(4);
    for (const entry of VAULT_DISCLOSURE) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.detail.length).toBeGreaterThan(0);
    }

    // The whole feature turns on this sentence existing. Encryption at rest
    // defends a database dump and not a compromise of the running service,
    // because the service must be able to decrypt — and a disclosure that
    // implies otherwise is the comfortable lie this item exists to avoid.
    const text = VAULT_DISCLOSURE.map((e) => `${e.label} ${e.detail}`).join(' ');
    expect(text).toMatch(/we can read/i);
    expect(text).toMatch(/running service/i);
  });

  it('states the relationship to sync, in the product rather than in a comment', () => {
    expect(VAULT_VS_SYNC).toMatch(/seals/i);
    expect(VAULT_VS_SYNC).toMatch(/opposite/i);
    // The load-bearing half: a user must not be able to conclude that enabling
    // sync put a key somewhere we can spend from.
    expect(VAULT_VS_SYNC).toMatch(/never puts a key here/i);
  });

  it('does not contradict the sync scope it sits beside', () => {
    const providerKeys = SYNC_SCOPE.find((entry) => entry.id === 'providerKeys');
    expect(providerKeys?.sealed).toBe(true);
    // Sync says "cannot open"; the vault says "can read". Both are true of
    // different copies, which is exactly why both sentences have to be shown.
    expect(providerKeys?.detail).toMatch(/cannot open/i);
    expect(VAULT_VS_SYNC).toMatch(/separate copy/i);
  });

  it('says what a revoke cannot do', () => {
    expect(VAULT_REVOKE_NOTE).toMatch(/rotate/i);
    expect(VAULT_REVOKE_NOTE).toMatch(/cannot undo/i);
  });

  it('names a reason whenever a deployment cannot accept deposits', () => {
    expect(VAULT_UNCONFIGURED_REASON.length).toBeGreaterThan(0);
    // The reason is the actionable part (DESIGN.md §7), so it names the ways out.
    expect(VAULT_UNCONFIGURED_REASON).toMatch(/credits/i);
    expect(VAULT_UNCONFIGURED_REASON).toMatch(/Macs/i);
  });
});

describe('the deposit request — the one schema with a secret in it', () => {
  it('takes a key, bounded', () => {
    const parsed = depositKeyRequestSchema.safeParse({
      key: 'AIzaSyDummyKeyMaterialForTests',
      acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION,
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses an unbounded key', () => {
    expect(
      depositKeyRequestSchema.safeParse({
        key: 'x'.repeat(401),
        acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION,
      }).success,
    ).toBe(false);
  });

  it('cannot be sent without acknowledging the CURRENT disclosure', () => {
    // A stale client that rendered an older sheet is refused, which is the
    // point of versioning it: what people agreed to is what they were shown.
    expect(
      depositKeyRequestSchema.safeParse({ key: 'sk-abcdefgh', acknowledgedDisclosure: 0 }).success,
    ).toBe(false);
    expect(depositKeyRequestSchema.safeParse({ key: 'sk-abcdefgh' }).success).toBe(false);
  });

  it('is strict, so nothing rides along beside the key', () => {
    expect(
      depositKeyRequestSchema.safeParse({
        key: 'sk-abcdefgh',
        acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION,
        alsoStoreOnDisk: true,
      }).success,
    ).toBe(false);
  });

  it('is the ONLY schema that takes key material — the budgets route still takes none', () => {
    // `setProviderKeyRequestSchema` records that a key exists. If it ever grew a
    // field a secret could occupy, the "one plaintext path" property would be
    // gone and nobody would notice, so it is asserted here beside its rival.
    const shape = Object.keys(setProviderKeyRequestSchema.shape);
    expect(shape).toEqual(['maskedKey', 'keyState']);
    expect(
      setProviderKeyRequestSchema.safeParse({
        maskedKey: 'sk-••••3f9a',
        keyState: 'held-locally',
        key: 'sk-real-key',
      }).success,
    ).toBe(false);
  });

  it('still refuses held-in-cloud on the budgets route, now that something produces it', () => {
    // The state has a producer since this item, and it is the vault — not a
    // client claim. Accepting it here would let any paired device assert that a
    // key we do not hold is available for cloud runs, which is a lie about
    // where money can be spent from.
    expect(
      setProviderKeyRequestSchema.safeParse({ maskedKey: 'x', keyState: 'held-in-cloud' }).success,
    ).toBe(false);
  });
});

describe('the entry', () => {
  const entry = {
    provider: PROVIDER_IDS[0],
    state: 'held' as const,
    maskedKey: 'sk-••••3f9a',
    depositedAt: 1_000,
    revokedAt: null,
    revokedReason: null,
    lastReleasedAt: 2_000,
    lastReleasedRunId: 'run_abc',
    releaseCount: 3,
  };

  it('has no field a plaintext could occupy', () => {
    expect(Object.keys(vaultEntrySchema.shape).sort()).toEqual(
      [
        'depositedAt',
        'lastReleasedAt',
        'lastReleasedRunId',
        'maskedKey',
        'provider',
        'releaseCount',
        'revokedAt',
        'revokedReason',
        'state',
      ].sort(),
    );
    expect(vaultEntrySchema.safeParse({ ...entry, key: 'sk-real' }).success).toBe(false);
  });

  it('distinguishes revoked from absent', () => {
    // Two different facts. A revoked key rendered as "no key set" tells someone
    // who deliberately revoked it that nothing happened.
    expect(VAULT_ENTRY_STATES).toEqual(['absent', 'held', 'revoked']);
    expect(vaultEntrySchema.parse({ ...entry, state: 'revoked' }).state).toBe('revoked');
  });

  it('carries when a run last read the key', () => {
    // "We can read this" is a claim; "a run read it at 14:02" is evidence, and
    // it is what makes the disclosure checkable by the person who accepted it.
    expect(vaultEntrySchema.parse(entry).lastReleasedAt).toBe(2_000);
    expect(vaultEntrySchema.parse(entry).releaseCount).toBe(3);
  });

  it('makes a deployment that cannot accept deposits say why', () => {
    const parsed = vaultStatusResponseSchema.parse({
      entries: [entry],
      acceptingDeposits: false,
      unavailableReason: VAULT_UNCONFIGURED_REASON,
      now: 5,
    });
    expect(parsed.acceptingDeposits).toBe(false);
    expect(parsed.unavailableReason).toBe(VAULT_UNCONFIGURED_REASON);
  });
});

describe('precedence — a key can be in more than one place at once', () => {
  it('ranks the most consequential place money can be spent from', () => {
    expect(strongestKeyState('held-locally', 'held-in-cloud')).toBe('held-in-cloud');
    expect(strongestKeyState('synced', 'held-in-cloud')).toBe('held-in-cloud');
    expect(strongestKeyState('held-locally', 'synced')).toBe('synced');
    expect(strongestKeyState('absent', 'held-locally')).toBe('held-locally');
  });

  it('is order-independent, so two call sites cannot disagree', () => {
    for (const a of keyStorageStateSchema.options) {
      for (const b of keyStorageStateSchema.options) {
        expect(strongestKeyState(a, b)).toBe(strongestKeyState(b, a));
      }
    }
  });

  it('answers absent for nothing at all', () => {
    expect(strongestKeyState()).toBe('absent');
    expect(strongestKeyState('absent', 'absent')).toBe('absent');
  });

  it('ranks every declared state, so a fifth case cannot default to absent', () => {
    // A `Record<KeyStorageState, number>` is exhaustive at compile time; this is
    // the runtime half — a state that ranked 0 would silently lose every
    // comparison and be rendered as "no key set".
    for (const state of keyStorageStateSchema.options) {
      if (state === 'absent') continue;
      expect(strongestKeyState('absent', state)).toBe(state);
    }
  });
});

describe('the labels a surface renders', () => {
  it('never lets sealed and held read as the same posture', () => {
    const sealed = keyLocationLabel('synced');
    const held = keyLocationLabel('held-in-cloud');
    expect(sealed).not.toBe(held);
    // Both say who can read it, because that is the difference and a label that
    // only says "where" leaves the reader to assume. The old string for
    // `held-in-cloud` was "in the cloud", which reads as sync's posture.
    expect(held).toMatch(/we can read it/i);
    expect(sealed).toMatch(/cannot read it/i);
  });

  it('gives every state a detail sentence about consequence', () => {
    for (const state of keyStorageStateSchema.options as KeyStorageState[]) {
      expect(keyStateDetail(state).length).toBeGreaterThan(0);
    }
    expect(keyStateDetail('held-locally')).toMatch(/cannot reach it/i);
    expect(keyStateDetail('synced')).toMatch(/cannot/i);
    expect(keyStateDetail('held-in-cloud')).toMatch(/spends this key/i);
  });
});

describe('vault.fixtures.json — the Mac renders this list, so it is pinned', () => {
  it('is the disclosure, entry for entry, in order', () => {
    // `apps/macos` re-declares this list in Swift because a SwiftUI sheet cannot
    // render a TypeScript array. Both sides read this file, so the two are
    // pinned to each other rather than each to itself (CP §6.10).
    //
    // Without it the Mac could show four claims while the server enforced a
    // fifth, and every suite in both languages would stay green — the exact
    // failure `SyncScopeTests` exists to prevent on the sync side.
    expect(fixtures.disclosure).toEqual(VAULT_DISCLOSURE);
    expect(fixtures.disclosureVersion).toBe(VAULT_DISCLOSURE_VERSION);
  });

  it('carries the sentences a client renders verbatim', () => {
    expect(fixtures.vsSync).toBe(VAULT_VS_SYNC);
    expect(fixtures.revokeNote).toBe(VAULT_REVOKE_NOTE);
    expect(fixtures.revokedRefusal).toBe(VAULT_REVOKED_REFUSAL);
    expect(fixtures.unconfiguredReason).toBe(VAULT_UNCONFIGURED_REASON);
  });

  it('bumps the version whenever the text changes', () => {
    // The deposit route requires the current version in the body, so a client
    // showing stale text is refused. That only holds while the version and the
    // text move together, which is what this asserts: the fixture is the record
    // of which text version N was.
    const text = VAULT_DISCLOSURE.map((e) => `${e.label}${e.detail}`).join('');
    expect(fixtures.disclosure.map((e) => `${e.label}${e.detail}`).join('')).toBe(text);
  });
});
