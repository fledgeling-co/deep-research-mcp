import { MongoQuestionStore, MongoRunNotifier, MongoRunStore } from './run.mongo.stores';
import { describeMongo, openMongoHarness, type MongoHarness } from './mongo.test-harness';
import { describeRunStoreContract } from './run.stores.contract';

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

  describe('the notice outbox', () => {
    beforeEach(async () => {
      await harness?.clear();
    });

    /**
     * The half of the brief's open question that the memory notifier answers
     * badly: a notice is an event, and a restart currently loses one that was
     * owed. Recorded unsent, because there is no transport
     * (`DOS-push-transport`) and inventing delivery semantics here would hand it
     * a contract it then has to break.
     */
    it('appends a notice unsent, carrying the port\'s own device list', async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      const notifier = new MongoRunNotifier(harness.notices);

      await notifier.notify({
        fleetId: 'fleet-a',
        deviceIds: ['device-mac-1', 'device-iphone-1'],
        title: 'A question about your research',
        body: 'Should self-hosted deployments be in scope?',
        runId: 'run_1',
        kind: 'question',
      });

      const rows = await harness.notices.find({ fleetId: 'fleet-a' }, { _id: 0 }).lean().exec();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        runId: 'run_1',
        kind: 'question',
        deviceIds: ['device-mac-1', 'device-iphone-1'],
        sentAt: null,
      });
    });

    // Two questions on one run are two notices. The port carries no notice id
    // and dedupe is not one of its guarantees — a store that collapsed them
    // would silently drop the second interview prompt.
    it('records one row per notice rather than collapsing a run to one', async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      const notifier = new MongoRunNotifier(harness.notices);
      const notice = {
        fleetId: 'fleet-a',
        deviceIds: ['device-mac-1'],
        title: 'A question about your research',
        body: 'first',
        runId: 'run_1',
        kind: 'question',
      };

      await notifier.notify(notice);
      await notifier.notify({ ...notice, body: 'second' });

      await expect(harness.notices.countDocuments({ runId: 'run_1' }).exec()).resolves.toBe(2);
    });

    it('scopes a drain by fleet', async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      const notifier = new MongoRunNotifier(harness.notices);

      await notifier.notify({
        fleetId: 'fleet-a',
        deviceIds: [],
        title: 't',
        body: 'b',
        runId: 'run_1',
        kind: 'done',
      });
      await notifier.notify({
        fleetId: 'fleet-b',
        deviceIds: [],
        title: 't',
        body: 'b',
        runId: 'run_1',
        kind: 'done',
      });

      await expect(
        harness.notices.countDocuments({ fleetId: 'fleet-a', sentAt: null }).exec(),
      ).resolves.toBe(1);
    });
  });
});
