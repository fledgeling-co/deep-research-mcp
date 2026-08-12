
import { MemoryDeviceStore } from '../persistence/memory.stores';
import { MemoryBudgetStore, MemoryUsageStore } from '../persistence/budget.memory.stores';
import {
  MemoryQuestionStore,
  MemoryRunStore,
  RecordingActivityNotifier,
  RecordingRunNotifier,
} from '../persistence/run.memory.stores';
import { DevicesService } from '../devices/devices.service';
import { BudgetsService } from '../budgets/budgets.service';
import { RunsService } from './runs.service';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { LedgerService } from '../ledger/ledger.service';
import { CreditsService } from '../credits/credits.service';
import { MemoryCreditStore, UnconnectedCreditPayments } from '../persistence/credit.memory.stores';
import { VaultService } from '../vault/vault.service';
import { EnvVaultKeyring } from '../vault/vault.keyring';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';

const FLEET = 'fleet-1';
const NOW = 1_700_000_000_000;

class AlwaysEntitled {
  forFleet() {
    return Promise.resolve({ available: true, unavailableReason: null });
  }
}
class NeverEntitled {
  forFleet() {
    return Promise.resolve({
      available: false,
      unavailableReason: 'Cloud runs need a subscription. Your own Macs stay free.',
    });
  }
}
class FixedZone {
  forFleet() {
    return Promise.resolve('Pacific/Auckland');
  }
}
class SilentNotifier {
  notify() {
    return Promise.resolve();
  }
}

async function build(entitlements: unknown = new AlwaysEntitled()) {
  const devices = new MemoryDeviceStore();
  const runs = new MemoryRunStore();
  const questions = new MemoryQuestionStore();
  const notifier = new RecordingRunNotifier();
  const activity = new RecordingActivityNotifier();
  const budgetStore = new MemoryBudgetStore();

  // Constructed directly rather than through `@nestjs/testing`, matching
  // `budgets.service.spec.ts`: the DI container is not what these tests are
  // about, and the wiring is asserted by the app booting in the build gate.
  const fleet = new DevicesService(devices, entitlements as never);
  const ledgerService = new LedgerService(new MemoryLedgerStore(), new FixedZone() as never);
  const budgets = new BudgetsService(
    budgetStore,
    new MemoryUsageStore(),
    new SilentNotifier() as never,
    new FixedZone() as never,
    // BudgetsService took a LedgerService in DOS-ledger, so a commit writes its
    // labelled row in the same call that moves the money. This spec was written
    // on a sibling branch and only saw the new arity at the merge.
    ledgerService,
    // DOS-credits: the commit routes through CreditsService so an unkeyed
    // provider on an entitled account is paid from the balance. These tests are
    // about dispatch rather than about money, and every provider they use is
    // unkeyed, so the credit path must be present for them to run at all.
    new CreditsService(
      new MemoryCreditStore(),
      new UnconnectedCreditPayments(),
      entitlements as never,
      ledgerService,
    ),
    // An empty vault with no key-encryption key: nothing is held for cloud
    // execution, so no row derives `held-in-cloud`. These tests are about
    // dispatch, and the vault's own behaviour is `vault.service.spec.ts`.
    new VaultService(
      new MemoryVaultStore(),
      new EnvVaultKeyring(null),
      new MemoryVaultReleaseLogStore(),
    ),
  );
  const service = new RunsService(runs, questions, notifier, activity, devices, fleet, budgets);

  return { service, devices, notifier, activity, budgetStore, runs };
}

async function pairMac(devices: MemoryDeviceStore, id: string, name: string, lastSeenAt: number | null) {
  await devices.insert({
    id,
    fleetId: FLEET,
    kind: 'mac',
    name,
    lastSeenAt,
    pairedAt: NOW - 86_400_000,
    keyCount: 4,
    signedInRunners: 4,
    runningCount: 0,
    credentialHmac: `hmac-${id}`,
  });
}

async function pairPhone(devices: MemoryDeviceStore, id: string, name: string, lastSeenAt: number | null) {
  await devices.insert({
    id,
    fleetId: FLEET,
    kind: 'ios',
    name,
    lastSeenAt,
    pairedAt: NOW - 86_400_000,
    keyCount: 0,
    signedInRunners: 0,
    runningCount: 0,
    credentialHmac: `hmac-${id}`,
  });
}

