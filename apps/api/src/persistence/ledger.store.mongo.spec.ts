import type { LedgerDoc } from '../ledger/ports';
import { MongoLedgerStore } from './ledger.mongo.store';
import { LEDGER_MODEL, ledgerSchema } from './ledger.schemas';
import { describeLedgerStoreContract } from './ledger.store.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/**
 * The Mongo leg — against a real `mongod`, for the first time.
 *
 * Two of this adapter's rules exist only in Mongo query syntax and could not be
 * checked any other way: the `$cond` aggregation pipeline that protects a
 * cancelled row's summary, and the `$or` keyset that stands in for the tuple
 * comparison Mongo does not have.
 */
let harness: ModelHarness | null = null;

describeMongo('ledger store', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_ledger_contract', [
      { name: LEDGER_MODEL, schema: ledgerSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeLedgerStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoLedgerStore(modelOf<LedgerDoc>(harness, LEDGER_MODEL));
    },
  });
});
