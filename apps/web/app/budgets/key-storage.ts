import {
  VAULT_REVOKE_NOTE,
  VAULT_UNCONFIGURED_REASON,
  formatLedgerWhen,
  keyLocationLabel,
  keyStateDetail,
  type KeyStorageState,
  type ProviderId,
  type VaultEntry,
  type VaultStatusResponse,
} from '@dossier/contract';

/**
 * What each budget card says about where its key is, and what can be done
 * about it.
 *
 * Kept out of the `.tsx` for the reason `budget-cards.ts` is: the rule this
 * screen exists to protect — that "sealed in your account" and "held for cloud
 * runs" never read alike — is asserted against a value rather than against a
 * snapshot of markup.
 *
 * The two facts have different shapes and that is why they are separate fields.
 * `state` is where the money can be spent from, derived by the API from the
 * vault. `entry` is the vault's own record, which exists only for a key that
 * was deposited and which survives a revoke as a tombstone.
 */

export type KeyStorageAction = {
  kind: 'deposit' | 'revoke' | 'forget';
  label: string;
};

export type KeyStorageCard = {
  provider: ProviderId;
  state: KeyStorageState;
  /** Where the key is AND who can read it — never one without the other. */
  locationLabel: string;
  /** What that means for a run. */
  detail: string;
  /**
   * `Last read by a cloud run · 9 Aug 14:09`, or null.
   *
   * The evidence half of the disclosure. "We can read this" is what somebody
   * agreed to; this is how they check it happened.
   */
  lastUsedLabel: string | null;
  /** `Revoked 9 Aug 14:09 · Revoked from your account`, or null. */
  revokedLabel: string | null;
  /** The sentence a revoke cannot make true on its own. Null unless revoked. */
  revokeNote: string | null;
  actions: KeyStorageAction[];
  /**
   * Why there is no deposit action, when there is none.
   *
   * Never blank while `actions` carries no deposit and one would otherwise be
   * offered. DESIGN.md §7: an unavailable thing states its reason, and — per
   * the gated credits frame `DOS-credits` drew — it states it INSTEAD of
   * drawing a disabled control, not beside one.
   */
  unavailableReason: string | null;
};

export function toKeyStorageCard(input: {
  provider: ProviderId;
  state: KeyStorageState;
  vault: VaultStatusResponse | null;
  zone: string;
}): KeyStorageCard {
  const entry = input.vault?.entries.find((e) => e.provider === input.provider) ?? null;
  // A null status is a failed fetch, not a configured deployment refusing. It
  // must not read as "this deployment cannot hold keys", so the deposit action
  // is withheld with its own reason rather than borrowing that one.
  const accepting = input.vault?.acceptingDeposits ?? false;

  return {
    provider: input.provider,
    state: input.state,
    locationLabel: keyLocationLabel(input.state),
    detail: keyStateDetail(input.state),
    lastUsedLabel: lastUsedLabelFor(entry, input.zone),
    revokedLabel: revokedLabelFor(entry, input.zone),
    revokeNote: entry?.state === 'revoked' ? VAULT_REVOKE_NOTE : null,
    actions: actionsFor(entry, accepting),
    unavailableReason: unavailableReasonFor(entry, input.vault),
  };
}

function actionsFor(entry: VaultEntry | null, accepting: boolean): KeyStorageAction[] {
  // Revoking is offered whatever the keyring's state. A deployment that has
  // lost its encryption key cannot release the ciphertext — but the person who
  // deposited it is entitled to have it destroyed, and refusing that because of
  // an operational fault of ours would be the wrong way round.
  if (entry?.state === 'held') return [{ kind: 'revoke', label: 'Revoke' }];

  if (entry?.state === 'revoked') {
    const actions: KeyStorageAction[] = [{ kind: 'forget', label: 'Remove the record' }];
    // Depositing again is the fix for the thing they revoked, so it leads.
    if (accepting) actions.unshift({ kind: 'deposit', label: 'Hold a key again' });
    return actions;
  }

  return accepting ? [{ kind: 'deposit', label: 'Hold for cloud runs' }] : [];
}

function unavailableReasonFor(
  entry: VaultEntry | null,
  status: VaultStatusResponse | null,
): string | null {
  if (entry?.state === 'held') return null;
  if (status === null) {
    return 'Whether a key can be held for cloud runs could not be read just now. Nothing has changed.';
  }
  if (status.acceptingDeposits) return null;
  return status.unavailableReason ?? VAULT_UNCONFIGURED_REASON;
}

function lastUsedLabelFor(entry: VaultEntry | null, zone: string): string | null {
  if (entry === null || entry.lastReleasedAt === null) return null;
  const times = entry.releaseCount === 1 ? 'once' : `${entry.releaseCount} times`;
  return `Read by a cloud run ${times} · last ${formatLedgerWhen(entry.lastReleasedAt, zone)}`;
}

function revokedLabelFor(entry: VaultEntry | null, zone: string): string | null {
  if (entry === null || entry.state !== 'revoked' || entry.revokedAt === null) return null;
  const reason = entry.revokedReason;
  const when = formatLedgerWhen(entry.revokedAt, zone);
  return reason === null ? `Revoked ${when}` : `Revoked ${when} · ${reason}`;
}
