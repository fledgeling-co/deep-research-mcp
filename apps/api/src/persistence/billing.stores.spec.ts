import type { EntitlementDoc } from '../billing/ports';
import { MemoryEntitlementStore, MemoryFleetLinkStore } from './billing.memory.stores';
import { describeBillingStoreContract } from './billing.stores.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeBillingStoreContract('memory', {
  fresh: () => {
    const entitlements = new MemoryEntitlementStore();
    return Promise.resolve({
      entitlements,
      links: new MemoryFleetLinkStore(),
      // `upsert` spreads the object it is handed, so an object with no
      // `adoptedAt` key produces a row with no `adoptedAt` key — which is what
      // a pre-`DOS-fleet-unlink` row actually looks like in this store. The
      // cast is the plant: no production caller can build this shape.
      plantUnstamped: async (doc: Omit<EntitlementDoc, 'adoptedAt'>) => {
        await entitlements.upsert(doc as EntitlementDoc);
      },
    });
  },
});
