import type { VaultDoc } from '../vault/ports';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';
import { MongoVaultStore } from './vault.mongo.store';
import { VAULT_MODEL, vaultSchema } from './vault.schemas';
import { describeVaultStoreContract } from './vault.store.contract';

/** The Mongo leg — against a real `mongod`, for the first time. */
let harness: ModelHarness | null = null;

describeMongo('vault store', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_vault_contract', [
      { name: VAULT_MODEL, schema: vaultSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeVaultStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoVaultStore(modelOf<VaultDoc>(harness, VAULT_MODEL));
    },
  });
});
