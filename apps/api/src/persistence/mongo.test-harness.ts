import { createConnection, type Connection, type Model, type Schema } from 'mongoose';
import type { QuestionDoc, RunDoc } from '../runs/ports';
import type { RunNoticeDoc } from './run.mongo.stores';
import type { FleetTenancy } from '@dossier/contract';
import type { FleetLinkDoc } from './billing.mongo.stores';
import type { EntitlementDoc } from '../billing/ports';
import {
  ENTITLEMENT_MODEL,
  FLEET_LINK_MODEL,
  FLEET_TENANCY_MODEL,
  entitlementSchema,
  fleetLinkSchema,
  fleetTenancySchema,
} from './billing.schemas';
import {
  QUESTION_MODEL,
  RUN_MODEL,
  RUN_NOTICE_MODEL,
  questionSchema,
  runNoticeSchema,
  runSchema,
} from './run.schemas';

/**
 * A real MongoDB, or an honest skip.
 *
 * `test/mongo-available.setup.js` probes once in Jest's `globalSetup`, before
 * any worker forks, and publishes the answer here. This module reads it
 * synchronously so `describeMongo` can be `describe` or `describe.skip` at
 * collection time — which is the only point at which that decision can still be
 * made.
 *
 * The important half is what happens when the flag says *available*:
 * `openMongoHarness` connects for real and **throws** if it cannot. A flag that
 * was true and a connection that fails is a broken environment, and it fails
 * the run rather than skipping quietly. The two failure modes this repo has
 * already recorded — a cached `pnpm gate` reporting 16/16 and `swift test`
 * printing a green `0 tests` — are both a suite that reported success without
 * executing, and this is the same shape.
 */

export const MONGO_TEST_URI = process.env.DOSSIER_MONGO_TEST_URI ?? '';
export const mongoIsAvailable = MONGO_TEST_URI.length > 0;

/** `describe` when a server answered the probe, `describe.skip` when none did. */
export const describeMongo: jest.Describe = mongoIsAvailable ? describe : describe.skip;

export type MongoHarness = {
  connection: Connection;
  runs: Model<RunDoc>;
  questions: Model<QuestionDoc>;
  notices: Model<RunNoticeDoc>;
  /**
   * The account ↔ fleet link.
   *
   * Here rather than in a harness of its own because its `{fleetId}` unique
   * index is the thing that decides who owns a fleet under a race, and the
   * index-building step below is what makes that decision real in a test.
   */
  fleetLinks: Model<FleetLinkDoc>;
  tenancies: Model<FleetTenancy>;
  entitlements: Model<EntitlementDoc>;
  /** Empty every collection. Cheaper than a fresh database per case. */
  clear: () => Promise<void>;
  close: () => Promise<void>;
};

/** One collection a suite wants: the model name and the schema that defines it. */
export type ModelSpec = { name: string; schema: Schema };

export type ModelHarness = {
  connection: Connection;
  /**
   * The models, by the name they were registered under — the same `*_MODEL`
   * constant `persistence.module.ts` passes to `MongooseModule.forFeature`, so
   * a suite and the container are naming one thing.
   */
  models: Record<string, Model<unknown>>;
  clear: () => Promise<void>;
  close: () => Promise<void>;
};

/**
 * The general form of `openMongoHarness`, for the twelve adapters
 * `DOS-e2e-hardening` brings under a contract.
 *
 * Added beside the original rather than replacing it: `run.stores.mongo.spec.ts`
 * is a green suite against a real server, and rewriting its harness to prove a
 * point about other suites would put the one adapter this repo trusts back on
 * the table. Both functions share the connection semantics that matter — a
 * database per suite, indexes built before the first case, and `dropDatabase`
 * on teardown.
 */
