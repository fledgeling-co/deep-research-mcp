import { MemoryFleetLinkStore } from './billing.memory.stores';
import { describeFleetLinkStoreContract } from './fleet-link.stores.contract';

/**
 * The memory leg of the fleet-link store contract.
 *
 * Hermetic — no database, no Docker, no clock (BP §15). It always runs, which is
 * what gives the contract teeth on a machine with no `mongod`: the Mongo leg may
 * skip, but the cases themselves are never unexercised, so a regression to the
 * take-anybody's-fleet behaviour could not reach a merge looking green.
 */
describeFleetLinkStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryFleetLinkStore()),
});
