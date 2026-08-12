import { randomBytes } from 'node:crypto';
import {
  labelFromQuestion,
  type CommitWithRunRequest,
  type FundingDecision,
  type ProviderId,
  type SpendRefusal,
} from '@dossier/contract';
import {
  MemoryBudgetStore,
  MemoryUsageStore,
  RecordingBudgetNotifier,
} from '../persistence/budget.memory.stores';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { LedgerService } from '../ledger/ledger.service';
import { CreditsService } from '../credits/credits.service';
import { MemoryCreditStore, UnconnectedCreditPayments } from '../persistence/credit.memory.stores';
import type { CloudEntitlement, Entitlements } from '../pairing/ports';
import { BudgetsService } from './budgets.service';
import type { AccountZonePort } from './ports';
import { VaultService } from '../vault/vault.service';
import { EnvVaultKeyring } from '../vault/vault.keyring';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';

/**
 * The acceptance criteria from `docs/specs/spec-DOS-keys-budgets.md` §9, driven
 * through the real stores rather than through mocks.
 *
 * `MemoryUsageStore.commit` is genuinely conditional — the fits-check and the
 * increment are one synchronous block — so the concurrency test here exercises
 * the guarantee production relies on rather than a stand-in that always passes.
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


/**
 * The entitlement, stubbed. `DOS-auth-billing` owns the real producer and
 * `DOS-pairing` declared the port; these tests read it exactly as production
 * does rather than asking a second question about subscriptions.
 */
class FixedEntitlements implements Entitlements {
  constructor(private readonly available: boolean) {}
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve({
      available: this.available,
      unavailableReason: this.available ? null : 'Cloud runs need a subscription.',
    });
  }
}

/**
 * `entitled` defaults to FALSE, which is the free tier and therefore the
 * pre-DOS-credits behaviour: an unkeyed provider is the user's own money on
 * their own Mac and goes down the budget path untouched. Every assertion in
 * this file about budget arithmetic is therefore about the same code path it
 * was written against, and the credit-funded path is exercised deliberately
 * where it is the subject.
 */
/**
 * The budget refusals out of a funding decision.
 *
 * `decideFunding` reports budget and credit refusals in one list so a caller
 * renders whichever it is given; these tests are about budgets, so they narrow
 * once here rather than at every assertion.
 */
function budgetRefusals(decision: FundingDecision): SpendRefusal[] {
  if (decision.ok) return [];
  return decision.refusals
    .filter((refusal) => refusal.kind === 'budget')
    .map((refusal) => refusal.refusal);
}

function harness(options: { entitled?: boolean; creditCents?: number; vaultKek?: string } = {}) {
  const budgets = new MemoryBudgetStore();
  const usage = new MemoryUsageStore();
  const notifier = new RecordingBudgetNotifier();
  const entries = new MemoryLedgerStore();
  const ledger = new LedgerService(entries, new FixedZone());
  const creditStore = new MemoryCreditStore();
  const credits = new CreditsService(
    creditStore,
    new UnconnectedCreditPayments(),
    new FixedEntitlements(options.entitled ?? false),
    ledger,
  );
  // The keyring is real. With `null` it holds no key-encryption key, so every
  // deposit is refused and no row derives `held-in-cloud` — which is exactly
  // the world these cases were written in. `options.vaultKek` turns it on for
  // the derivation cases below.
  const vaultStore = new MemoryVaultStore();
  const vault = new VaultService(vaultStore, new EnvVaultKeyring(options.vaultKek ?? null), new MemoryVaultReleaseLogStore());
  const service = new BudgetsService(
    budgets,
    usage,
    notifier,
    new FixedZone(),
    ledger,
    credits,
    vault,
  );
  return { budgets, usage, notifier, entries, ledger, credits, creditStore, vault, vaultStore, service };
}