export async function openModelHarness(
  dbName: string,
  specs: readonly ModelSpec[],
): Promise<ModelHarness> {
  const connection = await createConnection(MONGO_TEST_URI, {
    dbName,
    serverSelectionTimeoutMS: 2000,
  }).asPromise();

  const models: Record<string, Model<unknown>> = {};
  for (const spec of specs) {
    // `as unknown as` rather than a direct cast: mongoose's inferred model type
    // carries the schema's own index signatures, which do not overlap with the
    // erased `Model<unknown>` this registry holds. The erasure is deliberate —
    // the registry is keyed by name and re-typed at the call site by `modelOf`,
    // where the caller knows which document it asked for.
    models[spec.name] = connection.model(spec.name, spec.schema) as unknown as Model<unknown>;
  }

  // Explicitly, not via autoIndex's background pass. Several of these contracts
  // assert that a repeated upsert resolves to ONE row, and that guarantee is
  // carried by a unique index — a suite that ran before the index existed would
  // be asserting against a collection with no such property and would pass for
  // the wrong reason.
  await Promise.all(Object.values(models).map((model) => model.createIndexes()));

  return {
    connection,
    models,
    clear: async () => {
      await Promise.all(Object.values(models).map((model) => model.deleteMany({}).exec()));
    },
    close: async () => {
      await connection.dropDatabase();
      await connection.close();
    },
  };
}

/**
 * A model from a harness, typed.
 *
 * The cast is contained here rather than repeated at every call site. It is
 * sound by construction: the name indexes the same registry the schema was
 * registered into, and an absent name throws rather than handing back an
 * `undefined` that would surface later as a confusing null from a store.
 */
export function modelOf<T>(harness: ModelHarness, name: string): Model<T> {
  const model = harness.models[name];
  if (model === undefined) throw new Error(`the harness has no model named ${name}`);
  return model as unknown as Model<T>;
}

/**
 * Opens a connection on a database of its own, named after the suite.
 *
 * A per-suite database rather than a shared one so two suites running in
 * parallel workers cannot see each other's rows, and so the teardown can drop
 * the whole thing rather than trying to remember what it wrote.
 */
export async function openMongoHarness(dbName: string): Promise<MongoHarness> {
  const connection = await createConnection(MONGO_TEST_URI, {
    dbName,
    serverSelectionTimeoutMS: 2000,
  }).asPromise();

  const runs = connection.model<RunDoc>(RUN_MODEL, runSchema);
  const questions = connection.model<QuestionDoc>(QUESTION_MODEL, questionSchema);
  const notices = connection.model<RunNoticeDoc>(RUN_NOTICE_MODEL, runNoticeSchema);
  const fleetLinks = connection.model<FleetLinkDoc>(FLEET_LINK_MODEL, fleetLinkSchema);
  const tenancies = connection.model<FleetTenancy>(FLEET_TENANCY_MODEL, fleetTenancySchema);
  const entitlements = connection.model<EntitlementDoc>(ENTITLEMENT_MODEL, entitlementSchema);

  // Built explicitly rather than left to autoIndex's background pass: the
  // unique compound index is what makes a racing upsert resolve to one document
  // (CP §6.3), and a suite that ran before it existed would be asserting
  // against a collection with no such guarantee.
  await Promise.all([
    runs.createIndexes(),
    questions.createIndexes(),
    notices.createIndexes(),
    fleetLinks.createIndexes(),
    tenancies.createIndexes(),
    entitlements.createIndexes(),
  ]);

  return {
    connection,
    runs,
    questions,
    notices,
    fleetLinks,
    tenancies,
    entitlements,
    clear: async () => {
      await Promise.all([
        runs.deleteMany({}).exec(),
        questions.deleteMany({}).exec(),
        notices.deleteMany({}).exec(),
        fleetLinks.deleteMany({}).exec(),
        tenancies.deleteMany({}).exec(),
        entitlements.deleteMany({}).exec(),
      ]);
    },
    close: async () => {
      await connection.dropDatabase();
      await connection.close();
    },
  };
}
