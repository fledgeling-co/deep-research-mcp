import { MemorySyncStore } from './sync.memory.store';
import { describeSyncStoreContract } from './sync.store.contract';

/**
 * The memory leg. Hermetic — no database, no Docker (BP §15) — so the contract
 * still has teeth on a machine with no `mongod`: the Mongo leg may skip, but
 * these cases never go unexercised.
 */
describeSyncStoreContract('memory', {
  fresh: () => Promise.resolve(new MemorySyncStore()),
});
