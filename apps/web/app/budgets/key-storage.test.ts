import { describe, expect, it } from 'vitest';
import {
  VAULT_REVOKE_NOTE,
  VAULT_UNCONFIGURED_REASON,
  type VaultEntry,
  type VaultStatusResponse,
} from '@dossier/contract';
import { toKeyStorageCard } from './key-storage';

const ZONE = 'Pacific/Auckland';
const AT = Date.UTC(2026, 7, 9, 2, 9, 0);

const entry = (over: Partial<VaultEntry> = {}): VaultEntry => ({
  provider: 'gemini',
  state: 'held',
  maskedKey: 'sk-••••3f9a',
  depositedAt: AT,
  revokedAt: null,
  revokedReason: null,
  lastReleasedAt: null,
  lastReleasedRunId: null,
  releaseCount: 0,
  ...over,
});

const status = (over: Partial<VaultStatusResponse> = {}): VaultStatusResponse => ({
  entries: [],
  acceptingDeposits: true,
  unavailableReason: null,
  now: AT,
  ...over,
});

describe('sealed and held never read alike', () => {
  it('says who can read the key, on both', () => {
    const sealed = toKeyStorageCard({ provider: 'gemini', state: 'synced', vault: status(), zone: ZONE });
    const held = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry()] }),
      zone: ZONE,
    });

    expect(sealed.locationLabel).not.toBe(held.locationLabel);
    expect(held.locationLabel).toMatch(/we can read it/i);
    expect(sealed.locationLabel).toMatch(/cannot read it/i);
    // And the detail line, which is where a person actually decides.
    expect(sealed.detail).toMatch(/cloud run cannot/i);
    expect(held.detail).toMatch(/cloud run spends/i);
  });

  it('tells a locally-held key it is out of the cloud’s reach', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-locally',
      vault: status(),
      zone: ZONE,
    });
    expect(card.detail).toMatch(/cannot reach it/i);
    expect(card.actions.map((a) => a.kind)).toEqual(['deposit']);
  });
});

describe('the actions offered', () => {
  it('offers a deposit when nothing is held', () => {
    const card = toKeyStorageCard({ provider: 'gemini', state: 'absent', vault: status(), zone: ZONE });
    expect(card.actions.map((a) => a.kind)).toEqual(['deposit']);
    expect(card.unavailableReason).toBeNull();
  });

  it('offers a revoke when a key is held', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry()] }),
      zone: ZONE,
    });
    expect(card.actions.map((a) => a.kind)).toEqual(['revoke']);
  });

  it('offers depositing again first on a revoked key, then removing the record', () => {
    // Depositing is the fix for the thing they revoked, so it leads; removing
    // the record is how the row gets clean again, and the funding refusal for a
    // revoked key names exactly that as a way out.
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'absent',
      vault: status({ entries: [entry({ state: 'revoked', revokedAt: AT, revokedReason: 'Revoked from your account' })] }),
      zone: ZONE,
    });
    expect(card.actions.map((a) => a.kind)).toEqual(['deposit', 'forget']);
  });

  it('still offers a revoke when the deployment has lost its encryption key', () => {
    // It cannot release the ciphertext either way, but the person who deposited
    // it is entitled to have it destroyed, and refusing that because of an
    // operational fault of ours would be the wrong way round.
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry()], acceptingDeposits: false, unavailableReason: VAULT_UNCONFIGURED_REASON }),
      zone: ZONE,
    });
    expect(card.actions.map((a) => a.kind)).toEqual(['revoke']);
  });
});

describe('a deployment that cannot hold keys states the reason instead of a dead button', () => {
  it('draws no deposit action and names why', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'absent',
      vault: status({ acceptingDeposits: false, unavailableReason: VAULT_UNCONFIGURED_REASON }),
      zone: ZONE,
    });
    // The gated credits frame set the precedent: a disabled control in a
    // different hat is still a disabled control.
    expect(card.actions).toEqual([]);
    expect(card.unavailableReason).toBe(VAULT_UNCONFIGURED_REASON);
  });

  it('falls back to the contract’s sentence rather than leaving it blank', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'absent',
      vault: status({ acceptingDeposits: false, unavailableReason: null }),
      zone: ZONE,
    });
    expect(card.unavailableReason).toBe(VAULT_UNCONFIGURED_REASON);
  });

  it('does not blame the deployment when the status simply failed to load', () => {
    // A failed fetch and a deployment with no encryption key are different
    // facts, and telling somebody their deployment cannot hold keys because a
    // request timed out is the kind of wrong that gets acted on.
    const card = toKeyStorageCard({ provider: 'gemini', state: 'absent', vault: null, zone: ZONE });
    expect(card.actions).toEqual([]);
    expect(card.unavailableReason).toMatch(/could not be read/i);
    expect(card.unavailableReason).not.toBe(VAULT_UNCONFIGURED_REASON);
  });
});

describe('the evidence half of the disclosure', () => {
  it('says when a cloud run last read the key, and how often', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry({ lastReleasedAt: AT, lastReleasedRunId: 'run_1', releaseCount: 1 })] }),
      zone: ZONE,
    });
    expect(card.lastUsedLabel).toBe('Read by a cloud run once · last 9 Aug 14:09');
  });

  it('pluralises past one', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry({ lastReleasedAt: AT, releaseCount: 4 })] }),
      zone: ZONE,
    });
    expect(card.lastUsedLabel).toBe('Read by a cloud run 4 times · last 9 Aug 14:09');
  });

  it('says nothing at all when it has never been read', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry()] }),
      zone: ZONE,
    });
    expect(card.lastUsedLabel).toBeNull();
  });
});

describe('a revoked key', () => {
  const revoked = status({
    entries: [entry({ state: 'revoked', revokedAt: AT, revokedReason: 'Revoked from your account' })],
  });

  it('says so, with when and why — never as "no key set"', () => {
    const card = toKeyStorageCard({ provider: 'gemini', state: 'absent', vault: revoked, zone: ZONE });
    expect(card.revokedLabel).toBe('Revoked 9 Aug 14:09 · Revoked from your account');
  });

  it('carries the sentence a deletion cannot make true on its own', () => {
    const card = toKeyStorageCard({ provider: 'gemini', state: 'absent', vault: revoked, zone: ZONE });
    // Destroying our copy does not un-leak a key that may already have leaked.
    expect(card.revokeNote).toBe(VAULT_REVOKE_NOTE);
  });

  it('carries neither on a held key', () => {
    const card = toKeyStorageCard({
      provider: 'gemini',
      state: 'held-in-cloud',
      vault: status({ entries: [entry()] }),
      zone: ZONE,
    });
    expect(card.revokedLabel).toBeNull();
    expect(card.revokeNote).toBeNull();
  });
});
