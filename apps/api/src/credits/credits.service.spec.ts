import { CREDITS_GATE_REASON, PAYMENTS_NOT_CONNECTED, labelFromQuestion } from '@dossier/contract';
import type { CommitWithRunRequest, ProviderId } from '@dossier/contract';
import {
  MemoryBudgetStore,
  MemoryUsageStore,
  RecordingBudgetNotifier,
} from '../persistence/budget.memory.stores';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { MemoryCreditStore, UnconnectedCreditPayments } from '../persistence/credit.memory.stores';
import { BudgetsService } from '../budgets/budgets.service';
import type { AccountZonePort } from '../budgets/ports';
import { LedgerService } from '../ledger/ledger.service';
import type { CloudEntitlement, Entitlements } from '../pairing/ports';
import { CreditsService } from './credits.service';
import type { CreditPayments, TopUpStart } from './ports';
import { VaultService } from '../vault/vault.service';
import { EnvVaultKeyring } from '../vault/vault.keyring';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';

/**
 * The acceptance criteria from `docs/specs/spec-DOS-credits.md` §10, driven
 * through the real stores rather than through mocks.
 *
 * The commit path is exercised through `BudgetsService` rather than by calling
 * `CreditsService.commit` directly, because the property under test is not
 * "the store reserves credits" — it is **"the run and the money agree"**, and
 * that only holds if the two are exercised together.
 */

const ZONE = 'Pacific/Auckland';
const FLEET = 'fleet-1';
/** 15 August 2026, comfortably inside a month in every zone. */
const NOW = Date.UTC(2026, 7, 15, 3, 0, 0);

class FixedZone implements AccountZonePort {
  forFleet(): Promise<string> {
    return Promise.resolve(ZONE);
  }
}

class FixedEntitlements implements Entitlements {
  constructor(
    private readonly available: boolean,
    private readonly reason: string | null = null,
  ) {}
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve({ available: this.available, unavailableReason: this.reason });
  }
}

/** A payment provider that works, for the paths that need one to exist. */
class WorkingPayments implements CreditPayments {
  public readonly calls: { fleetId: string; cents: number }[] = [];
  startTopUp(intent: { fleetId: string; cents: number }): Promise<TopUpStart> {
    this.calls.push(intent);
    return Promise.resolve({
      ok: true,
      checkoutUrl: 'https://pay.example/checkout/abc',
      purchaseId: 'cp_abc',
    });
  }
}

function harness(options: { entitled?: boolean; payments?: CreditPayments } = {}) {
  const store = new MemoryCreditStore();
  const entries = new MemoryLedgerStore();
  const ledger = new LedgerService(entries, new FixedZone());
  const payments = options.payments ?? new UnconnectedCreditPayments();
  const credits = new CreditsService(
    store,
    payments,
    new FixedEntitlements(options.entitled ?? true),
    ledger,
  );
  const budgetStore = new MemoryBudgetStore();
  const budgets = new BudgetsService(
    budgetStore,
    new MemoryUsageStore(),
    new RecordingBudgetNotifier(),
    new FixedZone(),
    ledger,
    credits,
    // An empty vault with no key-encryption key: nothing is held for cloud
    // execution, so no row derives `held-in-cloud` and these cases are exactly
    // what they were before `DOS-key-vault`. The vault's own behaviour is
    // `vault.service.spec.ts`.
    new VaultService(
      new MemoryVaultStore(),
      new EnvVaultKeyring(null),
      new MemoryVaultReleaseLogStore(),
    ),
  );
  return { store, entries, ledger, credits, budgets, budgetStore, payments };
}

function cloudRun(over: Partial<CommitWithRunRequest> & { runId: string }): CommitWithRunRequest {
  const requested: ProviderId[] = over.requested ?? ['perplexity'];
  return {
    estimate: { lowUsd: 1, highUsd: 3 },
    requested,
    execution: 'cloud',
    label: labelFromQuestion('What do vector database vendors claim about memory?'),
    engine: { kind: 'provider', provider: requested[0] ?? 'perplexity', tier: 'fast' },
    panel: null,
    ...over,
  };
}

/** Money in, the only way there is. */
async function fund(credits: CreditsService, cents: number, purchaseId = 'cp_seed') {
  return credits.grantFromPayment({ fleetId: FLEET, purchaseId, cents, at: NOW });
}

// ── criterion 1: the gate is stated, not a dead control ──────────────────────

