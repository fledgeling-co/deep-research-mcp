import { MemoryDeviceStore, MemoryPairingCodeStore } from './memory.stores';
import { describePairingStoreContract } from './pairing.stores.contract';

/** The memory leg. Hermetic, always runs (BP §15). */
describePairingStoreContract('memory', {
  fresh: () =>
    Promise.resolve({
      codes: new MemoryPairingCodeStore(),
      devices: new MemoryDeviceStore(),
    }),
});