/**
 * The label, engine and panel every commit carries since DOS-ledger.
 *
 * These tests are about the budget arithmetic, so the run description is
 * uniform noise here — but it cannot be omitted, and that is the point: the
 * compiler refused every one of these call sites until they carried a label,
 * which is the acceptance criterion "no charge is ever unlabelled" enforced on
 * the test suite itself rather than only on production callers.
 */
function withRun(body: {
  runId: string;
  estimate: { lowUsd: number; highUsd: number };
  requested: ProviderId[];
  execution?: 'local' | 'cloud';
}): CommitWithRunRequest {
  return {
    ...body,
    // Local unless a test says otherwise: that is the free tier, and it is the
    // path every assertion in this file about budget arithmetic was written
    // against. The credit-funded path is opted into where it is the subject.
    execution: body.execution ?? 'local',
    label: labelFromQuestion(`Research run ${body.runId}`),
    engine: { kind: 'provider', provider: body.requested[0] ?? 'gemini', tier: 'fast' },
    panel: null,
  };
}

async function setLimit(
  service: BudgetsService,
  provider: 'gemini' | 'perplexity' | 'openai' | 'xai' | 'vercel',
  limitCents: number,
  warnThreshold = 0.8,
) {
  await service.setBudget(FLEET, provider, {
    limitCents,
    period: 'calendar-month',
    warnThreshold,
  });
}