describe('the gate', () => {
  it('gives a non-subscriber a reason, both prices and no balance at all', async () => {
    const { credits } = harness({ entitled: false });
    const view = await credits.viewFor(FLEET);

    expect(view.access).toBe('not-subscribed');
    if (view.access !== 'not-subscribed') return;
    expect(view.reason).toBe(CREDITS_GATE_REASON);
    expect(view.plans.map((plan) => plan.price)).toEqual(['$12 / mo', '$13.80 / mo']);
    // The whole of "not just a disabled control": the response carries no field
    // a balance or a dead top-up button could be rendered from.
    expect('balance' in view).toBe(false);
    expect('topUps' in view).toBe(false);
  });

  it('states the entitlement’s own reason when it has one', async () => {
    const { credits } = harness({ entitled: false });
    const service = new CreditsService(
      new MemoryCreditStore(),
      new UnconnectedCreditPayments(),
      new FixedEntitlements(false, 'Your subscription lapsed on 3 August.'),
      new LedgerService(new MemoryLedgerStore(), new FixedZone()),
    );
    const view = await service.viewFor(FLEET);
    if (view.access !== 'not-subscribed') throw new Error('unreachable');
    expect(view.reason).toBe('Your subscription lapsed on 3 August.');
    void credits;
  });

  it('refuses a top-up for a non-subscriber, stating why and charging nothing', async () => {
    const { credits, store } = harness({ entitled: false, payments: new WorkingPayments() });
    const handoff = await credits.startTopUp({ fleetId: FLEET, cents: 2_500 });

    expect(handoff.ok).toBe(false);
    if (handoff.ok) return;
    expect(handoff.message).toBe(CREDITS_GATE_REASON);
    // And the payment provider was never reached: the gate is checked before
    // anything that could create a charge.
    expect(await store.find(FLEET)).toBeNull();
  });

  it('gives an entitled account the balance, the band and the spend rule', async () => {
    const { credits } = harness();
    await fund(credits, 2_480);
    const view = await credits.viewFor(FLEET);

    if (view.access !== 'entitled') throw new Error('unreachable');
    expect(view.balanceText).toBe('$24.80');
    expect(view.runsEstimate).toBe('≈ 8–24 fast runs, or 3–8 max runs');
    expect(view.spendRule).toContain('only when no key of yours covers the run');
  });
});

// ── buying ───────────────────────────────────────────────────────────────────

describe('buying credits', () => {
  it('refuses when no payment provider is wired, and grants nothing', async () => {
    // BP §26: a top-up button that raises a balance while charging nobody
    // reports success for work it never did.
    const { credits, store } = harness();
    const handoff = await credits.startTopUp({ fleetId: FLEET, cents: 2_500 });

    expect(handoff.ok).toBe(false);
    if (handoff.ok) return;
    expect(handoff.message).toBe(PAYMENTS_NOT_CONNECTED);
    expect(handoff.message).toContain('Nothing has been charged.');
    expect(await store.find(FLEET)).toBeNull();
  });

  it('refuses an amount no screen ever offered', async () => {
    const payments = new WorkingPayments();
    const { credits } = harness({ payments });
    const handoff = await credits.startTopUp({ fleetId: FLEET, cents: 2_501 });

    expect(handoff.ok).toBe(false);
    // The payment provider is never asked for a price the user did not agree to.
    expect(payments.calls).toHaveLength(0);
  });

  it('hands off to the payment provider for an offered amount', async () => {
    const payments = new WorkingPayments();
    const { credits, store } = harness({ payments });
    const handoff = await credits.startTopUp({ fleetId: FLEET, cents: 10_000 });

    expect(handoff.ok).toBe(true);
    if (!handoff.ok) return;
    expect(handoff.checkoutUrl).toBe('https://pay.example/checkout/abc');
    // Starting a purchase is not buying one: the balance does not move until a
    // verified payment calls `grantFromPayment`.
    expect((await store.find(FLEET))?.grantedCents ?? 0).toBe(0);
  });
});

// ── criterion 7: a webhook delivered four times grants once ──────────────────

