import type { SyncEnvelope } from '@dossier/contract';
import type { SyncDoc, SyncStore } from '../sync/ports';

/**
 * One suite, two adapters — the settings envelope.
 *
 * `MongoSyncStore` is the adapter whose divergence justified this whole item.
 * Measured before a line of it was written: `upsert` returned
 * `["_id","fleetId","envelope","updatedAt"]` where `MemorySyncStore` returned
 * `["fleetId","envelope","updatedAt"]`. Two stores that disagree about the
 * shape of what they hand back are not interchangeable, and every service test
 * in this app runs against the one that behaves.
 *
 * The cases are the port's own stated guarantees. Each exists because a
 * plausible adapter gets it wrong, which is the bar `run.stores.contract.ts`
 * set and the reason its adapter is the only one in this repo that was correct
 * on arrival.
 */

export type SyncHarness = { fresh: () => Promise<SyncStore> };

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';

/**
 * A sealed envelope. `keys` holds ciphertext boxes, never a plaintext — there
 * is no field on this type a secret could occupy, which is `SyncStore`'s A7.
 */
export function makeEnvelope(overrides: Partial<SyncEnvelope> = {}): SyncEnvelope {
  return {
    version: 3,
    updatedAt: 1_700_000_000_000,
    deviceId: 'device-mac-1',
    budgets: { monthlyUsd: 40, perRunUsd: 7 },
    keys: {},
    ...overrides,
  } as SyncEnvelope;
}

export function makeSyncDoc(overrides: Partial<SyncDoc> = {}): SyncDoc {
  return {
    fleetId: FLEET,
    envelope: makeEnvelope(),
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

export function describeSyncStoreContract(label: string, harness: SyncHarness): void {
  describe(`SyncStore contract — ${label}`, () => {
    let store: SyncStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    it('returns null for a fleet that has never synced', async () => {
      expect(await store.findByFleet(FLEET)).toBeNull();
    });

    it('round-trips an envelope', async () => {
      await store.upsert(makeSyncDoc());
      const found = await store.findByFleet(FLEET);
      expect(found?.fleetId).toBe(FLEET);
      expect(found?.updatedAt).toBe(1_700_000_000_000);
      expect(found?.envelope).toEqual(makeEnvelope());
    });

    /**
     * The measured divergence, as a standing assertion.
     *
     * `.lean()` returns `_id` unless it is projected out. `RunsService` maps
     * through a `toRun` before anything reaches a client, but the sync envelope
     * is handed to the merge in `@dossier/contract`, and a store that returns an
     * extra field is not the same store as the one the merge was written
     * against.
     */
    it('returns the document and nothing of the database it came from', async () => {
      await store.upsert(makeSyncDoc());
      const found = await store.findByFleet(FLEET);
      expect(Object.keys(found ?? {}).sort()).toEqual(['envelope', 'fleetId', 'updatedAt']);
    });

    it('returns the same shape from upsert as from a read', async () => {
      const written = await store.upsert(makeSyncDoc());
      const read = await store.findByFleet(FLEET);
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    /**
     * One envelope per fleet. A second `upsert` replaces; it does not accumulate
     * a second row that a later read picks between arbitrarily.
     */
    it('is idempotent on the fleet', async () => {
      await store.upsert(makeSyncDoc());
      await store.upsert(makeSyncDoc({ updatedAt: 1_700_000_009_999 }));
      const found = await store.findByFleet(FLEET);
      expect(found?.updatedAt).toBe(1_700_000_009_999);
    });

    it('keeps one fleet out of another fleet’s envelope', async () => {
      await store.upsert(makeSyncDoc());
      expect(await store.findByFleet(OTHER_FLEET)).toBeNull();
    });

    /**
     * Mongoose casts a `$set` update **in place**. A store that hands `$set` the
     * caller's own object leaves the caller holding a document whose `envelope`
     * is a Mongoose subdocument — which then fails `structuredClone`, fails a
     * deep equal, and serialises differently. `run.mongo.stores.ts` clones first
     * and says why; the siblings were written from a description of it.
     */
    it('does not mutate the caller’s document', async () => {
      const doc = makeSyncDoc();
      const before = structuredClone(doc);
      await store.upsert(doc);
      expect(doc).toEqual(before);
    });

    it('does not hand back a live reference into its own storage', async () => {
      const written = await store.upsert(makeSyncDoc());
      written.updatedAt = 1;
      expect((await store.findByFleet(FLEET))?.updatedAt).toBe(1_700_000_000_000);
    });

    it('removes an envelope, and reports whether there was one', async () => {
      await store.upsert(makeSyncDoc());
      expect(await store.remove(FLEET)).toBe(true);
      expect(await store.findByFleet(FLEET)).toBeNull();
      expect(await store.remove(FLEET)).toBe(false);
    });
  });
}
