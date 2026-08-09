import { createConnection, type Connection, type Model } from 'mongoose';
import type { QuestionDoc, RunDoc } from '../runs/ports';
import type { RunNoticeDoc } from './run.mongo.stores';
import type { FleetLinkDoc } from './billing.mongo.stores';
import { FLEET_LINK_MODEL, fleetLinkSchema } from './billing.schemas';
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
  /** Empty every collection. Cheaper than a fresh database per case. */
  clear: () => Promise<void>;
  close: () => Promise<void>;
};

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

  // Built explicitly rather than left to autoIndex's background pass: the
  // unique compound index is what makes a racing upsert resolve to one document
  // (CP §6.3), and a suite that ran before it existed would be asserting
  // against a collection with no such guarantee.
  await Promise.all([
    runs.createIndexes(),
    questions.createIndexes(),
    notices.createIndexes(),
    fleetLinks.createIndexes(),
  ]);

  return {
    connection,
    runs,
    questions,
    notices,
    fleetLinks,
    clear: async () => {
      await Promise.all([
        runs.deleteMany({}).exec(),
        questions.deleteMany({}).exec(),
        notices.deleteMany({}).exec(),
        fleetLinks.deleteMany({}).exec(),
      ]);
    },
    close: async () => {
      await connection.dropDatabase();
      await connection.close();
    },
  };
}
