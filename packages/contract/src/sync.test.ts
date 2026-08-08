import { describe, expect, it } from 'vitest';
import {
  BUDGET_CONFLICT_RULE,
  PLAIN_SYNC_FIELD_IDS,
  SEALED_KDF,
  SEALED_KDF_ITERATIONS,
  SEALED_SECRET_VERSION,
  SYNC_CONFLICT_RULE,
  SYNC_EXCLUSIONS,
  SYNC_FIELD_IDS,
  SYNC_PASSPHRASE_WARNING,
  SYNC_SCOPE,
  SYNC_STATES,
  type SealedEntry,
  type SyncEnvelope,
  type SyncState,
  emptyEnvelope,
  mergeSyncState,
  sealedSecretSchema,
  syncEnvelopeSchema,
  syncStateDetail,
  syncStateLabel,
} from './sync';
import { PROVIDER_IDS, keyLocationLabel, keyStorageStateSchema, setProviderKeyRequestSchema } from './budget';

const T0 = 1_754_640_000_000;

const box = (overrides: Partial<SealedEntry['secret']> = {}): SealedEntry['secret'] => ({
  v: SEALED_SECRET_VERSION,
  kdf: SEALED_KDF,
  iterations: SEALED_KDF_ITERATIONS,
  salt: 'c2FsdHNhbHRzYWx0c2FsdHNhbHRzYWx0c2FsdHNhbHQ',
  nonce: 'bm9uY2Vub25jZWFh',
  box: 'Y2lwaGVydGV4dA',
  ...overrides,
});

const envelope = (over: Partial<SyncEnvelope> = {}): SyncEnvelope => ({
  ...emptyEnvelope(),
  ...over,
});

describe('SYNC_SCOPE — the disclosure is the payload', () => {
  it('names every field the envelope can carry', () => {
    // The sheet is generated from this array and so is the upload. A field that
    // is uploaded and not disclosed is what this assertion exists to prevent.
    expect(SYNC_SCOPE.map((s) => s.id).sort()).toEqual([...SYNC_FIELD_IDS].sort());
  });

  it('gives every entry a label and a non-empty sentence', () => {
    for (const entry of SYNC_SCOPE) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      // A disclosure row with a blank detail is a row that discloses nothing.
      expect(entry.detail.trim().length).toBeGreaterThan(20);
      expect(entry.detail.trim().endsWith('.')).toBe(true);
    }
  });

  it('marks exactly the provider keys as sealed', () => {
    // The sheet says "sealed on this Mac" only where that is true. Marking a
    // plaintext field sealed would be a false reassurance about key material.
    expect(SYNC_SCOPE.filter((s) => s.sealed).map((s) => s.id)).toEqual(['providerKeys']);
  });

  it('states the exclusions and the passphrase price', () => {
    expect(SYNC_EXCLUSIONS.length).toBeGreaterThanOrEqual(2);
    expect(SYNC_EXCLUSIONS.some((line) => /passphrase/i.test(line))).toBe(true);
    expect(SYNC_PASSPHRASE_WARNING).toMatch(/cannot be reset/);
    expect(SYNC_PASSPHRASE_WARNING).toMatch(/enter your keys again/);
  });

  it('separates the plain fields from the two that never ride the envelope body', () => {
    expect(PLAIN_SYNC_FIELD_IDS).not.toContain('providerKeys');
    // Budgets are disclosed as uploaded — they are — but they travel on their
    // own endpoint rather than in this envelope, because a second copy of a
    // budget value is a second budget table.
    expect(PLAIN_SYNC_FIELD_IDS).not.toContain('budgets');
  });

  it('states both conflict rules in words a person can read', () => {
    expect(SYNC_CONFLICT_RULE).toMatch(/field by field/);
    expect(SYNC_CONFLICT_RULE).toMatch(/sorts first/);
    expect(BUDGET_CONFLICT_RULE).toMatch(/last change/);
  });
});

