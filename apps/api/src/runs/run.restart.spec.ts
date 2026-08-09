import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createConnection } from 'mongoose';
import { describeMongo, MONGO_TEST_URI } from '../persistence/mongo.test-harness';
import { DEVICE_STORE, type DeviceStore } from '../pairing/ports';
import { RUN_STORE, type RunStore } from './ports';
import { BudgetsService } from '../budgets/budgets.service';
import { RunsService } from './runs.service';

/**
 * The brief's first acceptance criterion, executed rather than argued:
 * *"a run in flight survives an API restart and resumes rather than
 * vanishing."*
 *
 * A real `AppModule` on a real MongoDB, a run started through the wired
 * `RunsService`, the whole application closed, and a **second** application
 * booted on the same database. Not a second read from the same container — that
 * would prove nothing about durability, which is exactly the mistake an
 * in-memory store lets a test make.
 *
 * ## What "resumes" means here, and why there is no recovery pass
 *
 * `apps/api` does not execute runs; the Mac does, and cloud execution is out of
 * scope (`spec-DOS-run-lifecycle` §7). So resuming is not a sweep this feature
 * runs at boot — a sweep would be a second opinion about run state, and
 * `decideRunState` is deliberately the only one. It is that
 * `RunsService.withCurrentState` re-derives state from `lastProgressAt` against
 * the READ-time clock, so a restarted API tells the truth about what it finds:
 *
 * - live and progressing inside the stall window → still live;
 * - live and silent past it → `stalled`, with its reason, which is what the
 *   macOS mock draws (`no forward progress for 15m — marked stalled`);
 * - settled → exactly as it settled, because a terminal state is history.
 *
 * All three are asserted below. None of them is a vanish, and the third is the
 * one worth having: it is the difference between "the row survived" and "the
 * row survived and still tells the truth".
 */

const FLEET = 'fleet-restart';
const DEVICE = 'device-mac-restart';
const STALL_WINDOW_MS = 15 * 60 * 1000;