describe('granting from a confirmed payment', () => {
  it('applies once however many times the webhook fires', async () => {
    const { credits, store, ledger } = harness();

    const results = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      results.push(await fund(credits, 2_500, 'cp_same'));
    }

    expect(results.map((result) => result.applied)).toEqual([true, false, false, false]);
    expect((await store.find(FLEET))?.grantedCents).toBe(2_500);

    // And one row, not four. The ledger and the balance cannot disagree,
    // because the second write is skipped only when the first was.
    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(1);
  });

  it('writes a labelled purchase row in the same call that moves the money', async () => {
    const { credits, ledger } = harness();
    await fund(credits, 2_500);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    const row = page.entries[0];
    expect(row?.kind).toBe('credit-purchase');
    expect(row?.label.title).toBe('Credit top-up');
    expect(row?.label.summary).toContain('$25.00 added');
    expect(row?.amountCents).toBe(2_500);
  });

  it('keeps the period total on spend — a purchase is in the list, not the bar', async () => {
    // Criterion 6. The bar's own words are a run count, and folding a top-up in
    // would make the figure mean neither spend nor turnover.
    const { credits, budgets, ledger } = harness();
    await fund(credits, 10_000);
    await budgets.commit(FLEET, cloudRun({ runId: 'run-1' }), NOW);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(2);
    expect(page.summary.runCount).toBe(1);
    expect(page.summary.totalCents).toBe(300);
  });
});

// ── criteria 2 and 3: which money pays ───────────────────────────────────────

describe('which money pays', () => {
  it('spends credits for a cloud run on a provider with no key', async () => {
    const { credits, budgets, store } = harness();
    await fund(credits, 10_000);

    const decision = await budgets.commit(FLEET, cloudRun({ runId: 'run-1' }), NOW);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.allocations).toEqual([{ provider: 'perplexity', source: 'credits', cents: 300 }]);
    // The estimate's HIGH end, reserved before the paid call.
    expect((await store.find(FLEET))?.committedCents).toBe(300);
  });

  it('spends the key’s budget, never credits, when a key is held', async () => {
    const { credits, budgets, budgetStore, store } = harness();
    await fund(credits, 10_000);
    await budgetStore.upsert({
      fleetId: FLEET,
      provider: 'perplexity',
      limitCents: 5_000,
      period: 'calendar-month',
      warnThreshold: 0.8,
      keyState: 'held-in-cloud',
      maskedKey: 'pplx-••••••••••••••••3f9a',
      updatedAt: NOW,
    });

    const decision = await budgets.commit(FLEET, cloudRun({ runId: 'run-1' }), NOW);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.allocations[0]?.source).toBe('key');
    expect((await store.find(FLEET))?.committedCents ?? 0).toBe(0);
    void credits;
  });

  it('refuses a breached budget rather than quietly paying around it with credits', async () => {
    // Criterion 3. Paying around a ceiling the user set overrides two of their
    // own decisions at once.
    const { credits, budgets, budgetStore, store } = harness();
    await fund(credits, 100_000);
    await budgetStore.upsert({
      fleetId: FLEET,
      provider: 'openai',
      limitCents: 100,
      period: 'calendar-month',
      warnThreshold: 0.8,
      keyState: 'held-in-cloud',
      maskedKey: 'sk-proj-••••••••••1234',
      updatedAt: NOW,
    });

    const decision = await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', requested: ['openai'], estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.refusals[0]?.kind).toBe('budget');
    expect((await store.find(FLEET))?.committedCents ?? 0).toBe(0);
    void credits;
  });

  it('mixes both kinds of money inside one panel run', async () => {
    // The brief's second open question, answered: it falls out of routing per
    // provider rather than per run.
    const { credits, budgets, budgetStore } = harness();
    await fund(credits, 10_000);
    await budgetStore.upsert({
      fleetId: FLEET,
      provider: 'gemini',
      limitCents: 6_000,
      period: 'calendar-month',
      warnThreshold: 0.8,
      keyState: 'held-in-cloud',
      maskedKey: 'sk-••••••••••••••••3f9a',
      updatedAt: NOW,
    });

    const decision = await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', requested: ['gemini', 'perplexity'] }),
      NOW,
    );

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    const sources = Object.fromEntries(
      decision.allocations.map((allocation) => [allocation.provider, allocation.source]),
    );
    expect(sources).toEqual({ gemini: 'key', perplexity: 'credits' });
    void credits;
  });

  it('never draws credits for a run on the user’s own machine', async () => {
    // `keyState` is what this service was told, not what exists. A local run
    // spends the user's own keys whatever the record says.
    const { credits, budgets, store } = harness();
    await fund(credits, 10_000);

    const decision = await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', execution: 'local' }),
      NOW,
    );

    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.allocations[0]?.source).toBe('key');
    expect((await store.find(FLEET))?.committedCents ?? 0).toBe(0);
    void credits;
  });
});

// ── criterion 4: a short balance fails safe, with the committed amount stated ─

