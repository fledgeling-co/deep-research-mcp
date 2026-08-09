import { MemoryCreditStore } from './credit.memory.stores';
import { describeCreditStoreContract } from './credit.store.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeCreditStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryCreditStore()),
});
