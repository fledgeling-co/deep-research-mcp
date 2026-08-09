import { MemoryQuestionStore, MemoryRunStore } from './run.memory.stores';
import { describeRunStoreContract } from './run.stores.contract';

/**
 * The memory leg of the shared store contract.
 *
 * Hermetic — no database, no Docker, no clock (BP §15). It always runs, which
 * is what gives the contract teeth on a machine with no `mongod`: the Mongo leg
 * may skip, but the cases themselves are never unexercised, so a change that
 * broke the contract could not reach a merge looking green.
 */
describeRunStoreContract('memory', {
  fresh: () =>
    Promise.resolve({
      runs: new MemoryRunStore(),
      questions: new MemoryQuestionStore(),
    }),
});
