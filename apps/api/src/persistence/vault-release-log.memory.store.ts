import type { ProviderId } from '@dossier/contract';
import type { VaultReleaseLogStore, VaultReleaseRecord } from '../vault/vault-release-log.ports';

/**
 * The release log, in memory.
 *
 * Deep-copies on read and write, matching `MemoryVaultStore` and for the same
 * reason: a caller mutating the row it was handed would otherwise silently
 * rewrite stored state, and a test would pass because both sides were one
 * object. Here that aliasing would be worse than elsewhere — it is precisely
 * the "a compromised path edits the history" failure the port's shape exists to
 * make impossible, reintroduced by the stand-in.
 *
 * Append-only, like the interface: there is no method here that removes a row,
 * and `rows` is private so nothing outside can reach the array either.
 *
 * Not a production path (BP §15). A release log in memory forgets every row on
 * restart, and production already fails at boot without `MONGODB_URI`.
 */
export class MemoryVaultReleaseLogStore implements VaultReleaseLogStore {
  private readonly rows: VaultReleaseRecord[] = [];

  append(record: VaultReleaseRecord): Promise<void> {
    this.rows.push(structuredClone(record));
    return Promise.resolve();
  }

  forKey(input: {
    fleetId: string;
    provider: ProviderId;
    limit: number;
  }): Promise<VaultReleaseRecord[]> {
    const rows = this.rows
      .filter((row) => row.fleetId === input.fleetId && row.provider === input.provider)
      // Newest first, with the id as the tie-break so two rows written in the
      // same millisecond order deterministically rather than by insertion —
      // Mongo sorts on the indexed fields alone and would not agree otherwise.
      .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))
      .slice(0, Math.max(0, input.limit))
      .map((row) => structuredClone(row));
    return Promise.resolve(rows);
  }
}