describe('a balance that will not cover the run', () => {
  it('refuses before the paid call, states the committed amount, and charges nothing', async () => {
    const { credits, budgets, store, ledger } = harness();
    await fund(credits, 700);
    // One run in flight holds $4.60 of it.
    await budgets.commit(
      FLEET,
      cloudRun({ runId: 'in-flight', estimate: { lowUsd: 3, highUsd: 4.6 } }),
      NOW,
    );

    const decision = await budgets.commit(
      FLEET,
      cloudRun({ runId: 'refused', estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.charged).toBe(false);
    const refusal = decision.refusals[0];
    expect(refusal?.kind).toBe('credits');
    if (refusal?.kind !== 'credits') return;
    expect(refusal.refusal.committedCents).toBe(460);
    expect(refusal.refusal.availableCents).toBe(240);
    expect(refusal.refusal.message).toContain('$4.60 is already committed to runs in flight');
    expect(refusal.refusal.message).toContain('Nothing has been charged.');

    // Nothing was reserved and no row was written for the refused run.
    expect((await store.find(FLEET))?.committedCents).toBe(460);
    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries.some((entry) => entry.kind === 'run' && entry.runId === 'refused')).toBe(
      false,
    );
    void credits;
  });

  it('checks the whole run against one balance, not each provider separately', async () => {
    // Three unkeyed providers at $7 need $21; checking each against the same
    // $10 would pass all three.
    const { credits, budgets } = harness();
    await fund(credits, 1_000);

    const decision = await budgets.commit(
      FLEET,
      cloudRun({
        runId: 'panel',
        requested: ['perplexity', 'openai', 'xai'],
        estimate: { lowUsd: 3, highUsd: 7 },
      }),
      NOW,
    );

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    const refusal = decision.refusals[0];
    if (refusal?.kind !== 'credits') throw new Error('expected a credit refusal');
    expect(refusal.refusal.requiredCents).toBe(2_100);
    void credits;
  });

  it('cannot run out part-way, because the high end was taken first', async () => {
    // The brief's third criterion, as a property rather than a promise: after a
    // successful commit the reservation is the band's top, so the run cannot
    // discover mid-flight that the money went somewhere else.
    const { credits, budgets, store } = harness();
    await fund(credits, 700);
    await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );

    const doc = await store.find(FLEET);
    expect(doc?.committedCents).toBe(700);
    expect(doc?.openRuns).toEqual([{ runId: 'run-1', cents: 700 }]);
    void credits;
  });
});

// ── settling ─────────────────────────────────────────────────────────────────

describe('settling a credit-funded run', () => {
  it('reconciles to actuals and releases the reservation', async () => {
    const { credits, budgets, store, ledger } = harness();
    await fund(credits, 10_000);
    await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );

    await budgets.settle(FLEET, { runId: 'run-1', actuals: [{ provider: 'perplexity', cents: 410 }] }, NOW);

    const doc = await store.find(FLEET);
    expect(doc?.committedCents).toBe(0);
    expect(doc?.settledCents).toBe(410);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    const row = page.entries.find((entry) => entry.kind === 'run');
    expect(row?.state).toBe('settled');
    expect(row?.amountCents).toBe(410);
    void credits;
  });

  it('never refunds a commitment on a failed run', async () => {
    // The same rule the budget follows: the provider accepted the job.
    const { credits, budgets, store } = harness();
    await fund(credits, 10_000);
    await budgets.commit(
      FLEET,
      cloudRun({ runId: 'run-1', estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );
    await budgets.settle(FLEET, { runId: 'run-1', actuals: [{ provider: 'perplexity', cents: 700 }] }, NOW);

    const doc = await store.find(FLEET);
    expect(doc?.settledCents).toBe(700);
    expect(doc?.committedCents).toBe(0);
    void credits;
  });

  it('ignores a settle for a run that holds no commitment anywhere', async () => {
    // Subtracting a reservation that was never made is how a balance goes
    // negative.
    const { credits, budgets, store } = harness();
    await fund(credits, 10_000);

    await budgets.settle(FLEET, { runId: 'ghost', actuals: [{ provider: 'perplexity', cents: 500 }] }, NOW);

    const doc = await store.find(FLEET);
    expect(doc?.settledCents).toBe(0);
    expect(doc?.committedCents).toBe(0);
    void credits;
  });
});

// ── isolation ────────────────────────────────────────────────────────────────

describe('a balance belongs to one fleet', () => {
  it('never lets one fleet spend another’s credits', async () => {
    const { credits, budgets, store } = harness();
    await fund(credits, 10_000);

    const decision = await budgets.commit('someone-else', cloudRun({ runId: 'theirs' }), NOW);

    // They have no balance of their own, so the run is refused rather than
    // funded from ours.
    expect(decision.ok).toBe(false);
    expect((await store.find(FLEET))?.committedCents).toBe(0);
  });
});
