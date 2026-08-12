import type { ProviderId, VaultReleaseOutcome } from '@dossier/contract';

export const VAULT_RELEASE_LOG = Symbol('VaultReleaseLogStore');

/**
 * One attempt to read a held provider key.
 *
 * ## What this holds that the wire row does not
 *
 * `fleetId` and `runId`. They are the evidence — a release nobody can attribute
 * to a tenant and a run is not evidence — and neither reaches the admin
 * console, which names the key in its *request* and gets back rows that
 * identify nobody (`spec-DOS-vault-history` D5).
 *
 * ## What it holds that `VaultDoc` cannot
 *
 * `VaultDoc.lastReleasedAt`, `lastReleasedRunId` and `releaseCount` are
 * last-write-wins: the second release overwrites the first, so that record is
 * one row deep for ever. It answers *was this key used, and when*. It cannot
 * answer *what read it, when did it start, and is it still happening*, which
 * are the only three questions a compromise raises.
 */
export type VaultReleaseRecord = {
  /** The log's own id. Identifies nothing outside the log. */
  id: string;
  at: number;
  fleetId: string;
  provider: ProviderId;
  runId: string;
  /** The identity that asked for the key. */
  executor: string;
  outcome: VaultReleaseOutcome;
};

/**
 * The append-only release log.
 *
 * **There is no `update`, no `remove`, no `upsert` and no `clear` — here, in
 * either adapter, or in the schema.** That absence is the feature. A
 * compromised API process holds one of these, and there is no method on it that
 * erases the record of what it did, so *"a history a compromised path can edit
 * is not evidence"* is a property of the type rather than a promise in a
 * comment.
 *
 * It is the same move `AdminProviderRow` makes for key material — the row has
 * no field a key could occupy — and the one `SuspensionStore.reinstate` makes
 * by deleting a row rather than setting a flag.
 *
 * The collection carries **no TTL index** for the same reason: a TTL index is a
 * delete path this port deliberately lacks, installed in the database where no
 * test would see it. Retention is stated in
 * `docs/decisions/DR-0004-vault-release-log-retention.md`, and the stated
 * answer is that nothing deletes a row.
 */
export interface VaultReleaseLogStore {
  append(record: VaultReleaseRecord): Promise<void>;

  /**
   * One key's rows, newest first, bounded.
   *
   * Keyed on `{ fleetId, provider }` because that is what a key *is* here —
   * the same composite `VaultDoc` is unique on. There is deliberately no
   * cross-tenant read: a deployment-wide feed is a different surface with a
   * different redaction argument, and it is filed rather than built.
   */
  forKey(input: { fleetId: string; provider: ProviderId; limit: number }): Promise<
    VaultReleaseRecord[]
  >;
}
