import { MemoryVaultReleaseLogStore } from './vault-release-log.memory.store';
import { describeVaultReleaseLogContract } from './vault-release-log.store.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeVaultReleaseLogContract('memory', {
  fresh: () => Promise.resolve(new MemoryVaultReleaseLogStore()),
});
