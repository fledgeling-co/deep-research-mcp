import type { CommitWithRunRequest, MemberState, ProviderId, RunState } from '@dossier/contract';
import { labelFromQuestion } from '@dossier/contract';
import { BudgetsService } from '../budgets/budgets.service';
import type { AccountZonePort } from '../budgets/ports';
import { CreditsService } from '../credits/credits.service';
import type { CloudEntitlement, Entitlements } from '../pairing/ports';
import { LedgerService } from '../ledger/ledger.service';
import { MemoryAuditLogStore } from '../persistence/admin.memory.stores';
import {
  MemoryBudgetStore,
  MemoryUsageStore,
  RecordingBudgetNotifier,
} from '../persistence/budget.memory.stores';
import { MemoryCreditStore, UnconnectedCreditPayments } from '../persistence/credit.memory.stores';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { MemoryRunStore } from '../persistence/run.memory.stores';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';
import type { RunDoc } from '../runs/ports';
import { UNSTORED_REVISION } from '../runs/ports';
import { EnvVaultKeyring } from '../vault/vault.keyring';
import { VaultService } from '../vault/vault.service';
import { ReconciliationService } from './reconciliation.service';

/**
 * The acceptance criteria from `docs/specs/spec-DOS-stranded-reservations.md` §7,
 * driven through the real stores rather than through mocks.
 *
 * Two things make that choice load-bearing rather than stylistic. The
 * idempotence claim — **running the sweep twice must not credit twice** — is a
 * property of the stores' conditional updates, and a mock that returns whatever
 * it was told to return cannot exhibit it. And the money is put in place by
 * `BudgetsService.commit`, the same call production reserves through, so the
 * reservation and its ledger row are produced the way production produces them
 * instead of being seeded into the shape the sweep hopes to find.
 */

const ZONE = 'Pacific/Auckland';
const FLEET = 'fleet-1';
const OTHER_FLEET = 'fleet-2';
/** 15 August 2026 — the "now" every sweep runs at. */
const NOW = Date.UTC(2026, 7, 15, 3, 0, 0);
/** The cutoff an operator would supply: the day durable run storage landed. */
const CUTOFF = Date.UTC(2026, 7, 10, 0, 0, 0);
/** Comfortably before the cutoff — the pre-persistence past. */
const LONG_AGO = Date.UTC(2026, 7, 1, 0, 0, 0);

class FixedZone implements AccountZonePort {
  forFleet(): Promise<string> {
    return Promise.resolve(ZONE);
  }
}

class FixedEntitlements implements Entitlements {
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve({ available: true, unavailableReason: null });
  }
}

function harness() {
  const runs = new MemoryRunStore();
  const usage = new MemoryUsageStore();
  const creditStore = new MemoryCreditStore();
  const entries = new MemoryLedgerStore();
  const audit = new MemoryAuditLogStore();

  const ledger = new LedgerService(entries, new FixedZone());
  const credits = new CreditsService(
    creditStore,
    new UnconnectedCreditPayments(),
    new FixedEntitlements(),
    ledger,
  );
  const budgets = new BudgetsService(
    new MemoryBudgetStore(),
    usage,
    new RecordingBudgetNotifier(),
    new FixedZone(),
    ledger,
    credits,
    new VaultService(new MemoryVaultStore(), new EnvVaultKeyring(null), new MemoryVaultReleaseLogStore()),
  );
  const reconciliation = new ReconciliationService(runs, usage, creditStore, audit, ledger);

  return { runs, usage, creditStore, entries, audit, ledger, credits, budgets, reconciliation };
}

function commitBody(
  over: Partial<CommitWithRunRequest> & { runId: string },
): CommitWithRunRequest {
  const requested: ProviderId[] = over.requested ?? ['gemini'];
  return {
    estimate: { lowUsd: 1, highUsd: 3 },
    requested,
    execution: 'local' as const,
    label: labelFromQuestion('What do vector database vendors claim about memory at 10M vectors?'),
    engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
    panel: { kind: 'providers', count: 5 },
    ...over,
  };
}

/** A run record, as `RunsService.start` durably stores one. */
function runDoc(over: { id: string; state: RunState; fleetId?: string }): RunDoc {
  return {
    fleetId: over.fleetId ?? FLEET,
    id: over.id,
    title: 'Vector DB memory claims',
    summary: null,
    question: 'What do vendors claim about memory at 10M vectors?',
    state: over.state,
    tier: 'max',
    targetId: 'cloud',
    targetName: 'Cloud',
    originDeviceId: 'device-1',
    startedAt: NOW - 60_000,
    finishedAt: null,
    lastProgressAt: NOW - 1_000,
    members: [
      {
        id: 'gemini',
        label: 'gemini',
        state: 'running' as MemberState,
        failure: null,
        attempt: 0,
        resumeAt: null,
        detail: 'working',
      },
    ],
    estimate: { lowUsd: 3, highUsd: 7 },
    reason: null,
    reportSlug: null,
    // Unstored: every use of this factory plants a run that is not there yet.
    revision: UNSTORED_REVISION,
  };
}