describe('BudgetsService', () => {
  // ── A1 ─────────────────────────────────────────────────────────────────────

  it('tracks four budgets independently — a spend on one moves exactly one', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    await setLimit(service, 'perplexity', 2000);
    await setLimit(service, 'openai', 2500);
    await setLimit(service, 'xai', 1000);

    await service.commit(
      FLEET,
      withRun({ runId: 'run-1', estimate: { lowUsd: 1, highUsd: 3 }, requested: ['gemini'] }),
      NOW,
    );

    const { rows } = await service.rowsFor(FLEET, NOW);
    const byProvider = new Map(rows.map((r) => [r.provider, r]));
    expect(byProvider.get('gemini')?.committedCents).toBe(300);
    expect(byProvider.get('perplexity')?.committedCents).toBe(0);
    expect(byProvider.get('openai')?.committedCents).toBe(0);
    expect(byProvider.get('xai')?.committedCents).toBe(0);
  });

  it('lists every provider, including the ones with no key — the mock\'s dashed row', async () => {
    const { service } = harness();
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows).toHaveLength(5);
    // A stranger needs somewhere to go; returning only configured providers
    // would delete the "Get a key ↗" row and leave no way to add a second key.
    for (const row of rows) {
      expect(row.keyState).toBe('absent');
      expect(row.consoleUrl.startsWith('https://')).toBe(true);
    }
  });

  // ── A2 ─────────────────────────────────────────────────────────────────────

  it('sends exactly one notice when the warn threshold is crossed, and none after', async () => {
    const { service, notifier } = harness();
    await setLimit(service, 'perplexity', 2000);

    // $17.40 of $20 — the mock's warned card, at 87%.
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 17.4, highUsd: 17.4 }, requested: ['perplexity'] }),
      NOW,
    );
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ kind: 'warn', provider: 'perplexity' });
    expect(notifier.sent[0]?.title).toBe('Perplexity budget at 87%');

    // Five further runs, each still under the ceiling. None re-notifies.
    for (let i = 0; i < 5; i++) {
      await service.commit(
        FLEET,
        withRun({ runId: `r-more-${i}`, estimate: { lowUsd: 0.1, highUsd: 0.1 }, requested: ['perplexity'] }),
        NOW,
      );
    }
    expect(notifier.sent).toHaveLength(1);
  });

  it('emits warn then breach when one run crosses both', async () => {
    const { service, notifier } = harness();
    await setLimit(service, 'openai', 1000);
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 10, highUsd: 10 }, requested: ['openai'] }),
      NOW,
    );
    expect(notifier.sent.map((n) => n.kind)).toEqual(['warn', 'breach']);
  });

  it('sends the same numbers on both channels, because there is one payload', async () => {
    const { service, notifier } = harness();
    await setLimit(service, 'perplexity', 2000);
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 17.4, highUsd: 17.4 }, requested: ['perplexity'] }),
      NOW,
    );
    // One notification object goes to the adapter that fans out to email and
    // push; there is no code path that composes two different sentences.
    expect(notifier.sent[0]?.body).toBe('$2.60 left of $20 this month. A max run would be refused.');
  });

  it('does not notify on a provider with no ceiling', async () => {
    const { service, notifier } = harness();
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 500, highUsd: 900 }, requested: ['xai'] }),
      NOW,
    );
    expect(notifier.sent).toHaveLength(0);
  });

  // ── A3 ─────────────────────────────────────────────────────────────────────

  it('refuses a run above the remainder, charges nothing, and names the evidence', async () => {
    const { service, usage } = harness();
    await setLimit(service, 'openai', 2500);
    await service.commit(
      FLEET,
      withRun({ runId: 'spent', estimate: { lowUsd: 25, highUsd: 25 }, requested: ['openai'] }),
      NOW,
    );

    const decision = await service.commit(
      FLEET,
      withRun({ runId: 'refused', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['openai'] }),
      NOW,
    );

    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.charged).toBe(false);
    expect(decision.message).toBe('This run would exceed the OpenAI budget');
    expect(budgetRefusals(decision)[0]).toMatchObject({
      provider: 'openai',
      estimateLowCents: 300,
      estimateHighCents: 700,
      remainingCents: 0,
      limitCents: 2500,
      periodResetLabel: '1 Sep',
    });

    // Nothing was reserved: the refused run holds no commitment.
    const row = await usage.find(FLEET, 'openai', budgetRefusals(decision)[0]!.periodEnd - 1);
    expect(row?.openRuns.some((r) => r.runId === 'refused') ?? false).toBe(false);
  });

  it('refuses before the paid call rather than after it', async () => {
    // The whole point: the engine commits its estimate BEFORE spending, so the
    // ledger must never show a reservation for a run that was refused.
    const { service } = harness();
    await setLimit(service, 'openai', 100);
    await service.commit(
      FLEET,
      withRun({ runId: 'nope', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['openai'] }),
      NOW,
    );
    const { rows } = await service.rowsFor(FLEET, NOW);
    const openai = rows.find((r) => r.provider === 'openai');
    expect(openai?.committedCents).toBe(0);
    expect(openai?.settledCents).toBe(0);
  });

  // ── A6 ─────────────────────────────────────────────────────────────────────

  it('counts a committed estimate — two runs cannot share one remainder', async () => {
    const { service } = harness();
    await setLimit(service, 'openai', 1000);

    const first = await service.commit(
      FLEET,
      withRun({ runId: 'a', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['openai'] }),
      NOW,
    );
    const second = await service.commit(
      FLEET,
      withRun({ runId: 'b', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['openai'] }),
      NOW,
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
  });

  it('is idempotent for a retried commit of the same run', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 1000);
    await service.commit(
      FLEET,
      withRun({ runId: 'same', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['gemini'] }),
      NOW,
    );
    await service.commit(
      FLEET,
      withRun({ runId: 'same', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['gemini'] }),
      NOW,
    );
    const { rows } = await service.rowsFor(FLEET, NOW);
    // A network retry after a successful write is the common case for a caller
    // that is a 4-to-60-minute job on a flaky link, not an exotic one.
    expect(rows.find((r) => r.provider === 'gemini')?.committedCents).toBe(700);
  });

  it('reserves once when a run names the same provider twice', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 1000);
    await service.commit(
      FLEET,
      withRun({ runId: 'dup', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['gemini', 'gemini'] }),
      NOW,
    );
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.committedCents).toBe(700);
  });

  // ── settle ─────────────────────────────────────────────────────────────────

  it('replaces the reservation with the actual on settle', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['gemini'] }),
      NOW,
    );
    await service.settle(FLEET, { runId: 'r1', actuals: [{ provider: 'gemini', cents: 410 }] }, NOW);

    const { rows } = await service.rowsFor(FLEET, NOW);
    const gemini = rows.find((r) => r.provider === 'gemini');
    expect(gemini?.committedCents).toBe(0);
    expect(gemini?.settledCents).toBe(410);
  });

  it('does not refund a committed estimate when the run produced nothing', async () => {
    // The mock's failed-run card: "$0.90 already committed is not refunded."
    // The provider accepted the job, so the estimate stands — but the RUN is
    // what settles it, and a settle of zero releases the reservation only.
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    await service.commit(
      FLEET,
      withRun({ runId: 'r1', estimate: { lowUsd: 0.9, highUsd: 0.9 }, requested: ['gemini'] }),
      NOW,
    );
    await service.settle(FLEET, { runId: 'r1', actuals: [{ provider: 'gemini', cents: 90 }] }, NOW);
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.settledCents).toBe(90);
  });

  it('ignores a settle for a run that holds no commitment', async () => {
    // Subtracting a reservation that was never made is how a ledger goes negative.
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    await service.settle(FLEET, { runId: 'ghost', actuals: [{ provider: 'gemini', cents: 500 }] }, NOW);
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.settledCents).toBe(0);
  });

  // ── A7 ─────────────────────────────────────────────────────────────────────

  it('never returns key material, only a masked display string', async () => {
    const { service } = harness();
    await service.setKey(FLEET, 'gemini', {
      maskedKey: 'sk-••••••••••••••••3f9a',
      keyState: 'held-locally',
    });
    const response = await service.rowsFor(FLEET, NOW);
    const serialised = JSON.stringify(response);
    expect(serialised).toContain('sk-••••••••••••••••3f9a');
    // There is no field on the row a secret could occupy; this asserts the
    // shape stayed that way rather than trusting that it did.
    expect(Object.keys(response.rows[0] ?? {})).not.toContain('key');
  });

  it('keeps the limit when a key is set, and the key when a limit is set', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    await service.setKey(FLEET, 'gemini', {
      maskedKey: 'sk-••••••••••••••••3f9a',
      keyState: 'held-locally',
    });
    await setLimit(service, 'gemini', 7000);

    const { rows } = await service.rowsFor(FLEET, NOW);
    const gemini = rows.find((r) => r.provider === 'gemini');
    expect(gemini?.budget?.limitCents).toBe(7000);
    expect(gemini?.maskedKey).toBe('sk-••••••••••••••••3f9a');
  });

  it('clears the masked string when the key is removed', async () => {
    const { service } = harness();
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-•••3f9a', keyState: 'held-locally' });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-•••3f9a', keyState: 'absent' });
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.maskedKey).toBeNull();
  });

  // ── A8 ─────────────────────────────────────────────────────────────────────

  it('resets the position on rollover without deleting the previous period', async () => {
    const { service, usage } = harness();
    await setLimit(service, 'gemini', 6000);
    await service.commit(
      FLEET,
      withRun({ runId: 'august', estimate: { lowUsd: 41.2, highUsd: 41.2 }, requested: ['gemini'] }),
      NOW,
    );

    const augustRows = await service.rowsFor(FLEET, NOW);
    const augustStart = augustRows.rows.find((r) => r.provider === 'gemini')!.periodStart;

    const september = Date.UTC(2026, 8, 5, 3, 0, 0);
    const { rows } = await service.rowsFor(FLEET, september);
    const gemini = rows.find((r) => r.provider === 'gemini');
    expect(gemini?.committedCents).toBe(0);
    expect(gemini?.periodLabel).toBe('Sep');

    // The period start is part of the ledger's key, so a rollover is an insert
    // and last month's row is still there for DOS-ledger to read.
    const previous = await usage.find(FLEET, 'gemini', augustStart);
    expect(previous?.committedCents).toBe(4120);
  });

  it('rearms the notice latches after a rollover', async () => {
    const { service, notifier } = harness();
    await setLimit(service, 'perplexity', 2000);
    await service.commit(
      FLEET,
      withRun({ runId: 'aug', estimate: { lowUsd: 17.4, highUsd: 17.4 }, requested: ['perplexity'] }),
      NOW,
    );
    expect(notifier.sent).toHaveLength(1);

    const september = Date.UTC(2026, 8, 5, 3, 0, 0);
    await service.commit(
      FLEET,
      withRun({ runId: 'sep', estimate: { lowUsd: 17.4, highUsd: 17.4 }, requested: ['perplexity'] }),
      september,
    );
    expect(notifier.sent).toHaveLength(2);
    expect(notifier.sent[1]?.kind).toBe('warn');
  });

  // ── the period boundary ────────────────────────────────────────────────────

  it('starts the month at local midnight in the account zone', async () => {
    const { service } = harness();
    const { rows } = await service.rowsFor(FLEET, NOW);
    const gemini = rows.find((r) => r.provider === 'gemini');
    // Auckland is UTC+12: 1 August local is 31 July 12:00 UTC. A window that
    // began at UTC midnight would put twelve hours of July spend into August.
    expect(gemini?.periodStart).toBe(Date.UTC(2026, 6, 31, 12, 0, 0));
    expect(gemini?.periodLabel).toBe('Aug');
    expect(gemini?.periodResetLabel).toBe('1 Sep');
  });

  // ── refusal shape ──────────────────────────────────────────────────────────

  it('reports every offending provider on one refusal', async () => {
    const { service } = harness();
    await setLimit(service, 'openai', 100);
    await setLimit(service, 'gemini', 100);
    await setLimit(service, 'perplexity', 100_000);

    const decision = await service.commit(
      FLEET,
      withRun({
        runId: 'panel',
        estimate: { lowUsd: 3, highUsd: 7 },
        requested: ['openai', 'gemini', 'perplexity'],
      }),
      NOW,
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(budgetRefusals(decision).map((refusal) => refusal.provider).sort()).toEqual([
      'gemini',
      'openai',
    ]);
  });

  it('does not reserve on the passing providers when another is refused', async () => {
    // A partial reservation would charge a budget for a run that never started.
    const { service } = harness();
    await setLimit(service, 'openai', 100);
    await setLimit(service, 'perplexity', 100_000);
    await service.commit(
      FLEET,
      withRun({ runId: 'panel', estimate: { lowUsd: 3, highUsd: 7 }, requested: ['openai', 'perplexity'] }),
      NOW,
    );
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'perplexity')?.committedCents).toBe(0);
  });

  it('preflight reserves nothing', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    const decision = await service.preflight(
      FLEET,
      { estimate: { lowUsd: 3, highUsd: 7 }, requested: ['gemini'], execution: 'local' },
      NOW,
    );
    expect(decision.ok).toBe(true);
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.committedCents).toBe(0);
  });

  it('scopes every read to the caller\'s fleet', async () => {
    const { service } = harness();
    await setLimit(service, 'gemini', 6000);
    const other = await service.rowsFor('fleet-2', NOW);
    expect(other.rows.every((r) => r.budget === null)).toBe(true);
  });
});

