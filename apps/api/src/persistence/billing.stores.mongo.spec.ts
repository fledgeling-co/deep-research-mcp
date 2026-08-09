import type { EntitlementDoc } from '../billing/ports';
import { MongoEntitlementStore, MongoFleetLinkStore } from './billing.mongo.stores';
import {
  ENTITLEMENT_MODEL,
  FLEET_LINK_MODEL,
  entitlementSchema,
  fleetLinkSchema,
} from './billing.schemas';
import { describeBillingStoreContract } from './billing.stores.contract';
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
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeBillingStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return {
        entitlements: new MongoEntitlementStore(
          modelOf<EntitlementDoc>(harness, ENTITLEMENT_MODEL),
        ),
        links: new MongoFleetLinkStore(
          modelOf<{ fleetId: string; accountId: string; linkedAt: number }>(
            harness,
            FLEET_LINK_MODEL,
          ),
        ),
      };
    },
  });
});
