import { MemoryEntitlementStore, MemoryFleetLinkStore } from './billing.memory.stores';
import { describeBillingStoreContract } from './billing.stores.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeBillingStoreContract('memory', {
  fresh: () =>
    Promise.resolve({
      entitlements: new MemoryEntitlementStore(),
      links: new MemoryFleetLinkStore(),
    }),
});
