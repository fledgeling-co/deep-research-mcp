import { MongoFleetLinkStore } from './billing.mongo.stores';
import { describeMongo, openMongoHarness, type MongoHarness } from './mongo.test-harness';
import { describeFleetLinkStoreContract } from './fleet-link.stores.contract';

/**
 * The Mongo leg of the fleet-link store contract — against a real `mongod`.
 *
 * This one has to run against a real server to be worth anything. The claim
 * rests on `$setOnInsert` with `returnDocument: 'before'` and on the `{fleetId}`
 * unique index resolving a genuine tie; neither is a property an in-memory Map
 * can stand in for, and neither is visible to a typechecker. `DOS-e2e-hardening`
 * exists because every Mongo adapter here was typechecked and never executed,
 * and this adapter decides who owns a subscription.
 *
 * Constructed with `new` rather than through `@nestjs/testing`, matching
 * `run.stores.mongo.spec.ts`: `@InjectModel` is metadata, so a directly-supplied
 * model is the model the container would hand over.
 */
let harness: MongoHarness | null = null;

describeMongo('the fleet link store, on mongo', () => {
  beforeAll(async () => {
    harness = await openMongoHarness('dossier_fleet_link_contract');
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeFleetLinkStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoFleetLinkStore(harness.fleetLinks);
    },
  });

  /**
   * `linkedAt` records when the fleet was FIRST attached.
   *
   * `$set` would rewrite it on every press, which reads as a fleet that was
   * attached moments ago however long it has actually been there — and it is the
   * field a support engineer would use to answer "who had this first".
   */
  it('never moves linkedAt on a repeat press', async () => {
    if (harness === null) throw new Error('the Mongo harness did not open');
    await harness.clear();
    const links = new MongoFleetLinkStore(harness.fleetLinks);

    await links.link('flt_loft', 'acct_alice');
    const first = await harness.fleetLinks.findOne({ fleetId: 'flt_loft' }).lean().exec();

    await new Promise((resolve) => setTimeout(resolve, 5));
    await links.link('flt_loft', 'acct_alice');
    await links.link('flt_loft', 'acct_bob');

    const after = await harness.fleetLinks.findOne({ fleetId: 'flt_loft' }).lean().exec();
    expect(after?.linkedAt).toBe(first?.linkedAt);
    expect(after?.accountId).toBe('acct_alice');
  });

  /** One fleet, one row — the unique index, exercised rather than declared. */
  it('keeps exactly one row per fleet under a contested claim', async () => {
    if (harness === null) throw new Error('the Mongo harness did not open');
    await harness.clear();
    const links = new MongoFleetLinkStore(harness.fleetLinks);

    await Promise.all(
      Array.from({ length: 8 }, (_, index) => links.link('flt_contested', `acct_${index}`)),
    );

    expect(await harness.fleetLinks.countDocuments({ fleetId: 'flt_contested' })).toBe(1);
  });
});
