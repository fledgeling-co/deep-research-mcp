import { MongoQuestionStore, MongoRunNoticeStore, MongoRunStore } from './run.mongo.stores';
import { describeMongo, openMongoHarness, type MongoHarness } from './mongo.test-harness';
import { describeRunStoreContract } from './run.stores.contract';
import { describeRunNoticeStoreContract } from './run-notice.store.contract';

/**
 * The Mongo leg of the shared store contract — against a real `mongod`.
 *
 * The brief's own words: *"run against a real MongoDB rather than typechecked
 * only"*. `DOS-e2e-hardening` exists because every Mongo adapter in this repo
 * was typechecked and never executed; this is the one that had to stop being
 * that, because the run row is the join key for three durable money
 * collections.
 *
 * Constructed with `new` rather than through `@nestjs/testing`, matching
 * `budgets.service.spec.ts` and `runs.service.spec.ts`: the DI container is not
 * what these cases are about, and the wiring is asserted by the app booting in
 * `run.restart.spec.ts` and in the build gate. `@InjectModel` is metadata, so a
 * directly-supplied model is the same model the container would hand over.
 */
let harness: MongoHarness | null = null;

describeMongo('mongo stores', () => {
  beforeAll(async () => {
    // Throws if the probe said available and the server is not. A broken
    // environment fails the run; it does not quietly become a skip.
    harness = await openMongoHarness('dossier_run_store_contract');
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeRunStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return {
        runs: new MongoRunStore(harness.runs),
        questions: new MongoQuestionStore(harness.questions),
      };
    },
  });

  /**
   * The Mongo leg of the outbox contract.
   *
   * It replaces three cases that drove `MongoRunNotifier` directly. That class
   * is gone — `DOS-notice-durability` composes recording and sending into one
   * `RUN_NOTIFIER`, and a second `RunNotifier` implementation is the defect that
   * feature exists to remove, asleep. What those cases asserted (a notice is
   * appended unsent, two notices on one run stay two rows, a fleet read sees one
   * fleet) is asserted here against both adapters rather than only this one.
   */
  describeRunNoticeStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoRunNoticeStore(harness.notices);
    },
  });
});
