import {
  formatLedgerSummary,
  labelFromQuestion,
  ledgerEntryId,
  ledgerMetaParts,
  type CommitWithRunRequest,
  type ProviderId,
  type RunLabel,
} from '@dossier/contract';
import {
  MemoryBudgetStore,
  MemoryUsageStore,
  RecordingBudgetNotifier,
} from '../persistence/budget.memory.stores';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { MemoryCreditStore, UnconnectedCreditPayments } from '../persistence/credit.memory.stores';
import { CreditsService } from '../credits/credits.service';
import type { CloudEntitlement, Entitlements } from '../pairing/ports';
import { BudgetsService } from '../budgets/budgets.service';
import type { AccountZonePort } from '../budgets/ports';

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

import { LedgerService } from './ledger.service';
import { VaultService } from '../vault/vault.service';
import { EnvVaultKeyring } from '../vault/vault.keyring';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';

/**
 * The acceptance criteria from `docs/specs/spec-DOS-ledger.md` §9, driven
 * through the real stores rather than through mocks.
 *
 * The commit path is exercised through `BudgetsService` rather than by calling
 * `LedgerService.record` directly, because the property under test is not "the
 * store writes a row" — it is **"money cannot move without a row"**, and that
 * is a claim about the commit, not about the ledger.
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

function harness() {
  const entries = new MemoryLedgerStore();
  const ledger = new LedgerService(entries, new FixedZone());
  const creditStore = new MemoryCreditStore();
  const credits = new CreditsService(
    creditStore,
    new UnconnectedCreditPayments(),
    new FixedEntitlements(true),
    ledger,
  );
  const budgets = new BudgetsService(
    new MemoryBudgetStore(),
    new MemoryUsageStore(),
    new RecordingBudgetNotifier(),
    new FixedZone(),
    ledger,
    credits,
    // An empty vault with no key-encryption key: nothing is held for cloud
    // execution, so no row derives `held-in-cloud` and these cases are exactly
    // what they were before `DOS-key-vault`. The vault's own behaviour is
    // `vault.service.spec.ts`.
    new VaultService(new MemoryVaultStore(), new EnvVaultKeyring(null), new MemoryVaultReleaseLogStore()),
  );
  return { entries, ledger, budgets, credits, creditStore };
}

function commit(over: Partial<CommitWithRunRequest> & { runId: string }): CommitWithRunRequest {
  const requested: ProviderId[] = over.requested ?? ['gemini'];
  return {
    estimate: { lowUsd: 1, highUsd: 3 },
    requested,
    // Local by default, which is the free tier and the pre-DOS-credits path:
    // these suites are about budget arithmetic, and the credit-funded path is
    // exercised where it is the subject rather than everywhere by accident.
    execution: 'local' as const,
    label: labelFromQuestion('What do vector database vendors claim about memory at 10M vectors?'),
    engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
    panel: { kind: 'providers', count: 5 },
    ...over,
  };
}

const generated: RunLabel = {
  title: 'Vector DB memory claims, vendor by vendor',
  summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
  provenance: 'generated',
};

describe('LedgerService', () => {
  // ── A1, A5 ─────────────────────────────────────────────────────────────────

  it('writes a labelled row in the same call that reserves the money', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'r1' }), NOW);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(1);
    const [row] = page.entries;
    expect(row?.amountCents).toBe(300);
    expect(row?.state).toBe('committed');
    // The whole point: words, not a bare amount.
    expect(row?.label.title.length).toBeGreaterThan(0);
    expect(row?.label.summary.length).toBeGreaterThan(0);
  });

  it('writes nothing when the budget refuses — nothing was charged', async () => {
    const { budgets, ledger } = harness();
    await budgets.setBudget(FLEET, 'gemini', {
      limitCents: 100,
      period: 'calendar-month',
      warnThreshold: 0.8,
    });

    const decision = await budgets.commit(FLEET, commit({ runId: 'refused' }), NOW);
    expect(decision.ok).toBe(false);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(0);
    expect(page.summary.runCount).toBe(0);
  });

  it('produces one transaction for a retried commit, not two', async () => {
    // A 4-to-60-minute job on a flaky link retries. Two rows for one run would
    // make the header's run count disagree with reality on the first retry.
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'same' }), NOW);
    await budgets.commit(FLEET, commit({ runId: 'same' }), NOW);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(1);
    expect(page.summary.runCount).toBe(1);
  });

  // ── A2 ─────────────────────────────────────────────────────────────────────

  it('keeps a cancelled run’s committed cost and says it was cancelled', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(
      FLEET,
      commit({ runId: 'stopped', estimate: { lowUsd: 0.9, highUsd: 0.9 } }),
      NOW,
    );
    await ledger.cancel({
      fleetId: FLEET,
      runId: 'stopped',
      summary: 'Cancelled after 4 minutes — the estimate already committed is not refunded.',
    });

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    const [row] = page.entries;
    expect(row?.state).toBe('cancelled');
    expect(row?.amountCents).toBe(90);
    expect(ledgerMetaParts(row!, page.zone)).toContain('cancelled');
    expect(row?.label.summary).toContain('not refunded');
  });

  // ── A3 ─────────────────────────────────────────────────────────────────────

  it('shows a free-panel run at $0.00 and counts it', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(
      FLEET,
      commit({
        runId: 'free',
        estimate: { lowUsd: 0, highUsd: 0 },
        engine: { kind: 'free-panel' },
        panel: { kind: 'clis', count: 4 },
      }),
      NOW,
    );
    await budgets.settle(FLEET, { runId: 'free', actuals: [{ provider: 'gemini', cents: 0 }] }, NOW);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]?.amountCents).toBe(0);
    // Counted, not hidden — otherwise the header stops reconciling with the list.
    expect(page.summary.runCount).toBe(1);
  });

  // ── A6 ─────────────────────────────────────────────────────────────────────

  it('upgrades a provisional label and never downgrades a generated one', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'r1' }), NOW);

    await ledger.setLabel({ fleetId: FLEET, runId: 'r1', label: generated });
    let page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries[0]?.label).toEqual(generated);

    // Generation finishes after the charge, so a retry can deliver the
    // placeholder second. It must not win.
    await ledger.setLabel({
      fleetId: FLEET,
      runId: 'r1',
      label: labelFromQuestion('the original question'),
    });
    page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries[0]?.label).toEqual(generated);
  });

  it('does not let a late label overwrite a cancelled row’s explanation', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'r1' }), NOW);
    await ledger.cancel({
      fleetId: FLEET,
      runId: 'r1',
      summary: 'Cancelled after 4 minutes — the estimate already committed is not refunded.',
    });
    await ledger.setLabel({ fleetId: FLEET, runId: 'r1', label: generated });

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    // The title upgrades; the sentence that explains the money stays.
    expect(page.entries[0]?.label.title).toBe(generated.title);
    expect(page.entries[0]?.label.summary).toContain('not refunded');
  });

  it('records an unavailable label as a stated fact, not as a blank', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(
      FLEET,
      commit({ runId: 'r1', label: labelFromQuestion('a question', 'unavailable') }),
      NOW,
    );

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries[0]?.label.provenance).toBe('unavailable');
    expect(page.entries[0]?.label.summary).toBe('The title for this run could not be generated.');
  });

  // ── A7, A9 ─────────────────────────────────────────────────────────────────

  it('counts the whole period, not the page', async () => {
    const { budgets, ledger } = harness();
    for (let i = 0; i < 11; i += 1) {
      await budgets.commit(
        FLEET,
        commit({ runId: `r${i}`, estimate: { lowUsd: 0.5, highUsd: 0.5 } }),
        NOW + i * 1000,
      );
    }

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 4, now: NOW });
    expect(page.entries).toHaveLength(4);
    // The mock's period bar shows a total above four rows out of eleven. A
    // summary computed from the page would render "$2.00 across 4 runs".
    expect(page.summary.runCount).toBe(11);
    expect(formatLedgerSummary(page.summary)).toBe('$5.50 across 11 runs');
    expect(page.basisNote).toContain("Dossier's own committed and settled figures");
  });

  it('labels the period in the account’s zone, not in UTC', async () => {
    // Auckland's January period starts at 2025-12-31T11:00Z. Reading that
    // instant's year in UTC heads the January 2026 ledger "January 2025".
    const { ledger } = harness();
    const january = Date.UTC(2026, 0, 15, 3, 0, 0);
    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 4, now: january });
    expect(page.summary.longLabel).toBe('January 2026');
  });

  // ── paging ─────────────────────────────────────────────────────────────────

  it('pages without skipping or repeating, including across an identical instant', async () => {
    // A panel dispatches several runs in the same millisecond. Without a total
    // order the cursor skips one row and repeats another.
    const { budgets, ledger } = harness();
    for (let i = 0; i < 6; i += 1) {
      await budgets.commit(
        FLEET,
        commit({ runId: `run-${i}`, estimate: { lowUsd: 0.1, highUsd: 0.1 } }),
        NOW,
      );
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await ledger.page({ fleetId: FLEET, cursor, limit: 2, now: NOW });
      seen.push(...page.entries.map(ledgerEntryId));
      cursor = page.nextCursor;
      if (cursor === null) break;
    }

    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
  });

  it('reports no next cursor on an exactly-full final page', async () => {
    // limit+1 is fetched precisely so a full last page is not mistaken for a
    // page with more behind it, which would show a "Load older" that returns
    // nothing.
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'a' }), NOW);
    await budgets.commit(FLEET, commit({ runId: 'b' }), NOW + 1000);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 2, now: NOW });
    expect(page.entries).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it('rejects a malformed cursor rather than throwing from a decode', async () => {
    const { ledger } = harness();
    await expect(
      ledger.page({ fleetId: FLEET, cursor: 'not-a-cursor!!', limit: 25, now: NOW }),
    ).rejects.toThrow('That page link is not valid');
  });

  // ── isolation ──────────────────────────────────────────────────────────────

  it('never shows one fleet another fleet’s transactions', async () => {
    // The ledger is the most sensitive read surface in the product: it is a
    // list of what a person has been researching.
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'mine' }), NOW);
    await budgets.commit('someone-else', commit({ runId: 'theirs' }), NOW);

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries.map(ledgerEntryId)).toEqual(['mine']);
    expect(page.summary.runCount).toBe(1);
  });

  // ── settle ─────────────────────────────────────────────────────────────────

  it('reconciles the row to actuals when the run settles', async () => {
    const { budgets, ledger } = harness();
    await budgets.commit(
      FLEET,
      commit({ runId: 'r1', estimate: { lowUsd: 3, highUsd: 7 } }),
      NOW,
    );
    await budgets.settle(
      FLEET,
      { runId: 'r1', actuals: [{ provider: 'gemini', cents: 410 }] },
      NOW,
    );

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries[0]?.state).toBe('settled');
    expect(page.entries[0]?.amountCents).toBe(410);
  });

  it('does not settle the row from actuals the usage ledger rejected', async () => {
    // A settle naming a run that holds no commitment is ignored by the budget
    // side. Writing it to the transaction anyway would make the list disagree
    // with the position rendered directly above it.
    const { budgets, ledger } = harness();
    await budgets.commit(FLEET, commit({ runId: 'r1' }), NOW);
    await budgets.settle(
      FLEET,
      { runId: 'ghost', actuals: [{ provider: 'gemini', cents: 999 }] },
      NOW,
    );

    const page = await ledger.page({ fleetId: FLEET, cursor: null, limit: 25, now: NOW });
    expect(page.entries[0]?.state).toBe('committed');
    expect(page.entries[0]?.amountCents).toBe(300);
  });
});
