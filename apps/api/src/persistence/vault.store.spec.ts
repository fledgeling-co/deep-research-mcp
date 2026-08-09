import { MemoryVaultStore } from './vault.memory.store';
import { describeVaultStoreContract } from './vault.store.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeVaultStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryVaultStore()),
});