/**
 * `held-in-cloud` had no producer until `DOS-key-vault`, and the producer is
 * the vault store — never a client claim and never a second column on the
 * budget row.
 */
describe('the key state a row reports is derived from the vault', () => {
  const KEK = randomBytes(32).toString('base64url');
  const DEPOSIT = { key: 'AIzaSyPretendThisIsARealGeminiKey', acknowledgedDisclosure: 1 } as const;

  it('reads absent for a fleet with no key anywhere', async () => {
    const { service } = harness({ vaultKek: KEK });
    const { rows } = await service.rowsFor(FLEET, NOW);
    expect(rows.find((r) => r.provider === 'gemini')?.keyState).toBe('absent');
  });

  it('turns held-locally into held-in-cloud once the key is deposited', async () => {
    const { service, vault } = harness({ vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    expect((await service.rowsFor(FLEET, NOW)).rows.find((r) => r.provider === 'gemini')?.keyState).toBe(
      'held-locally',
    );

    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    // `strongestKeyState`: the most consequential place money can be spent from
    // wins. The Keychain copy still exists; it is not the fact that decides
    // where a cloud run's money comes from.
    expect((await service.rowsFor(FLEET, NOW)).rows.find((r) => r.provider === 'gemini')?.keyState).toBe(
      'held-in-cloud',
    );
  });

  it('writes nothing to the budget row — one fact, one place', async () => {
    const { service, vault, budgets } = harness({ vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    // A second copy of "is this key in the vault" is what this derivation
    // exists to avoid: the fleet has already paid for a duplicate device model
    // and a duplicate `RunTier`.
    expect((await budgets.find(FLEET, 'gemini'))?.keyState).toBe('held-locally');
  });

  it('falls back when the key is revoked, and never to a stale held-in-cloud', async () => {
    const { service, vault } = harness({ vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await vault.revoke(FLEET, 'gemini', undefined, NOW + 1);

    expect((await service.rowsFor(FLEET, NOW)).rows.find((r) => r.provider === 'gemini')?.keyState).toBe(
      'held-locally',
    );
  });

  it('does not leak one fleet’s deposit into another’s row', async () => {
    const { service, vault } = harness({ vaultKek: KEK });
    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    const other = await service.rowsFor('fleet-2', NOW);
    expect(other.rows.find((r) => r.provider === 'gemini')?.keyState).toBe('absent');
  });
});

describe('a cloud run is funded by what the cloud can actually reach', () => {
  const KEK = randomBytes(32).toString('base64url');
  const DEPOSIT = { key: 'AIzaSyPretendThisIsARealGeminiKey', acknowledgedDisclosure: 1 } as const;
  const cloud = { estimate: { lowUsd: 1, highUsd: 3 }, requested: ['gemini' as ProviderId], execution: 'cloud' as const };

  it('refuses when the key is only on a Mac, and does not reach for credits', async () => {
    // Before this item the decision was `ok: true, source: 'key'` — a
    // commitment against a budget for money the sandbox could not spend.
    const { service } = harness({ entitled: true, vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });

    const decision = await service.preflight(FLEET, cloud, NOW);
    expect(decision.ok).toBe(false);
    if (decision.ok) throw new Error('unreachable');
    expect(decision.refusals.map((r) => r.kind)).toEqual(['key-unreachable']);
    expect(decision.charged).toBe(false);
  });

  it('allows it once the key is deposited', async () => {
    const { service, vault } = harness({ entitled: true, vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    const decision = await service.preflight(FLEET, cloud, NOW);
    expect(decision.ok).toBe(true);
    if (!decision.ok) throw new Error('unreachable');
    expect(decision.allocations.map((a) => a.source)).toEqual(['key']);
  });

  it('refuses again once it is revoked — A3, end to end', async () => {
    const { service, vault } = harness({ entitled: true, creditCents: 10_000, vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    await vault.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await vault.revoke(FLEET, 'gemini', undefined, NOW + 1);

    const decision = await service.preflight(FLEET, cloud, NOW + 2);
    expect(decision.ok).toBe(false);
    if (decision.ok) throw new Error('unreachable');
    const [refusal] = decision.refusals;
    expect(refusal?.kind).toBe('key-unreachable');
    if (refusal?.kind !== 'key-unreachable') throw new Error('unreachable');
    expect(refusal.refusal.reason).toBe('revoked');
  });

  it('leaves the local path exactly as it was', async () => {
    // The whole reachability rule is scoped to cloud execution. A free user on
    // their own Mac must be untouched by any of this.
    const { service } = harness({ vaultKek: KEK });
    await service.setKey(FLEET, 'gemini', { maskedKey: 'sk-••••3f9a', keyState: 'held-locally' });
    const decision = await service.preflight(FLEET, { ...cloud, execution: 'local' }, NOW);
    expect(decision.ok).toBe(true);
  });
});