describe('sealedSecretSchema — no field a plaintext could occupy', () => {
  it('accepts a well-formed box', () => {
    expect(sealedSecretSchema.parse(box())).toEqual(box());
  });

  it('rejects any extra field, which is how a plaintext would arrive', () => {
    const smuggled = { ...box(), plaintext: 'sk-proj-real-key' };
    expect(sealedSecretSchema.safeParse(smuggled).success).toBe(false);
  });

  it('rejects an unknown version rather than guessing at the layout', () => {
    expect(sealedSecretSchema.safeParse({ ...box(), v: 2 }).success).toBe(false);
  });

  it('bounds the ciphertext', () => {
    expect(sealedSecretSchema.safeParse({ ...box(), box: 'A'.repeat(4097) }).success).toBe(false);
  });
});

describe('mergeSyncState — the stated rule, as a pure function', () => {
  const a = envelope({
    fields: {
      appearance: { value: 'dark', updatedAt: T0, deviceId: 'dev_aaaaaaaaaaaaaaaa' },
      endpointUrl: { value: 'https://one.example', updatedAt: T0 + 50, deviceId: 'dev_aaaaaaaaaaaaaaaa' },
    },
  });
  const b = envelope({
    fields: {
      appearance: { value: 'light', updatedAt: T0 + 10, deviceId: 'dev_bbbbbbbbbbbbbbbb' },
      runnerDefaults: { value: 'claude/opus-5/high', updatedAt: T0 + 5, deviceId: 'dev_bbbbbbbbbbbbbbbb' },
    },
  });

  it('takes the later edit per field', () => {
    expect(mergeSyncState(a, b).fields.appearance?.value).toBe('light');
  });

  it('keeps a field the other side never knew about', () => {
    // The whole reason this is per-field. Document-level LWW would drop
    // `endpointUrl` because b is newer overall.
    const merged = mergeSyncState(a, b);
    expect(merged.fields.endpointUrl?.value).toBe('https://one.example');
    expect(merged.fields.runnerDefaults?.value).toBe('claude/opus-5/high');
  });

  it('is commutative — two Macs exchanging updates in either order agree', () => {
    expect(mergeSyncState(a, b)).toEqual(mergeSyncState(b, a));
  });

  it('is idempotent — a replayed write changes nothing', () => {
    const once = mergeSyncState(a, b);
    expect(mergeSyncState(once, b)).toEqual(once);
    expect(mergeSyncState(once, once)).toEqual(once);
  });

  it('is associative over any interleaving', () => {
    const c = envelope({
      fields: { appearance: { value: 'system', updatedAt: T0 + 3, deviceId: 'dev_cccccccccccccccc' } },
    });
    expect(mergeSyncState(mergeSyncState(a, b), c)).toEqual(mergeSyncState(a, mergeSyncState(b, c)));
  });

  it('breaks a same-millisecond tie on device id, not on arrival order', () => {
    // Without this the same two edits produce different answers on two Macs,
    // because "whichever arrived first" is a property of the network.
    const zulu = envelope({
      fields: { appearance: { value: 'zulu', updatedAt: T0, deviceId: 'dev_zzzzzzzzzzzzzzzz' } },
    });
    const alpha = envelope({
      fields: { appearance: { value: 'alpha', updatedAt: T0, deviceId: 'dev_aaaaaaaaaaaaaaaa' } },
    });
    expect(mergeSyncState(zulu, alpha).fields.appearance?.value).toBe('alpha');
    expect(mergeSyncState(alpha, zulu).fields.appearance?.value).toBe('alpha');
  });

  it('merges sealed keys by the same rule', () => {
    const older = envelope({
      keys: { gemini: { secret: box({ box: 'b2xk' }), updatedAt: T0, deviceId: 'dev_aaaaaaaaaaaaaaaa' } },
    });
    const newer = envelope({
      keys: { gemini: { secret: box({ box: 'bmV3' }), updatedAt: T0 + 1, deviceId: 'dev_bbbbbbbbbbbbbbbb' } },
    });
    expect(mergeSyncState(older, newer).keys.gemini?.secret.box).toBe('bmV3');
    expect(mergeSyncState(newer, older).keys.gemini?.secret.box).toBe('bmV3');
  });

  it('produces an envelope the schema still accepts', () => {
    expect(syncEnvelopeSchema.safeParse(mergeSyncState(a, b)).success).toBe(true);
  });

  it('does not mutate either input', () => {
    const left = structuredClone(a);
    const right = structuredClone(b);
    mergeSyncState(left, right);
    expect(left).toEqual(a);
    expect(right).toEqual(b);
  });
});