const sweep = { actor: 'ops@dossier.test', before: CUTOFF, limit: 100, now: NOW };

describe('ReconciliationService', () => {
  // ── A1 · both places, and the label survives ───────────────────────────────

  it('releases a stranded reservation and amends its row, keeping the label', async () => {
    const { budgets, reconciliation, usage, entries } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_gone' }), LONG_AGO);

    const before = await entries.find(FLEET, 'run_gone');
    expect(before?.state).toBe('committed');
    expect(before?.amountCents).toBe(300);

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(1);
    expect(result.releasedCents).toBe(300);
    expect(result.reservations[0]?.verdict).toBe('released');

    const row = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    expect(row?.committedCents).toBe(0);
    expect(row?.openRuns).toEqual([]);

    const amended = await entries.find(FLEET, 'run_gone');
    expect(amended?.amountCents).toBe(0);
    expect(amended?.state).toBe('settled');
    // The label is the acceptance criterion: a charge cannot be unlabelled and
    // neither can its reversal.
    expect(amended?.title).toBe(before?.title);
    expect(amended?.summary).toContain('never started');
  });

  // ── A2 · the one that matters most ─────────────────────────────────────────

  /**
   * A genuinely live run, constructed rather than inferred.
   *
   * The brief's sharpest warning is that a sweeper racing a live run is how
   * somebody's research dies for accounting reasons. So this builds a real
   * `running` record holding a real reservation, sweeps with `apply: true`, and
   * asserts every number is exactly where it was. It does not lean on A3's
   * run-exists branch — that is the same code path, and asserting the branch is
   * not the same as asserting the outcome.
   */
  it('leaves a live run’s reservation completely untouched', async () => {
    const { budgets, runs, reconciliation, usage, entries } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_live' }), LONG_AGO);
    await runs.save(runDoc({ id: 'run_live', state: 'running' }));

    const usageBefore = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    const rowBefore = await entries.find(FLEET, 'run_live');

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('run-exists');
    expect(await usage.find(FLEET, 'gemini', periodOf(LONG_AGO))).toEqual(usageBefore);
    expect(await entries.find(FLEET, 'run_live')).toEqual(rowBefore);
  });

  // ── A3 · every state, not just the live one ────────────────────────────────

  it.each<RunState>(['running', 'awaitingAnswer', 'done', 'failed', 'cancelled', 'stalled'])(
    'never releases a reservation whose run exists and is %s',
    async (state) => {
      const { budgets, runs, reconciliation, usage } = harness();
      await budgets.commit(FLEET, commitBody({ runId: 'run_x' }), LONG_AGO);
      await runs.save(runDoc({ id: 'run_x', state }));

      const result = await reconciliation.reconcile({ ...sweep, apply: true });

      expect(result.released).toBe(0);
      expect(result.reservations[0]?.verdict).toBe('run-exists');
      const row = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
      expect(row?.committedCents).toBe(300);
    },
  );

  // ── A4 · twice must not credit twice ───────────────────────────────────────

  it('releases once however many times the sweep runs', async () => {
    const { budgets, reconciliation, usage, entries } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_gone' }), LONG_AGO);

    const first = await reconciliation.reconcile({ ...sweep, apply: true });
    const afterFirst = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    const rowAfterFirst = await entries.find(FLEET, 'run_gone');

    const second = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(first.released).toBe(1);
    // Nothing is held any more, so the second sweep finds nothing to examine.
    expect(second.released).toBe(0);
    expect(second.examined).toBe(0);
    expect(await usage.find(FLEET, 'gemini', periodOf(LONG_AGO))).toEqual(afterFirst);
    expect(await entries.find(FLEET, 'run_gone')).toEqual(rowAfterFirst);
  });

  /**
   * The same claim, forced through the service's release path.
   *
   * The case above passes trivially once the reservation is gone, so it cannot
   * tell a conditional store update from a lucky ordering. This one puts the
   * store in the state a concurrent sweep actually produces — the reservation
   * was there when it was enumerated and gone by the time the release ran — and
   * asserts the service reports it rather than counting money it did not free.
   */
  it('reports already-released when the money moves between the verdict and the release', async () => {
    const { budgets, usage, creditStore, entries, audit, ledger, runs } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_gone' }), LONG_AGO);

    // Enumerates normally; releases nothing, exactly as a store whose row was
    // released a moment ago by another caller would behave.
    const raced: typeof usage = Object.create(usage);
    raced.release = () => Promise.resolve(null);

    const reconciliation = new ReconciliationService(runs, raced, creditStore, audit, ledger);
    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.examined).toBe(1);
    expect(result.released).toBe(0);
    expect(result.releasedCents).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('already-released');
    // And the row is not amended for a release that did not happen.
    expect((await entries.find(FLEET, 'run_gone'))?.state).toBe('committed');
    expect(await audit.recent(50)).toEqual([]);
  });

  // ── A5 · the cutoff ────────────────────────────────────────────────────────

  it('reports but does not release a charge dated after the cutoff', async () => {
    const { budgets, reconciliation, usage } = harness();
    // Committed after the cutoff: durable run storage was in place by then, so
    // a missing record is an anomaly rather than damage from the old restart.
    const afterCutoff = CUTOFF + 86_400_000;
    await budgets.commit(FLEET, commitBody({ runId: 'run_recent' }), afterCutoff);

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('after-cutoff');
    const row = await usage.find(FLEET, 'gemini', periodOf(afterCutoff));
    expect(row?.committedCents).toBe(300);
  });

  // ── A6 · money with nothing saying what it bought ──────────────────────────

  it('reports but does not release a reservation with no ledger row', async () => {
    const { usage, reconciliation } = harness();
    // Straight into the usage store: a reservation with no row is precisely the
    // unlabelled money DOS-ledger forbids, and it cannot be made through commit.
    await usage.commit({
      fleetId: FLEET,
      provider: 'gemini',
      periodStart: periodOf(LONG_AGO),
      runId: 'run_orphan',
      cents: 300,
      limitCents: null,
    });

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('no-ledger-row');
    const row = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    expect(row?.committedCents).toBe(300);
  });

  // ── A7 · money that moved for a real reason ────────────────────────────────

  it('reports but does not release a reservation whose row was cancelled', async () => {
    const { budgets, ledger, reconciliation, usage } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_stopped' }), LONG_AGO);
    await ledger.cancel({
      fleetId: FLEET,
      runId: 'run_stopped',
      summary: 'Stopped after 4 minutes — the estimate already committed is not refunded.',
    });

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('ledger-not-committed');
    const row = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    expect(row?.committedCents).toBe(300);
  });

  it('reports but does not release a reservation whose row already settled', async () => {
    const { budgets, ledger, reconciliation, usage } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_done' }), LONG_AGO);
    await ledger.settle({
      fleetId: FLEET,
      runId: 'run_done',
      charges: [{ provider: 'gemini', cents: 210 }],
    });

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('ledger-not-committed');
    expect((await usage.find(FLEET, 'gemini', periodOf(LONG_AGO)))?.committedCents).toBe(300);
  });

  // ── A8 · the default call changes nothing ──────────────────────────────────

  it('changes nothing at all when apply is false', async () => {
    const { budgets, reconciliation, usage, entries, audit } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_gone' }), LONG_AGO);

    const usageBefore = await usage.find(FLEET, 'gemini', periodOf(LONG_AGO));
    const rowBefore = await entries.find(FLEET, 'run_gone');

    const result = await reconciliation.reconcile({ ...sweep, apply: false });

    // It still says what it WOULD do — that is the point of a dry run.
    expect(result.applied).toBe(false);
    expect(result.released).toBe(0);
    expect(result.reservations[0]?.verdict).toBe('stranded');
    expect(result.reservations[0]?.evidence).toContain('never ran');

    expect(await usage.find(FLEET, 'gemini', periodOf(LONG_AGO))).toEqual(usageBefore);
    expect(await entries.find(FLEET, 'run_gone')).toEqual(rowBefore);
    // A dry run changes nothing, so it has nothing to audit.
    expect(await audit.recent(50)).toEqual([]);
  });

  // ── A9 · both halves move together ─────────────────────────────────────────

  /**
   * A run paid partly from a key and partly from credits holds money in two
   * places. Releasing one and not the other trades a wrong balance for a
   * different wrong balance, so the verdict is decided once for the run and
   * both sites act on it.
   */
  it('releases both halves of a run held in two places', async () => {
    const { usage, creditStore, entries, reconciliation } = harness();
    const period = periodOf(LONG_AGO);

    await usage.commit({
      fleetId: FLEET,
      provider: 'gemini',
      periodStart: period,
      runId: 'run_split',
      cents: 200,
      limitCents: null,
    });
    await creditStore.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 5000 });
    await creditStore.commit({ fleetId: FLEET, runId: 'run_split', cents: 100 });
    await entries.record({
      kind: 'run',
      fleetId: FLEET,
      entryId: 'run_split',
      state: 'committed',
      title: 'A split-funded run',
      summary: 'Half a key, half the balance',
      provenance: 'provisional',
      amountCents: 300,
      at: LONG_AGO,
      periodStart: period,
      engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
      panel: null,
      charges: [{ provider: 'gemini', cents: 300 }],
    });

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(2);
    expect(result.releasedCents).toBe(300);
    expect((await usage.find(FLEET, 'gemini', period))?.committedCents).toBe(0);
    expect((await creditStore.find(FLEET))?.committedCents).toBe(0);
    // Two reservations, one run, one row — amended once.
    expect((await entries.find(FLEET, 'run_split'))?.amountCents).toBe(0);
  });

  it('gives both halves of one run the same verdict', async () => {
    const { usage, creditStore, runs, reconciliation } = harness();
    const period = periodOf(LONG_AGO);
    await usage.commit({
      fleetId: FLEET,
      provider: 'gemini',
      periodStart: period,
      runId: 'run_split',
      cents: 200,
      limitCents: null,
    });
    await creditStore.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 5000 });
    await creditStore.commit({ fleetId: FLEET, runId: 'run_split', cents: 100 });
    await runs.save(runDoc({ id: 'run_split', state: 'running' }));

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.reservations).toHaveLength(2);
    expect(new Set(result.reservations.map((r) => r.verdict))).toEqual(new Set(['run-exists']));
    expect((await usage.find(FLEET, 'gemini', period))?.committedCents).toBe(200);
    expect((await creditStore.find(FLEET))?.committedCents).toBe(100);
  });

  // ── A10 · the audit row, and its failure ───────────────────────────────────

  it('audits a release per fleet whose money moved', async () => {
    const { budgets, reconciliation, audit } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_a' }), LONG_AGO);
    await budgets.commit(OTHER_FLEET, commitBody({ runId: 'run_b' }), LONG_AGO);

    await reconciliation.reconcile({ ...sweep, apply: true });
    // The audit write is void-fired, so let the microtask queue drain.
    await Promise.resolve();

    const rows = await audit.recent(50);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.action === 'reservations.reconcile')).toBe(true);
    expect(rows.every((r) => r.actor === 'ops@dossier.test')).toBe(true);
    expect(new Set(rows.map((r) => r.subjectId))).toEqual(new Set([FLEET, OTHER_FLEET]));
  });

  /** CP §6.8: an audit failure must not take the operation down with it. */
  it('releases the money even when the audit write fails', async () => {
    const { budgets, reconciliation, audit, usage } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_gone' }), LONG_AGO);
    audit.failNext = true;

    const result = await reconciliation.reconcile({ ...sweep, apply: true });

    expect(result.released).toBe(1);
    expect((await usage.find(FLEET, 'gemini', periodOf(LONG_AGO)))?.committedCents).toBe(0);
  });

  // ── bounds ────────────────────────────────────────────────────────────────

  it('examines across fleets, because a stranded run names no fleet in advance', async () => {
    const { budgets, reconciliation } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_a' }), LONG_AGO);
    await budgets.commit(OTHER_FLEET, commitBody({ runId: 'run_b' }), LONG_AGO);

    const result = await reconciliation.reconcile({ ...sweep, apply: false });

    expect(new Set(result.reservations.map((r) => r.fleetId))).toEqual(
      new Set([FLEET, OTHER_FLEET]),
    );
  });

  it('caps the scan however large a limit it is handed', async () => {
    const { budgets, reconciliation } = harness();
    await budgets.commit(FLEET, commitBody({ runId: 'run_a' }), LONG_AGO);

    const result = await reconciliation.reconcile({
      ...sweep,
      limit: 10_000_000,
      apply: false,
    });

    expect(result.examined).toBe(1);
  });
});

/**
 * The account-calendar month `BudgetsService` files a commit under.
 *
 * Derived the same way the service derives it rather than hardcoded, so a
 * change to the period rule moves the fixtures with it instead of silently
 * making every assertion look at an empty row.
 */
function periodOf(at: number): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(at));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  // Midnight on the 1st of the account's month, expressed as the same instant.
  const offset = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at;
  return Date.UTC(get('year'), get('month') - 1, 1) - offset;
}
