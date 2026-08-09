import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  VAULT_DISCLOSURE,
  VAULT_REVOKE_NOTE,
  VAULT_UNCONFIGURED_REASON,
  VAULT_VS_SYNC,
  type VaultEntry,
  type VaultStatusResponse,
} from '@dossier/contract';
import { toKeyStorageCard } from './key-storage';
import { DepositSheet, KeyStorageSection } from './key-storage-section';

/**
 * The rendered key-storage band.
 *
 * The view model is asserted directly in `key-storage.test.ts`; this covers
 * what only a render can. Tested against the rendered string rather than a
 * browser, for the reason `budgets-aside.test.tsx` gives: most of the design
 * contract is an assertion ABOUT MARKUP, and those are cheaper and far more
 * precise here — and adding a browser testing library would touch
 * `pnpm-lock.yaml`, which two branches in flight also touch.
 */

const NOW = Date.UTC(2026, 7, 9, 2, 9, 0);

const entry = (over: Partial<VaultEntry> = {}): VaultEntry => ({
  provider: 'gemini',
  state: 'held',
  maskedKey: 'sk-••••3f9a',
  depositedAt: NOW,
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
  now: NOW,
  ...over,
});

function band(
  state: 'absent' | 'held-locally' | 'held-in-cloud' | 'synced',
  vault: VaultStatusResponse | null,
): string {
  return renderToStaticMarkup(
    <KeyStorageSection
      provider="gemini"
      providerLabel="Google Gemini"
      card={toKeyStorageCard({ provider: 'gemini', state, vault, zone: 'UTC' })}
      onChanged={() => undefined}
    />,
  );
}

describe('the key-storage band', () => {
  it('says who can read a held key, and never in a sealed key’s words', () => {
    expect(band('held-in-cloud', status({ entries: [entry()] }))).toContain('we can read it');
    expect(band('synced', status())).toContain('we cannot read it');
    // The two must not be interchangeable anywhere on the surface.
    expect(band('synced', status())).not.toContain('we can read it');
  });

  it('offers a deposit on a key the cloud cannot reach, and a revoke on one it can', () => {
    expect(band('held-locally', status())).toContain('Hold for cloud runs');
    expect(band('held-in-cloud', status({ entries: [entry()] }))).toContain('Revoke');
  });

  it('states the reason instead of drawing a dead deposit button', () => {
    const markup = band(
      'absent',
      status({ acceptingDeposits: false, unavailableReason: VAULT_UNCONFIGURED_REASON }),
    );
    expect(markup).toContain(VAULT_UNCONFIGURED_REASON);
    // Absent, not disabled. A disabled control in a different hat is still a
    // disabled control — the gated credits frame set that precedent.
    expect(markup).not.toContain('Hold for cloud runs');
    expect(markup).not.toContain('disabled');
  });

  it('never renders a revoked key as "no key set", and says what a delete cannot do', () => {
    const markup = band(
      'absent',
      status({
        entries: [entry({ state: 'revoked', revokedAt: NOW, revokedReason: 'Revoked from your account' })],
      }),
    );
    expect(markup).toContain('Revoked 9 Aug');
    expect(markup).toContain('Remove the record');
    expect(markup).toContain(VAULT_REVOKE_NOTE);
  });

  it('shows when a cloud run last read the key', () => {
    const markup = band(
      'held-in-cloud',
      status({ entries: [entry({ lastReleasedAt: NOW, releaseCount: 3 })] }),
    );
    expect(markup).toContain('Read by a cloud run 3 times');
  });

  it('declares no filled proof-red moment', () => {
    // The budgets viewport never had one — every control on it is a hairline or
    // a text button — and a deposit button is not where that changes.
    const markup = band('held-locally', status());
    expect(markup).not.toContain('btnPrimary');
    expect(markup).not.toMatch(/background:\s*var\(--proof\)/);
  });
});

describe('the disclosure sheet', () => {
  const markup = renderToStaticMarkup(
    <DepositSheet provider="gemini" providerLabel="Google Gemini" onDone={() => undefined} />,
  );

  it('renders every disclosed item, not a summary of them', () => {
    // The sheet iterates `VAULT_DISCLOSURE` for the reason the sync sheet
    // iterates `SYNC_SCOPE`: a hand-written paragraph is true on the day it is
    // written and cannot be checked against what the code does.
    for (const item of VAULT_DISCLOSURE) {
      expect(markup).toContain(item.label);
    }
    expect(VAULT_DISCLOSURE.length).toBeGreaterThanOrEqual(4);
  });

  it('states the relationship to sync, where the decision is made', () => {
    expect(markup).toContain('separate copy');
    expect(markup).toContain(VAULT_VS_SYNC.slice(0, 60));
  });

  it('does not hand the key to a password manager or a spellchecker', () => {
    // Case-insensitive: `renderToStaticMarkup` emits React's own camelCase
    // spelling while a browser's DOM lowercases it, and the attribute is the
    // same attribute either way.
    expect(markup).toContain('type="password"');
    expect(markup).toMatch(/autocomplete="off"/i);
    expect(markup).toMatch(/spellcheck="false"/i);
    // And it asks a person for their key in words a person uses.
    expect(markup).toContain('Your Google Gemini key');
  });

  it('starts with the action unavailable, so an empty field cannot be submitted', () => {
    expect(markup).toContain('disabled');
  });
});
