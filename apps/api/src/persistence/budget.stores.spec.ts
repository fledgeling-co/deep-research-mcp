import { MemoryBudgetStore, MemoryUsageStore } from './budget.memory.stores';
import { describeBudgetStoreContract } from './budget.stores.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeBudgetStoreContract('memory', {
  fresh: () =>
    Promise.resolve({
      budgets: new MemoryBudgetStore(),
      usage: new MemoryUsageStore(),
    }),
});
