import type { FleetTenancy } from '@dossier/contract';
import { MongoFleetTenancyStore } from './billing.mongo.stores';
import { FLEET_TENANCY_MODEL, fleetTenancySchema } from './billing.schemas';
import { describeFleetTenancyStoreContract } from './fleet-tenancy.stores.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/**
 * The Mongo leg of the tenancy contract — against a real `mongod`.
 *
 * Worth running against a server rather than only a Map for two reasons the
 * memory twin cannot stand in for: the sort is served by a compound index that
 * either exists or does not, and `create` on a collection with no unique key is
 * what makes a repeated tenancy two rows. `DOS-e2e-hardening` exists because
 * every Mongo adapter here was typechecked and never executed.
 */
let harness: ModelHarness | null = null;

describeMongo('the fleet tenancy history, on mongo', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_fleet_tenancy_contract', [
      { name: FLEET_TENANCY_MODEL, schema: fleetTenancySchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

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
