import type { SyncDoc, SyncStore } from '../sync/ports';

/**
 * The fleet settings envelope, in memory.
 *
 * Held to the same contract as the Mongo store, including the deep copy on both
 * read and write. That is not defensiveness: without it a caller mutating the
 * envelope it was handed would silently rewrite stored state, and a merge test
 * would pass because both sides were the same object. The Mongo store returns
 * fresh documents, so an in-memory store that aliased would be a weaker stand-in
 * that agrees with production only by accident.
 *
 * Not a production path (BP §15).
 */
export class MemorySyncStore implements SyncStore {
  private readonly rows = new Map<string, SyncDoc>();

  findByFleet(fleetId: string): Promise<SyncDoc | null> {
    const row = this.rows.get(fleetId);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  upsert(doc: SyncDoc): Promise<SyncDoc> {
    const stored = structuredClone(doc);
    this.rows.set(doc.fleetId, stored);
    return Promise.resolve(structuredClone(stored));
  }

  remove(fleetId: string): Promise<boolean> {
    return Promise.resolve(this.rows.delete(fleetId));
  }
}
