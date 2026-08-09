import type { ProviderId } from '@dossier/contract';
import type { VaultSealed } from './vault.crypto';

export const VAULT_STORE = Symbol('VaultStore');

/**
 * One provider key held for cloud execution, as it sits in storage.
 *
 * ## What a revoked document keeps, and what it does not
 *
 * A revoked entry keeps its tombstone — `revokedAt`, `revokedReason`, the
 * masked string, the release counters — and holds **no ciphertext and no
 * wrapped data key**. That is not tidiness: destroying the ciphertext is what
 * revocation *is*, and a document that kept it while flagging itself revoked
 * would leave the key one bug away from being usable again.
 *
 * "Revoked" and "never deposited" are different facts and both are
 * representable, because collapsing them would return the row to a first-run
 * state and tell somebody who deliberately revoked a key that nothing happened.
 *
 * ## Why the data key is per document
 *
 * A fleet could share one data key across its providers, and an earlier draft
 * did. Per document is better for one specific reason: revoking one provider
 * then has nothing to do with the others. With a shared key, destroying it
 * would strand the rest, and NOT destroying it would leave a revoked key's
 * ciphertext openable by a key still in the database.
 */
export type VaultDoc = {
  fleetId: string;
  provider: ProviderId;
  state: 'held' | 'revoked';
  /** Null on a revoked document. There is no state where a tombstone holds one. */
  sealed: VaultSealed | null;
  /** Null on a revoked document, for the same reason. */
  wrappedDek: string | null;
  kekId: string | null;
  /** `sk-••••••••••••••••3f9a`. A display string; never the key. */
  maskedKey: string;
  depositedAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
  /**
   * When a cloud run last read this key, and which one.
   *
   * The evidence half of the disclosure. "We can read this" is a claim the user
   * accepted; "a run read it at 14:02" is the thing that lets them check it.
   */
  lastReleasedAt: number | null;
  lastReleasedRunId: string | null;
  releaseCount: number;
};

export interface VaultStore {
  listByFleet(fleetId: string): Promise<VaultDoc[]>;
  find(fleetId: string, provider: ProviderId): Promise<VaultDoc | null>;
  /** Upsert on `{ fleetId, provider }`, the collection's unique index. */
  upsert(doc: VaultDoc): Promise<VaultDoc>;
  /** Forget the record entirely — the second delete, after a revoke. */
  remove(fleetId: string, provider: ProviderId): Promise<boolean>;
  /**
   * Stamp a release, atomically, returning the updated document.
   *
   * Atomic rather than read-modify-write because two cloud runs starting
   * together must not lose one of each other's counts — the same reasoning
   * `UsageStore.commit` applies to money, at much lower stakes.
   */
  recordRelease(input: {
    fleetId: string;
    provider: ProviderId;
    runId: string;
    at: number;
  }): Promise<VaultDoc | null>;
}