describe('RunsService', () => {
  let harness: Awaited<ReturnType<typeof build>>;

  beforeEach(async () => {
    harness = await build();
    await pairMac(harness.devices, 'd1', 'Studio Mac', NOW - 3_000);
  });

  describe('starting', () => {
    it('starts a run on a reachable Mac', async () => {
      const result = await harness.service.start(
        FLEET,
        'd1',
        { question: 'What do vector DB vendors claim?', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.run.targetName).toBe('Studio Mac');
      expect(result.run.originDeviceId).toBe('d1');
      // A run carries a human label from the moment it exists, because the
      // ledger row is labelled with it.
      expect(result.run.title.length).toBeGreaterThan(0);
      // Cost is a band, both ends present.
      expect(result.run.estimate).toEqual({ lowUsd: 1, highUsd: 3 });
    });

    it('refuses a Mac that stopped answering, and offers the alternatives', async () => {
      // The dispatch guard, re-checked at process time. The fleet list the
      // client read said this machine was fine.
      await pairMac(harness.devices, 'd2', 'Loft MacBook Pro', NOW - 3_000);
      // Age the Mac out through the real heartbeat path — there is no generic
      // update, and reaching around the store would test a state the product
      // cannot actually reach.
      await harness.devices.heartbeat(FLEET, 'd1', {
        lastSeenAt: NOW - 600_000,
        keyCount: 4,
        signedInRunners: 4,
        runningCount: 0,
      });

      const result = await harness.service.start(
        FLEET,
        'd2',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.refusal.kind).toBe('dispatch');
      expect(result.refusal.charged).toBe(false);
      expect(result.refusal.message).toContain('nothing has been charged');
      // The alternatives are rows a person can act on, not a sentence telling
      // them to go and look.
      expect(result.refusal.detail).toContain('Loft MacBook Pro');
    });

    it('refuses when the budget has no room, before anything spends', async () => {
      await harness.budgetStore.upsert({
        fleetId: FLEET,
        provider: 'gemini',
        limitCents: 500,
        period: 'calendar-month',
        warnThreshold: 0.8,
        keyState: 'held-locally',
        maskedKey: 'sk-••••••••••••••••3f9a',
        updatedAt: NOW,
      });

      const result = await harness.service.start(
        FLEET,
        'd1',
        // max is ~$3–7; $7 does not fit in a $5 ceiling. The HIGH end is what is
        // argued against the remainder.
        { question: 'q', targetId: 'd1', tier: 'max', skipInterview: true },
        NOW,
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.refusal.kind).toBe('budget');
      expect(result.refusal.charged).toBe(false);
      expect(result.refusal.detail).toContain('Nothing has been charged');
    });

    it('refuses cloud without an entitlement, and says why', async () => {
      const withoutCloud = await build(new NeverEntitled());
      await pairMac(withoutCloud.devices, 'd1', 'Studio Mac', NOW - 3_000);

      const result = await withoutCloud.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'cloud', tier: 'fast', skipInterview: true },
        NOW,
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.refusal.kind).toBe('cloud-unavailable');
      expect(result.refusal.message).toContain('subscription');
      expect(result.refusal.charged).toBe(false);
    });

    it('opens the interview unless it was skipped', async () => {
      const interviewed = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: false },
        NOW,
      );
      expect(interviewed.ok && interviewed.run.state).toBe('awaitingAnswer');
    });
  });

  describe('state is re-derived on read, never trusted from storage', () => {
    it('reports a run whose executor stopped writing as stalled', async () => {
      // The defect this feature prevents, at the API surface: a stored `running`
      // would stay `running` for ever once the executor died.
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      expect(started.ok).toBe(true);
      if (!started.ok) return;

      const later = NOW + 16 * 60_000;
      const run = await harness.service.find(FLEET, started.run.id, later);
      expect(run?.state).toBe('stalled');
      expect(run?.reason).toContain('never reported');
    });

    it('does not re-label a settled run as stalled once it ages', async () => {
      // A finished run is history. Recomputing its state would eventually turn
      // every completed run into a stalled one.
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      if (!started.ok) return;
      await harness.service.cancel(FLEET, started.run.id, NOW + 1_000);

      const muchLater = NOW + 30 * 86_400_000;
      const run = await harness.service.find(FLEET, started.run.id, muchLater);
      expect(run?.state).toBe('cancelled');
    });
  });

  describe('clarifying questions', () => {
    // The one path that could take a settled run back to live. It mattered less
    // while a resurrected run died at the next restart; runs are durable now
    // (DOS-run-persistence), so a `cancelled` run flipped to `awaitingAnswer`
    // would stay flipped, and every client would render a live interview for a
    // run the user stopped.
    it('refuses to reopen a run that has already settled', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      if (!started.ok) throw new Error(`the run was refused: ${started.refusal.message}`);

      const stopped = await harness.service.cancel(FLEET, started.run.id, NOW + 1_000);
      expect(stopped?.state).toBe('cancelled');

      const late = await harness.service.askQuestion(
        FLEET,
        started.run.id,
        { questionId: 'q_late', prompt: 'Still there?', ordinal: 1, total: 1 },
        NOW + 2_000,
      );

      expect(late).toBeNull();
      // The run is untouched — not merely un-notified.
      const after = await harness.service.find(FLEET, started.run.id, NOW + 3_000);
      expect(after?.state).toBe('cancelled');
      // And no question was written, so nothing can surface an interview for it.
      await expect(harness.service.openQuestion(FLEET, started.run.id)).resolves.toBeNull();
      expect(harness.notifier.sent).toHaveLength(0);
    });

    it('routes the question to whoever started the run, and to the reachable phone', async () => {
      await pairPhone(harness.devices, 'p1', 'iPhone (Luke)', NOW - 2_000);
      await pairMac(harness.devices, 'd9', 'Mac mini (office)', NOW - 600_000);

      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: false },
        NOW,
      );
      if (!started.ok) return;

      const question = await harness.service.askQuestion(
        FLEET,
        started.run.id,
        {
          questionId: 'q1',
          prompt: 'What decision does this inform, and for whom?',
          ordinal: 2,
          total: 4,
          field: 'decisionContext',
        },
        NOW,
      );

      expect(question).not.toBeNull();
      if (question === null) return;
      // The origin leads.
      expect(question.deliveredTo[0]).toMatchObject({ deviceId: 'd1', isOrigin: true });
      // The reachable phone is also asked; the asleep Mac is not pushed to.
      expect(question.deliveredTo.map((d) => d.deviceId)).toEqual(['d1', 'p1']);
      expect(harness.service.alsoSentTo(question)).toBe(
        'Also sent to · iPhone (Luke) · answered there, it continues here',
      );

      // And the notice went out, with the mock's own copy.
      expect(harness.notifier.sent).toHaveLength(1);
      expect(harness.notifier.sent[0]?.title).toBe('One question before I spend');
      expect(harness.notifier.sent[0]?.deviceIds).toEqual(['d1', 'p1']);
    });

    it('lets the phone answer a question the Mac was asked, and the run continues', async () => {
      await pairPhone(harness.devices, 'p1', 'iPhone (Luke)', NOW - 2_000);
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: false },
        NOW,
      );
      if (!started.ok) return;

      await harness.service.askQuestion(
        FLEET,
        started.run.id,
        { questionId: 'q1', prompt: 'Which decision?', ordinal: 1, total: 4 },
        NOW,
      );

      const answered = await harness.service.answerQuestion(
        FLEET,
        'p1',
        { questionId: 'q1', answer: 'Choosing a vector store.' },
        NOW + 60_000,
      );

      expect(answered?.answeredByDeviceId).toBe('p1');
      const run = await harness.service.find(FLEET, started.run.id, NOW + 60_000);
      expect(run?.state).not.toBe('awaitingAnswer');
    });

    it('does not let a second reply overwrite the first', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: false },
        NOW,
      );
      if (!started.ok) return;
      await harness.service.askQuestion(
        FLEET,
        started.run.id,
        { questionId: 'q1', prompt: 'Which decision?', ordinal: 1, total: 4 },
        NOW,
      );

      await harness.service.answerQuestion(FLEET, 'd1', { questionId: 'q1', answer: 'first' }, NOW + 1);
      const second = await harness.service.answerQuestion(
        FLEET,
        'p1',
        { questionId: 'q1', answer: 'second' },
        NOW + 2,
      );
      expect(second?.answer).toBe('first');
      expect(second?.answeredByDeviceId).toBe('d1');
    });

    it('a failed notice never fails the question', async () => {
      // Losing a report because a push did not go out would invert what matters.
      const exploding = await build();
      await pairMac(exploding.devices, 'd1', 'Studio Mac', NOW - 3_000);
      // Replace the notifier with one that rejects.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (exploding.service as any).notifier = {
        notify: () => Promise.reject(new Error('push gateway down')),
      };

      const started = await exploding.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: false },
        NOW,
      );
      if (!started.ok) return;

      await expect(
        exploding.service.askQuestion(
          FLEET,
          started.run.id,
          { questionId: 'q1', prompt: 'Which decision?', ordinal: 1, total: 4 },
          NOW,
        ),
      ).resolves.not.toBeNull();
    });
  });

  describe('fleet scoping', () => {
    it('never returns another fleet’s run', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      if (!started.ok) return;

      expect(await harness.service.find('another-fleet', started.run.id, NOW)).toBeNull();
      expect((await harness.service.listFor('another-fleet', NOW)).runs).toEqual([]);
      expect(await harness.service.cancel('another-fleet', started.run.id, NOW)).toBeNull();
    });
  });

  describe('stopping', () => {
    it('settles a run cancelled even with a member still running', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      if (!started.ok) return;

      const stopped = await harness.service.cancel(FLEET, started.run.id, NOW + 1_000);
      expect(stopped?.state).toBe('cancelled');
      expect(stopped?.finishedAt).toBe(NOW + 1_000);
    });

    it('stopping a settled run is a no-op rather than a second settlement', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'fast', skipInterview: true },
        NOW,
      );
      if (!started.ok) return;
      const first = await harness.service.cancel(FLEET, started.run.id, NOW + 1_000);
      const second = await harness.service.cancel(FLEET, started.run.id, NOW + 9_000);
      expect(second?.finishedAt).toBe(first?.finishedAt);
    });
  });

  /**
   * The trigger a Live Activity needs (spec §6, acceptance A4 and A5).
   *
   * Everything here is asserted as an OUTCOME on the recorded push rather than
   * as a call shape: that a run still going produced an `update` claiming it is
   * live, and that a run which settled produced an `end` carrying a dismissal
   * and a terminal note. A mocked notifier would assert the call was made and
   * say nothing about whether the phone would render the right thing.
   */
  describe('progress', () => {
    async function startRun(tier: 'fast' | 'max' = 'max'): Promise<string> {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'What do vector DB vendors claim?', targetId: 'd1', tier, skipInterview: true },
        NOW,
      );
      if (!started.ok) throw new Error('the run was refused');
      return started.run.id;
    }

    it('is a 404-shaped null for a run that is not in the fleet', async () => {
      expect(
        await harness.service.progress(FLEET, 'run_nope', { members: [{ id: 'gemini', state: 'running' }] }, NOW),
      ).toBeNull();
    });

    it('patches the reported member and leaves the others alone', async () => {
      const runId = await startRun();
      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'running', detail: '18 findings · 14 domains' }] },
        NOW + 5_000,
      );

      expect(run?.members).toHaveLength(2);
      expect(run?.members.find((m) => m.id === 'gemini')?.detail).toBe('18 findings · 14 domains');
      // The member that was not reported keeps everything it had. An executor
      // reporting one member must not erase the other four.
      expect(run?.members.find((m) => m.id === 'perplexity')?.state).toBe('pending');
      expect(run?.members.find((m) => m.id === 'perplexity')?.detail).toBe('queued');
    });

    /**
     * `lastProgressAt` IS the stall watchdog. A route that recorded members and
     * forgot it would let a healthy run be declared stalled.
     */
    it('moves lastProgressAt, which is what stops a healthy run stalling', async () => {
      const runId = await startRun();
      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'running' }] },
        NOW + 60_000,
      );
      expect(run?.lastProgressAt).toBe(NOW + 60_000);
      expect(run?.state).toBe('running');
    });

    it('pushes a live Live Activity update while the run is going (A4)', async () => {
      const runId = await startRun();
      await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'running' }, { id: 'perplexity', state: 'done' }] },
        NOW + 5_000,
      );

      const pushed = harness.activity.last;
      expect(pushed.event).toBe('update');
      expect(pushed.runId).toBe(runId);
      expect(pushed.state.isLive).toBe(true);
      expect(pushed.state.running).toBe(1);
      expect(pushed.state.done).toBe(1);
      expect(pushed.state.terminalNote).toBeNull();
      // The phone's own watchdog rides on every update, so an Activity dims
      // rather than freezing if this server stops sending.
      expect(pushed.staleAtMillis).toBeGreaterThan(NOW + 5_000);
      // A dismissal on a live update would read as "remove this Activity".
      expect(pushed.dismissAtMillis).toBeNull();
    });

    /**
     * A5. The whole point of the feature: the Activity ends REMOTELY when the
     * run settles, because in the common case the phone is not the writer.
     */
    it('ends the Activity with a dismissal when every member settles (A5)', async () => {
      const runId = await startRun();
      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'done' }, { id: 'perplexity', state: 'done' }] },
        NOW + 90_000,
      );

      expect(run?.state).toBe('done');
      expect(run?.finishedAt).toBe(NOW + 90_000);

      const pushed = harness.activity.last;
      expect(pushed.event).toBe('end');
      expect(pushed.state.isLive).toBe(false);
      expect(pushed.state.terminalNote).toBe('Report ready');
      // Lingers rather than vanishing: the mock draws the ending as a card the
      // user reads afterwards.
      expect(pushed.dismissAtMillis).toBeGreaterThan(NOW + 90_000);
      // The clock stopped when the run did.
      expect(pushed.state.elapsed).toBe(90);
    });

    it('raises the landed banner once the run settles, to the whole fleet', async () => {
      const runId = await startRun();
      await pairPhone(harness.devices, 'd2', 'iPhone (Luke)', NOW - 1_000);
      await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'done' }, { id: 'perplexity', state: 'done' }] },
        NOW + 90_000,
      );

      const notice = harness.notifier.sent.find((sent) => sent.kind === 'landed');
      expect(notice).toBeDefined();
      expect(notice?.deviceIds.sort()).toEqual(['d1', 'd2']);
      expect(notice?.title).toContain('Report ready');
    });

    /**
     * A run whose every member failed is `failed`, not `done` — and the banner
     * says so. `decideRunState` owns that call; this route holds no opinion.
     */
    it('settles a wholly failed run as failed and says so', async () => {
      const runId = await startRun();
      const run = await harness.service.progress(
        FLEET,
        runId,
        {
          members: [
            { id: 'gemini', state: 'failed', failure: 'permanent' },
            { id: 'perplexity', state: 'failed', failure: 'permanent' },
          ],
        },
        NOW + 20_000,
      );

      expect(run?.state).toBe('failed');
      expect(run?.reason).toContain('Every member failed');
      expect(harness.activity.last.state.terminalNote).toBe('Run failed');
      expect(harness.notifier.sent.some((sent) => sent.kind === 'failed')).toBe(true);
    });

    /**
     * The invariant `decideRunState` exists to hold, reached through this route:
     * a run must never be reported done while a member is unaccounted for.
     */
    it('never settles a run while a member is still unaccounted for', async () => {
      const runId = await startRun();
      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'done' }] },
        NOW + 20_000,
      );
      expect(run?.state).not.toBe('done');
      expect(run?.finishedAt).toBeNull();
      expect(harness.activity.last.event).toBe('update');
    });

    it('a late report cannot resurrect a run the user stopped', async () => {
      const runId = await startRun();
      await harness.service.cancel(FLEET, runId, NOW + 1_000);
      const pushesAfterCancel = harness.activity.updates.length;

      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'running' }] },
        NOW + 30_000,
      );

      expect(run?.state).toBe('cancelled');
      expect(run?.finishedAt).toBe(NOW + 1_000);
      // And nothing was pushed for it: an Activity that came back to life after
      // the user stopped the run is the failure this whole path guards.
      expect(harness.activity.updates).toHaveLength(pushesAfterCancel);
    });

    it('a stop ends the Activity immediately and raises no banner', async () => {
      const runId = await startRun();
      const before = harness.notifier.sent.length;
      await harness.service.cancel(FLEET, runId, NOW + 1_000);

      const pushed = harness.activity.last;
      expect(pushed.event).toBe('end');
      expect(pushed.state.terminalNote).toBe('Stopped');
      // The user pressed stop; they do not need to be told what they just did.
      expect(pushed.dismissAtMillis).toBe(NOW + 1_000);
      expect(harness.notifier.sent).toHaveLength(before);
    });

    /**
     * `awaitingAnswer` is deliberately not live: the run will not progress until
     * a person answers, and an Activity still spinning for a run that is waiting
     * on you is the opposite of the prompt.
     */
    it('stops claiming the run is live once it is blocked on a person', async () => {
      const started = await harness.service.start(
        FLEET,
        'd1',
        { question: 'q', targetId: 'd1', tier: 'max', skipInterview: false },
        NOW,
      );
      if (!started.ok) return;

      await harness.service.askQuestion(
        FLEET,
        started.run.id,
        { questionId: 'q1', prompt: 'Which vendors?', ordinal: 1, total: 2 },
        NOW + 1_000,
      );

      const pushed = harness.activity.last;
      expect(pushed.event).toBe('update');
      expect(pushed.state.isLive).toBe(false);
      expect(pushed.state.terminalNote).toBeNull();
    });

    /**
     * A8: nothing on this path can fail a run. A notifier that throws must not
     * turn a recorded progress report into a 500.
     */
    it('survives a transport that throws', async () => {
      const runId = await startRun();
      harness.activity.update = () => Promise.reject(new Error('APNs is down'));

      const run = await harness.service.progress(
        FLEET,
        runId,
        { members: [{ id: 'gemini', state: 'running' }] },
        NOW + 5_000,
      );
      expect(run?.state).toBe('running');
    });
  });
});
