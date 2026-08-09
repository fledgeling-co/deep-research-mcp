/**
 * Is there a real MongoDB to test against?
 *
 * Jest's `globalSetup` runs once in the main process before any worker forks,
 * so the answer written to `process.env` here is inherited by every test file.
 * The Mongo suites read it synchronously at module scope and either register
 * their cases or `describe.skip` them — which is the only way to make the
 * decision before Jest has collected the suite.
 *
 * The reason this is a probe and not a hard requirement is BP §15: a default
 * `test` must never accidentally require Docker. The reason it PRINTS is this
 * repo's own history — `pnpm gate` reporting 16/16 over a fully cached run, and
 * `swift test` printing a green `0 tests` beside the real counts. A suite that
 * skipped silently would be the third of those. When it skips it says, in
 * words, that the durable adapter was not exercised.
 *
 * Plain `.js` on purpose: a `.ts` config or setup drags `ts-node` back into a
 * workspace whose every transform is already `@swc/jest` (BP §15).
 */
const DEFAULT_URI = 'mongodb://127.0.0.1:27017';

module.exports = async () => {
  // Imported dynamically rather than with `require`, which the workspace lint
  // forbids even in a `.js` file — and an async globalSetup can simply await it.
  const mongoose = await import('mongoose');
  const uri = process.env.MONGODB_TEST_URI || DEFAULT_URI;
  let connection;
  try {
    connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 2000 }).asPromise();
    await connection.close();
    process.env.DOSSIER_MONGO_TEST_URI = uri;
    console.log(`\n[mongo] reachable at ${uri} — the Mongo store and restart suites will run.`);
  } catch (error) {
    if (connection !== undefined) await connection.close().catch(() => undefined);
    process.env.DOSSIER_MONGO_TEST_URI = '';
    console.log(
      `\n[mongo] NOT reachable at ${uri} (${error.message}).\n` +
        '[mongo] SKIPPING the Mongo run-store and restart suites — the durable adapter was NOT\n' +
        '[mongo] exercised by this run. Start one with `docker compose -f docker-compose.dev.yml up -d mongo`,\n' +
        '[mongo] or point MONGODB_TEST_URI at an existing server.',
    );
  }
};
