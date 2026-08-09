import { MemoryAuditLogStore, MemorySuspensionStore } from './admin.memory.stores';
import { describeAdminStoreContract } from './admin.stores.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeAdminStoreContract('memory', {
  fresh: () =>
    Promise.resolve({
      suspensions: new MemorySuspensionStore(),
      audit: new MemoryAuditLogStore(),
    }),
});