describeMongo('an API restart', () => {
  const dbName = `dossier_restart_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let uri: string;
  let previousMongoUri: string | undefined;

  beforeAll(() => {
    previousMongoUri = process.env.MONGODB_URI;
    uri = `${MONGO_TEST_URI.replace(/\/+$/, '')}/${dbName}`;
    // Read by `PersistenceModule.forRoot()`, which is evaluated when
    // `app.module` is first imported — hence the dynamic import in `boot`.
    process.env.MONGODB_URI = uri;
  });

  afterAll(async () => {
    const connection = await createConnection(MONGO_TEST_URI, { dbName }).asPromise();
    await connection.dropDatabase();
    await connection.close();
    if (previousMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = previousMongoUri;
  });

  /**
   * A real application, not a `TestingModule`.
   *
   * `NestFactory.create` is what `main.ts` calls, so this boots the container
   * the deployment boots — and it needs no new dependency, which matters
   * because `@nestjs/testing` would mean a lockfile change on a branch whose
   * whole point is that it touches almost nothing shared.
   *
   * The import is dynamic because `PersistenceModule.forRoot()` reads
   * `MONGODB_URI` when `app.module` is first evaluated, and a static import
   * would be hoisted above the `beforeAll` that sets it.
   */
  async function boot(): Promise<INestApplication> {
    const { AppModule } = (await import('../app.module')) as { AppModule: unknown };
    const app = await NestFactory.create(AppModule as never, { logger: false });
    app.enableShutdownHooks();
    await app.init();
    return app;
  }

  it('keeps an in-flight run, its members and its open question across a restart', async () => {
    const first = await boot();

    // A reachable, keyed Mac — `decideDispatch` re-checks the target at process
    // time rather than trusting the fleet list the client read.
    const devices = first.get<DeviceStore>(DEVICE_STORE);
    const now = Date.now();
    await devices.insert({
      id: DEVICE,
      fleetId: FLEET,
      kind: 'mac',
      name: 'Studio Mac',
      credentialHmac: `hmac-${DEVICE}`,
      pairedAt: now,
      lastSeenAt: now,
      keyCount: 2,
      signedInRunners: 1,
      runningCount: 0,
    });

    // Key-funded rather than credit-funded, so the run under test turns on the
    // budget rules alone and not on an entitlement this feature does not own.
    const budgets = first.get(BudgetsService);
    await budgets.setKey(FLEET, 'gemini', { keyState: 'held-locally', maskedKey: '••••1234' });
    await budgets.setBudget(FLEET, 'gemini', {
      limitCents: 50_00,
      period: 'calendar-month',
      warnThreshold: 0.8,
    });

    const runs = first.get(RunsService);
    const started = await runs.start(
      FLEET,
      DEVICE,
      { question: 'Which vector databases claim 10M vectors in memory?', targetId: DEVICE, tier: 'fast', skipInterview: false },
      now,
    );
    // Stated rather than swallowed: a refusal here would otherwise surface as a
    // confusing null two lines later.
    if (!started.ok) throw new Error(`the run was refused: ${started.refusal.message}`);
    const runId = started.run.id;

    await runs.askQuestion(
      FLEET,
      runId,
      { questionId: 'q_restart_1', prompt: 'Self-hosted deployments in scope?', ordinal: 1, total: 3 },
      now,
    );

    // A second run, already silent for longer than the stall window, planted
    // through the store so the restart has something to be honest about.
    const store = first.get<RunStore>(RUN_STORE);
    const stale = await store.find(FLEET, runId);
    if (stale === null) throw new Error('the run was not stored');
    await store.upsert({
      ...stale,
      id: 'run_gone_quiet',
      state: 'running',
      lastProgressAt: now - STALL_WINDOW_MS - 60_000,
      startedAt: now - STALL_WINDOW_MS - 120_000,
    });
    // And a third that settled before the restart. A terminal state is history
    // and must not be recomputed, or every finished run would eventually be
    // relabelled stalled once its last progress aged out.
    //
    // Its `startedAt` is deliberately distinct from the one above: ordering
    // under a tie is not something `RunStore` specifies, and a fixture that
    // depended on how each adapter happens to break one would be asserting an
    // accident.
    await store.upsert({
      ...stale,
      id: 'run_settled',
      state: 'done',
      finishedAt: now - STALL_WINDOW_MS,
      lastProgressAt: now - STALL_WINDOW_MS - 180_000,
      startedAt: now - STALL_WINDOW_MS - 240_000,
      reportSlug: 'vector-db-memory-claims',
    });

    // The restart.
    await first.close();

    // Read straight out of MongoDB, with no Nest container in the way. Without
    // this the test would pass if `RUN_STORE` were still bound to memory and
    // something else happened to keep the row alive — it asserts WHERE the run
    // is, not only that it is somewhere.
    const direct = await createConnection(MONGO_TEST_URI, { dbName }).asPromise();
    try {
      const raw = await direct.collection('runs').findOne({ fleetId: FLEET, id: runId });
      expect(raw).not.toBeNull();
      expect(raw?.state).toBe('awaitingAnswer');
      const rawQuestion = await direct
        .collection('run_questions')
        .findOne({ fleetId: FLEET, id: 'q_restart_1' });
      expect(rawQuestion?.answeredAt).toBeNull();
    } finally {
      await direct.close();
    }

    const second = await boot();

    try {
      const revived = second.get(RunsService);
      const after = now + 1_000;

      const found = await revived.find(FLEET, runId, after);
      expect(found).not.toBeNull();
      expect(found?.id).toBe(runId);
      expect(found?.question).toBe('Which vector databases claim 10M vectors in memory?');
      expect(found?.targetName).toBe('Studio Mac');
      expect(found?.originDeviceId).toBe(DEVICE);
      // A band, still (DESIGN.md §7).
      expect(found?.estimate).toEqual({ lowUsd: 1, highUsd: 3 });
      expect(found?.members.map((m) => m.label)).toEqual(['gemini']);
      // Live: it was `awaitingAnswer` when the process died and the interview
      // is still open, which spends nothing and is not a vanish.
      expect(found?.state).toBe('awaitingAnswer');

      // The interview survived with it — a question is not derivable from run
      // state, so losing it would strand the run waiting for an answer to
      // something nobody can see.
      const open = await revived.openQuestion(FLEET, runId);
      expect(open?.id).toBe('q_restart_1');
      expect(open?.prompt).toBe('Self-hosted deployments in scope?');
      expect(open?.deliveredTo.map((d) => d.deviceId)).toContain(DEVICE);

      // Honest about what it found, rather than reporting a state it is no
      // longer in.
      const quiet = await revived.find(FLEET, 'run_gone_quiet', after);
      expect(quiet?.state).toBe('stalled');
      expect(quiet?.reason).not.toBeNull();

      const settled = await revived.find(FLEET, 'run_settled', after);
      expect(settled?.state).toBe('done');
      expect(settled?.reportSlug).toBe('vector-db-memory-claims');

      // And the fleet list still holds all three, newest first.
      const listed = await revived.listFor(FLEET, after);
      expect(listed.runs.map((r) => r.id)).toEqual([runId, 'run_gone_quiet', 'run_settled']);
    } finally {
      await second.close();
    }
  }, 60_000);

  /**
   * The money half, and the reason this item was the one that loses money.
   *
   * `POST /v1/runs` mints the id; `POST /v1/budgets/commit` reserves against it
   * on the usage row, in the ledger and — for an unkeyed provider — on the
   * credit balance, all three durably. While the run itself was in memory, a
   * restart in between left those reservations keyed to a run that existed
   * nowhere: `settle` finds no open commitment, logs, and releases nothing.
   *
   * So the assertion is not "the reservation survived" — it always did. It is
   * that after a restart the run it points at is still there to be settled.
   */
  it('leaves a committed reservation pointing at a run that still exists', async () => {
    const first = await boot();
    const now = Date.now();

    const budgets = first.get(BudgetsService);
    await budgets.setKey(FLEET, 'gemini', { keyState: 'held-locally', maskedKey: '••••1234' });
    await budgets.setBudget(FLEET, 'gemini', {
      limitCents: 50_00,
      period: 'calendar-month',
      warnThreshold: 0.8,
    });

    const store = first.get<RunStore>(RUN_STORE);
    await store.upsert({
      fleetId: FLEET,
      id: 'run_committed',
      title: 'Committed run',
      summary: null,
      question: 'q',
      state: 'running',
      tier: 'fast',
      targetId: DEVICE,
      targetName: 'Studio Mac',
      originDeviceId: DEVICE,
      startedAt: now,
      finishedAt: null,
      lastProgressAt: now,
      members: [
        {
          id: 'gemini',
          label: 'gemini',
          state: 'running',
          failure: null,
          attempt: 0,
          resumeAt: null,
          detail: 'queued',
        },
      ],
      estimate: { lowUsd: 1, highUsd: 3 },
      reason: null,
      reportSlug: null,
    });

    // The order the brief names: committed BEFORE the dispatch it authorises,
    // so a crash over-counts rather than under-counts. `apps/api` never commits
    // inside `start` — it refuses before spend with `charged: false` and the
    // executor calls this endpoint itself — so the commit is made here the way
    // the executor makes it.
    const decision = await budgets.commit(
      FLEET,
      {
        estimate: { lowUsd: 1, highUsd: 3 },
        requested: ['gemini'],
        execution: 'local',
        runId: 'run_committed',
        label: { title: 'Committed run', summary: 'A run that had money reserved against it.' },
        engine: { kind: 'provider', provider: 'gemini', tier: 'fast' },
        panel: null,
      },
      now,
    );
    if (!decision.ok) throw new Error(`the commit was refused: ${decision.message}`);

    await first.close();
    const second = await boot();

    try {
      const revived = second.get(RunsService);
      const found = await revived.find(FLEET, 'run_committed', now + 1_000);
      // Before this feature this was null, and the reservation below could
      // never be released by anything.
      expect(found).not.toBeNull();

      const revivedBudgets = second.get(BudgetsService);
      const before = await revivedBudgets.rowsFor(FLEET, now + 1_000);
      expect(before.rows.find((r) => r.provider === 'gemini')?.committedCents).toBe(300);

      // The run still exists, so settling it releases what was reserved.
      await revivedBudgets.settle(
        FLEET,
        { runId: 'run_committed', actuals: [{ provider: 'gemini', cents: 210 }] },
        now + 2_000,
      );
      const after = await revivedBudgets.rowsFor(FLEET, now + 2_000);
      const row = after.rows.find((r) => r.provider === 'gemini');
      expect(row?.committedCents).toBe(0);
      expect(row?.settledCents).toBe(210);
    } finally {
      await second.close();
    }
  }, 60_000);
});
