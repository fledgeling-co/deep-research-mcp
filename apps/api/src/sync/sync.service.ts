import { Inject, Injectable } from '@nestjs/common';
import { emptyEnvelope, mergeSyncState, type SyncEnvelope } from '@dossier/contract';
import { SYNC_STORE, type SyncStore } from './ports';

/**
 * The fleet's settings envelope: read it, merge a device's write into it, or
 * forget it.
 *
 * The service holds no merge rule of its own. `mergeSyncState` comes from
 * `@dossier/contract` and is the same function the Mac runs through the Swift
 * mirror, which is what makes acceptance A4 — "two Macs converge on one value
 * with a stated rule" — true rather than approximately true. A server that
 * merged differently from its clients would have three answers, not one.
 */
@Injectable()
export class SyncService {
  constructor(@Inject(SYNC_STORE) private readonly store: SyncStore) {}

  async read(fleetId: string): Promise<SyncEnvelope> {
    const doc = await this.store.findByFleet(fleetId);
    // An empty envelope rather than a 404: "you have never synced" and "your
    // envelope is empty" are the same state to every client, and a 404 here
    // would make the first write a special case on four surfaces.
    return doc?.envelope ?? emptyEnvelope();
  }

  /**
   * Merge an incoming envelope into the stored one and return the result.
   *
   * **Merge, never replace.** A client that has been offline holds a stale
   * envelope; a replacing write would erase every field it never knew about —
   * which, for a fleet where one Mac is asleep, means the sleeping Mac's next
   * write silently reverts the other's settings. `mergeSyncState` is per-field
   * precisely so that cannot happen.
   *
   * The stored envelope is the left operand, but the function is commutative,
   * so the order is documentation rather than semantics.
   */
  async write(fleetId: string, incoming: SyncEnvelope, now: number): Promise<SyncEnvelope> {
    const existing = await this.store.findByFleet(fleetId);
    const merged = mergeSyncState(existing?.envelope ?? emptyEnvelope(), incoming);
    const saved = await this.store.upsert({ fleetId, envelope: merged, updatedAt: now });
    return saved.envelope;
  }

  /**
   * Delete the fleet's envelope.
   *
   * The mock's turn-off sheet offers two outcomes and this is the second:
   * "stop and remove from my account". Turning sync off without this leaves
   * what was already uploaded in place, which the sheet says plainly — an
   * ambiguous "off" is worse than either behaviour.
   */
  async forget(fleetId: string): Promise<boolean> {
    return this.store.remove(fleetId);
  }
}
