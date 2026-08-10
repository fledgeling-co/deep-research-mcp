import { MemoryFleetTenancyStore } from './billing.memory.stores';
import { describeFleetTenancyStoreContract } from './fleet-tenancy.stores.contract';

/**
 * The memory leg of the tenancy contract. Hermetic, always runs (BP §15).
 *
 * It matters that this one always runs: the ordering property — newest ENDED
 * first, not newest begun — is the one a plausible adapter gets wrong, and it is
 * checkable without a database.
 */
describeFleetTenancyStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryFleetTenancyStore()),
});
