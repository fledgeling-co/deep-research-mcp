import type { AdminAuditEntry, SuspensionRecord } from '@dossier/contract';
import { MongoAuditLogStore, MongoSuspensionStore } from './admin.mongo.stores';
import {
  ADMIN_AUDIT_MODEL,
  SUSPENSION_MODEL,
  adminAuditSchema,
  suspensionSchema,
} from './admin.schemas';
import { describeAdminStoreContract } from './admin.stores.contract';
import { describeMongo, modelOf, openModelHarness, type ModelHarness } from './mongo.test-harness';

/**
 * The Mongo leg — against a real `mongod`, for the first time.
 *
 * The suspension collection's unique index is what makes `suspend` idempotent
 * rather than usually idempotent, so the harness builds indexes before the
 * first case; without that the idempotence assertion would pass for the wrong
 * reason.
 */
let harness: ModelHarness | null = null;

describeMongo('admin stores', () => {
  beforeAll(async () => {
    harness = await openModelHarness('dossier_admin_contract', [
      { name: SUSPENSION_MODEL, schema: suspensionSchema },
      { name: ADMIN_AUDIT_MODEL, schema: adminAuditSchema },
    ]);
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  describeAdminStoreContract('mongo', {
    fresh: async () => {
      if (harness === null) throw new Error('the Mongo harness did not open');
      await harness.clear();
      return {
        suspensions: new MongoSuspensionStore(
          modelOf<SuspensionRecord>(harness, SUSPENSION_MODEL),
        ),
        audit: new MongoAuditLogStore(modelOf<AdminAuditEntry>(harness, ADMIN_AUDIT_MODEL)),
      };
    },
  });
});
