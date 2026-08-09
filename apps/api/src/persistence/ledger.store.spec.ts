import { MemoryLedgerStore } from './ledger.memory.store';
import { describeLedgerStoreContract } from './ledger.store.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describeLedgerStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryLedgerStore()),
});
