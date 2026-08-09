import type { DeviceDoc } from '../pairing/ports';
import { MongoDeviceStore, MongoPairingCodeStore } from './mongo.stores';
import { describePairingStoreContract } from './pairing.stores.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';
import { DEVICE_MODEL, PAIRING_CODE_MODEL, deviceSchema, pairingCodeSchema } from './schemas';

/**
 * The Mongo leg — against a real `mongod`, for the first time.
 *
 * `RedisRedeemAttemptStore` is not here, for the reason given in
 * `billing.stores.mongo.spec.ts`: it is a Redis adapter, and a shared contract
 * against a `Set` would assert that two different backends agree about a TTL.
 */
let harness: ModelHarness | null = null;

describeMongo('pairing stores', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_pairing_contract', [
      { name: PAIRING_CODE_MODEL, schema: pairingCodeSchema },
      { name: DEVICE_MODEL, schema: deviceSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describePairingStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return {
        codes: new MongoPairingCodeStore(modelOf(harness, PAIRING_CODE_MODEL) as never),
        devices: new MongoDeviceStore(modelOf<DeviceDoc>(harness, DEVICE_MODEL)),
      };
    },
  });
});
