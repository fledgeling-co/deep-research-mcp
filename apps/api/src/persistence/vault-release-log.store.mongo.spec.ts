import type { VaultReleaseRecord } from '../vault/vault-release-log.ports';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';
import { MongoVaultReleaseLogStore } from './vault-release-log.mongo.store';
import { VAULT_RELEASE_LOG_MODEL, vaultReleaseLogSchema } from './vault-release-log.schemas';
import { describeVaultReleaseLogContract } from './vault-release-log.store.contract';

/** The Mongo leg — the adapter production uses, against a real `mongod`. */
let harness: ModelHarness | null = null;

describeMongo('vault release log store', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_vault_release_log_contract', [
      { name: VAULT_RELEASE_LOG_MODEL, schema: vaultReleaseLogSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeVaultReleaseLogContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoVaultReleaseLogStore(
        modelOf<VaultReleaseRecord>(harness, VAULT_RELEASE_LOG_MODEL),
      );
    },
  });
});