describe('sync state', () => {
  it('keeps stalled distinct from off', () => {
    // A machine that cannot reach the account has not opted out. Collapsing
    // them would tell a user their decision had been silently revoked.
    expect(SYNC_STATES).toContain('stalled');
    expect(syncStateLabel('stalled')).not.toBe(syncStateLabel('off'));
  });

  it('never renders a blank detail line', () => {
    for (const state of SYNC_STATES) {
      const detail = syncStateDetail({
        state: state as SyncState,
        itemCount: 5,
        lastSyncedLabel: null,
        stalledSinceLabel: null,
      });
      expect(detail.trim().length).toBeGreaterThan(0);
    }
  });

  it('says plainly that nothing has been sent when off', () => {
    const detail = syncStateDetail({ state: 'off', itemCount: 0, lastSyncedLabel: null, stalledSinceLabel: null });
    expect(detail).toMatch(/sent nothing/);
  });

  it('reassures that a stall lost nothing', () => {
    const detail = syncStateDetail({
      state: 'stalled',
      itemCount: 5,
      lastSyncedLabel: null,
      stalledSinceLabel: '13:04',
    });
    expect(detail).toMatch(/13:04/);
    expect(detail).toMatch(/nothing was lost/);
  });
});

describe('keyStorageState — synced is not held-in-cloud', () => {
  it('carries four distinct states', () => {
    expect(keyStorageStateSchema.options).toEqual(['absent', 'held-locally', 'held-in-cloud', 'synced']);
  });

  it('never describes a sealed key as being in the cloud', () => {
    // The distinction is about where money can be spent from: `held-in-cloud`
    // means the server can read it and a sandbox can run with it. `synced`
    // means the server holds a box it cannot open.
    expect(keyLocationLabel('synced')).not.toBe(keyLocationLabel('held-in-cloud'));
    expect(keyLocationLabel('synced')).toMatch(/sealed/);
    expect(keyLocationLabel('held-in-cloud')).toMatch(/cloud/);
  });

  it('gives every state a label', () => {
    for (const state of keyStorageStateSchema.options) {
      expect(keyLocationLabel(state).trim().length).toBeGreaterThan(0);
    }
  });

  it('still has no field a secret could arrive in on the key route', () => {
    const request = { maskedKey: 'sk-•••3f9a', keyState: 'synced' as const };
    expect(setProviderKeyRequestSchema.parse(request)).toEqual(request);
    expect(
      setProviderKeyRequestSchema.safeParse({ ...request, key: 'sk-proj-real' }).success,
    ).toBe(false);
  });

  it('refuses a state nothing can produce', () => {
    // `held-in-cloud` has no producer. Accepting it on the wire would make the
    // contract claim a capability that does not exist.
    expect(
      setProviderKeyRequestSchema.safeParse({ maskedKey: 'x', keyState: 'held-in-cloud' }).success,
    ).toBe(false);
  });
});

describe('envelope shape', () => {
  it('accepts a key entry for every provider and nothing else', () => {
    const keys = Object.fromEntries(
      PROVIDER_IDS.map((p) => [p, { secret: box(), updatedAt: T0, deviceId: 'dev_aaaaaaaaaaaaaaaa' }]),
    );
    expect(syncEnvelopeSchema.safeParse(envelope({ keys })).success).toBe(true);
    expect(
      syncEnvelopeSchema.safeParse(envelope({ keys: { ...keys, anthropic: keys.gemini } as never })).success,
    ).toBe(false);
  });

  it('rejects an unknown field id', () => {
    const bad = { ...emptyEnvelope(), fields: { creditCard: { value: 'x', updatedAt: T0, deviceId: 'd' } } };
    expect(syncEnvelopeSchema.safeParse(bad).success).toBe(false);
  });
});
