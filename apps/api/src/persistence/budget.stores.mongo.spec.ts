import type { BudgetDoc, UsageDoc } from '../budgets/ports';
import { MongoBudgetStore, MongoUsageStore } from './budget.mongo.stores';
import { BUDGET_MODEL, USAGE_MODEL, budgetSchema, usageSchema } from './budget.schemas';
import { describeBudgetStoreContract } from './budget.stores.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/**
 * The Mongo leg — against a real `mongod`, for the first time.
 *
 * This is the suite the whole `commit` design exists for. The fits-check lives
 * inside an update filter precisely so that concurrency is resolved by the
 * database, and until now nothing had ever asked the database to resolve it.
 */
let harness: ModelHarness | null = null;

describeMongo('budget stores', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_budget_contract', [
      { name: BUDGET_MODEL, schema: budgetSchema },
      { name: USAGE_MODEL, schema: usageSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeBudgetStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return {
        budgets: new MongoBudgetStore(modelOf<BudgetDoc>(harness, BUDGET_MODEL)),
        usage: new MongoUsageStore(modelOf<UsageDoc>(harness, USAGE_MODEL)),
      };
    },
  });
});
