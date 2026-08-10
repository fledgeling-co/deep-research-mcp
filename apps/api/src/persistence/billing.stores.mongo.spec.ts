import type { FleetTenancy } from '@dossier/contract';
import type { EntitlementDoc } from '../billing/ports';
import {
  MongoEntitlementStore,
  MongoFleetLinkStore,
  MongoFleetTenancyStore,
} from './billing.mongo.stores';
import {
  ENTITLEMENT_MODEL,
  FLEET_LINK_MODEL,
  FLEET_TENANCY_MODEL,
  entitlementSchema,
  fleetLinkSchema,
  fleetTenancySchema,
} from './billing.schemas';
import { describeBillingStoreContract } from './billing.stores.contract';
import { describeFleetTenancyStoreContract } from './fleet-tenancy.stores.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/**
 * The Mongo leg — against a real `mongod`, for the first time.
 *
 * `RedisWebhookEventLog` is deliberately not here: it is a Redis adapter whose
 * memory twin is a `Set`, so a shared contract would be asserting that two
 * different backends agree about a TTL. Recorded in the spec as covered by its
 * own unit tests rather than by this suite.
 */
let harness: ModelHarness | null = null;

describeMongo('billing stores', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_billing_contract', [
      { name: ENTITLEMENT_MODEL, schema: entitlementSchema },
      { name: FLEET_LINK_MODEL, schema: fleetLinkSchema },
      // The tenancy history rides on THIS harness rather than opening a
      // twelfth database of its own. Each Mongo suite creates a database and
      // drops it in `afterAll`, and those drops are slow enough to show in the
      // server's own log — back-to-back gate runs already time out the 5,000 ms
      // `beforeAll` hook about one run in three. A collection that belongs to
      // billing anyway is not worth another one.
      { name: FLEET_TENANCY_MODEL, schema: fleetTenancySchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeBillingStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      const open = harness;
      await open.clear();
      return {
        entitlements: new MongoEntitlementStore(modelOf<EntitlementDoc>(open, ENTITLEMENT_MODEL)),
        links: new MongoFleetLinkStore(
          modelOf<{ fleetId: string; accountId: string; linkedAt: number }>(
            open,
            FLEET_LINK_MODEL,
          ),
        ),
        // Through the DRIVER, not through Mongoose. `setDefaultsOnInsert` would
        // apply the schema's `adoptedAt: null` on any modelled write and turn
        // the legacy row into a modern one, which is precisely the distinction
        // the cases using this exist to test.
        plantUnstamped: async (doc: Omit<EntitlementDoc, 'adoptedAt'>) => {
          await modelOf<EntitlementDoc>(open, ENTITLEMENT_MODEL).collection.insertOne({
            ...doc,
          });
        },
      };
    },
  });

  /**
   * The tenancy history, on the same connection.
   *
   * `harness.clear()` empties every registered model, which is what a fresh
   * store means here — and these cases plant their own rows, so sharing a
   * database with the entitlement contract costs them nothing.
   */
  describeFleetTenancyStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return new MongoFleetTenancyStore(modelOf<FleetTenancy>(harness, FLEET_TENANCY_MODEL));
    },
  });

  /**
   * The schema refuses a tenancy with no end.
   *
   * `FleetTenancy` makes `releasedAt` non-nullable in the contract, and this is
   * the same rule at the storage layer — the property the whole history rests on
   * is that no row here can be read as who holds a fleet now, and a required
   * field is what makes that true of the collection rather than only of the
   * type.
   */
  it('refuses to store a tenancy that has not ended', async () => {
    if (harness === null) throw new Error('the Mongo harness did not open');
    await harness.clear();
    const model = modelOf<FleetTenancy>(harness, FLEET_TENANCY_MODEL);

    await expect(
      model.create({
        fleetId: 'flt_loft',
        accountId: 'acct_alice',
        linkedAt: 1,
        endedBy: 'holder',
        actor: null,
      } as unknown as FleetTenancy),
    ).rejects.toThrow();
  });
});
