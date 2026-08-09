import type { SyncDoc } from '../sync/ports';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';
import { MongoSyncStore } from './sync.mongo.store';
import { SYNC_MODEL, syncSchema } from './sync.schemas';
import { describeSyncStoreContract } from './sync.store.contract';

/**
 * The Mongo leg — against a real `mongod`.
 *
 * The first statement this adapter has ever executed. It failed the contract on
 * arrival, exactly as the brief predicted; see the spec's §2 for the
 * measurement that preceded the fix.
 */
let harness: ModelHarness | null = null;

describeMongo('sync store', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_sync_contract', [
      { name: SYNC_MODEL, schema: syncSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeSyncStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoSyncStore(modelOf<SyncDoc>(harness, SYNC_MODEL));
    },
  });
});
