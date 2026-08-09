import type { CreditDoc } from '../credits/ports';
import { MongoCreditStore } from './credit.mongo.store';
import { CREDIT_MODEL, creditSchema } from './credit.schemas';
import { describeCreditStoreContract } from './credit.store.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/** The Mongo leg — against a real `mongod`, for the first time. */
let harness: ModelHarness | null = null;

describeMongo('credit store', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_credit_contract', [
      { name: CREDIT_MODEL, schema: creditSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeCreditStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoCreditStore(modelOf<CreditDoc>(harness, CREDIT_MODEL));
    },
  });
});
