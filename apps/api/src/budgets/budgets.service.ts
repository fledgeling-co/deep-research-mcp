import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DEFAULT_WARN_THRESHOLD,
  applyNotices,
  budgetPositionOf,
  decideNotices,
  maskKey,
  noticeCopy,
  periodWindow,
  providerDescriptor,
  usdToCents,
  type BudgetRow,
  type BudgetsResponse,
  type Cents,
  type CommitWithRunRequest,
  type FundingDecision,
  type KeyStorageState,
  type LedgerCharge,
  type PreflightRequest,
  type ProviderId,
  type ProviderStanding,
  type SetBudgetRequest,
  type SetProviderKeyRequest,
  type SettleRequest,
} from '@dossier/contract';
import { strongestKeyState } from '@dossier/contract';
import { PROVIDER_IDS } from '@dossier/contract';
import {
  ACCOUNT_ZONE,
  BUDGET_NOTIFIER,
  BUDGET_STORE,
  USAGE_STORE,
  type AccountZonePort,
  type BudgetDoc,
  type BudgetNotifierPort,
  type BudgetStore,
  type UsageDoc,
  type UsageStore,
} from './ports';
import { LedgerService } from '../ledger/ledger.service';
import { CreditsService } from '../credits/credits.service';
import { VaultService } from '../vault/vault.service';

/**
 * Per-key budgets: read, configure, refuse before spend, reconcile after.
 *
 * The service holds no rules. Every decision — where the period starts, what
 * the position is, whether a run fits, which notices are owed — comes from
 * `@dossier/contract`, so the Mac deciding locally and this service deciding
 * for the cloud reach the same verdict. What is left here is exactly three
 * things: reading the world, doing the write atomically, and sending.
 */
@Injectable()
export class BudgetsService {
  private readonly logger = new Logger(BudgetsService.name);

  constructor(
    @Inject(BUDGET_STORE) private readonly budgets: BudgetStore,
    @Inject(USAGE_STORE) private readonly usage: UsageStore,
    @Inject(BUDGET_NOTIFIER) private readonly notifier: BudgetNotifierPort,
    @Inject(ACCOUNT_ZONE) private readonly zones: AccountZonePort,
    // A service rather than a port: the ledger's own rules (which period a run
    // belongs to, how a label upgrade merges) live in `LedgerService`, and
    // reaching past it to the store would put a second copy of them here.
    private readonly ledger: LedgerService,
    // Same reasoning. The gate, the balance and the routing rule live in
    // `CreditsService`, and a budget service that read the credit store
    // directly would be the second entitlement check `DOS-credits` exists to
    // avoid. The dependency points one way: budgets knows about credits,
    // credits does not know about budgets, so no `forwardRef` (CP §2).
    private readonly credits: CreditsService,
    // The vault owns whether a key is held for cloud execution. Reading its
    // store here instead would be a second copy of that fact, which is the
    // failure this fleet has already paid for twice — a duplicate device model
    // and a duplicate `RunTier`. The dependency points one way: budgets knows
    // about the vault, the vault knows nothing about budgets, so no
    // `forwardRef` (CP §2).
    private readonly vault: VaultService,
  ) {}

  // ── read ───────────────────────────────────────────────────────────────────

  /**
   * Every provider, always — including the ones with no key and no budget.
   *
   * The macOS mock's fourth card is a dashed "xAI — not set" row with a
   * `Get a key ↗` link, and the whole point of it is that a stranger sees where
   * to go. Returning only configured providers would delete that row and leave
   * the screen with no way to add the second key.
   */
  async rowsFor(fleetId: string, now: number): Promise<BudgetsResponse> {
    const zone = await this.zones.forFleet(fleetId);
    const configured = new Map((await this.budgets.listByFleet(fleetId)).map((b) => [b.provider, b]));
    const vaulted = new Set((await this.vault.reachabilityFor(fleetId)).held);

    const periodStarts = new Map<ProviderId, number>();
    const windows = new Map<ProviderId, ReturnType<typeof periodWindow>>();
    for (const provider of PROVIDER_IDS) {
      const period = configured.get(provider)?.period ?? 'calendar-month';
      const window = periodWindow(period, now, zone);
      windows.set(provider, window);
      periodStarts.set(provider, window.start);
    }

    const usageRows = await this.usage.listByFleetForPeriod(fleetId, periodStarts);
    const usageByProvider = new Map(usageRows.map((u) => [u.provider, u]));

    const rows: BudgetRow[] = PROVIDER_IDS.map((provider) => {
      const descriptor = providerDescriptor(provider);
      const doc = configured.get(provider) ?? null;
      // `windows` is filled for every id in PROVIDER_IDS immediately above.
      const window = windows.get(provider)!;
      const used = usageByProvider.get(provider);

      return {
        provider,
        providerLabel: descriptor.label,
        consoleUrl: descriptor.consoleUrl,
        optionalNote: descriptor.optionalNote,
        // `held-in-cloud` is DERIVED, never stored on this row. The vault is
        // the producer the state never had, and `strongestKeyState` decides
        // what to show when a key is in more than one place at once: the most
        // consequential place money can be spent from wins.
        keyState: strongestKeyState(
          doc?.keyState ?? 'absent',
          vaulted.has(provider) ? 'held-in-cloud' : 'absent',
        ),
        maskedKey: doc?.maskedKey ?? null,
        budget:
          doc === null || doc.limitCents <= 0
            ? null
            : {
                provider,
                limitCents: doc.limitCents,
                period: doc.period,
                warnThreshold: doc.warnThreshold,
              },
        settledCents: used?.settledCents ?? 0,
        committedCents: used?.committedCents ?? 0,
        periodStart: window.start,
        periodEnd: window.end,
        periodLabel: window.label,
        periodResetLabel: window.resetLabel,
        notice: {
          periodStart: window.start,
          warnedAt: used?.warnedAt ?? null,
          breachedAt: used?.breachedAt ?? null,
        },
      };
    });

    return { rows, now };
  }

  // ── configure ──────────────────────────────────────────────────────────────

  async setBudget(fleetId: string, provider: ProviderId, body: SetBudgetRequest): Promise<BudgetDoc> {
    const existing = await this.budgets.find(fleetId, provider);
    return this.budgets.upsert({
      fleetId,
      provider,
      limitCents: body.limitCents,
      period: body.period,
      warnThreshold: body.warnThreshold,
      // Setting a limit must not clear the key reference, and setting a key
      // must not clear the limit. They are two facts about one row and each
      // write preserves the other.
      keyState: existing?.keyState ?? 'absent',
      maskedKey: existing?.maskedKey ?? null,
      updatedAt: Date.now(),
    });
  }

  async setKey(fleetId: string, provider: ProviderId, body: SetProviderKeyRequest): Promise<BudgetDoc> {
    const existing = await this.budgets.find(fleetId, provider);
    return this.budgets.upsert({
      fleetId,
      provider,
      limitCents: existing?.limitCents ?? 0,
      period: existing?.period ?? 'calendar-month',
      warnThreshold: existing?.warnThreshold ?? DEFAULT_WARN_THRESHOLD,
      keyState: body.keyState,
      maskedKey: body.keyState === 'absent' ? null : body.maskedKey,
      updatedAt: Date.now(),
    });
  }

  removeBudget(fleetId: string, provider: ProviderId): Promise<boolean> {
    return this.budgets.remove(fleetId, provider);
  }

  // ── the pre-spend decision ─────────────────────────────────────────────────

  /**
   * Would this run fit? Advisory — it reserves nothing.
   *
   * Useful for the composer's "Before you spend" card, which needs the number
   * before the person presses anything. `commit` re-decides against a freshly
   * read row, so a preflight going stale between the card and the button costs
   * a clearer error, not a wrong charge.
   *
   * **Routed through `CreditsService.decide`, not through `decideSpend`
   * directly.** A provider with no key of the user's is paid from credits, and
   * a preflight that only knew about budgets would clear a run the commit then
   * refuses for a reason the card never mentioned.
   */
  async preflight(fleetId: string, body: PreflightRequest, now: number): Promise<FundingDecision> {
    const standings = await this.standingsFor(fleetId, body.requested, now);
    const { states, revoked } = await this.keyStatesFor(fleetId);
    return this.credits.decide({
      fleetId,
      standings,
      keyStates: states,
      revoked,
      estimate: body.estimate,
      requested: body.requested,
      execution: body.execution,
    });
  }

  /**
   * Reserve the estimate, or refuse. The only thing that moves a number up.
   *
   * The decision is taken twice on purpose. Once here, against a read, to build
   * the refusal with all its evidence — the read is what knows the remainder,
   * the period end and the label the card renders. Then again inside the
   * store's conditional update, which is what actually holds under concurrency.
   * The second is authoritative; the first is what makes the refusal legible.
   *
   * **The ledger row is written here, in this method, or not at all** (DOS-ledger).
   * A separate "record the transaction" call would open a window in which money
   * is reserved and nothing says what for, and every failure in that window
   * produces the unlabelled debit APPS-00 § The ledger is legible forbids. A
   * refusal writes nothing, because nothing was charged.
   *
   * **Credits reserve first** (DOS-credits). The one balance is shared across
   * every unkeyed provider in the run, so it is the scarcer resource and the
   * one more likely to have moved since the decision; taking it first means a
   * shortfall is discovered before any per-key reservation has been written,
   * and there is nothing to unwind.
   */
  async commit(fleetId: string, body: CommitWithRunRequest, now: number): Promise<FundingDecision> {
    const decision = await this.preflight(fleetId, body, now);
    if (!decision.ok) return decision;

    if (decision.creditCents > 0) {
      const reserved = await this.credits.commit({
        fleetId,
        runId: body.runId,
        cents: decision.creditCents,
      });
      if (!reserved) {
        // The balance moved between the read and the write. Re-deciding against
        // the fresh position is the honest answer, and it is a refusal carrying
        // the same evidence any other refusal carries rather than a bare 409.
        return this.preflight(fleetId, body, now);
      }
    }

    const zone = await this.zones.forFleet(fleetId);
    const configured = new Map((await this.budgets.listByFleet(fleetId)).map((b) => [b.provider, b]));
    const written: { provider: ProviderId; periodStart: number }[] = [];

    for (const commitment of decision.commitments) {
      const doc = configured.get(commitment.provider) ?? null;
      const window = periodWindow(doc?.period ?? 'calendar-month', now, zone);
      const outcome = await this.usage.commit({
        fleetId,
        provider: commitment.provider,
        periodStart: window.start,
        runId: body.runId,
        cents: commitment.cents,
        limitCents: doc === null || doc.limitCents <= 0 ? null : doc.limitCents,
      });

      if (outcome.outcome === 'no-longer-fits') {
        // The row moved between the read and the write. Re-deciding against the
        // fresh row is the honest answer, and it is a refusal carrying the same
        // evidence any other refusal carries rather than a bare 409.
        return this.preflight(fleetId, body, now);
      }

      written.push({ provider: commitment.provider, periodStart: window.start });
    }

    // The row goes in before the notices, and before returning, because it is
    // the thing that explains the money to the person the notice is about to
    // alarm. `record` is idempotent on the run id, so a retried commit that
    // already reserved produces one transaction rather than two.
    //
    // The row carries every charge, credit-funded and key-funded alike: a run
    // paid half from a key and half from credits is one thing the user asked
    // for, and splitting it across two rows would make the ledger disagree with
    // the reports list about how many runs there were.
    await this.ledger.record({
      fleetId,
      runId: body.runId,
      label: body.label,
      engine: body.engine,
      panel: body.panel,
      charges: decision.allocations.map((allocation) => ({
        provider: allocation.provider,
        cents: allocation.cents,
      })),
      at: now,
    });

    // Notices go out AFTER every write has landed. CP §6.14: never fire the
    // irreversible side-effect before the marker that stops it repeating can be
    // persisted — and the latch is written inside `notifyIfOwed`, before the send.
    for (const { provider, periodStart } of written) {
      await this.notifyIfOwed(fleetId, provider, periodStart, now);
    }

    return decision;
  }

  /**
   * Reconcile actuals. Never refunds a committed estimate on failure.
   *
   * The ledger row is settled alongside, so the transaction list and the budget
   * position tell one story. A settle of zero is a settle of zero — the row
   * shows `$0.00` and stays visible, which is what the free-panel case is.
   *
   * **Two places hold a commitment now** (DOS-credits): a keyed provider's is on
   * its own usage row, and every credit-funded provider in the run shares one
   * reservation on the balance. Which is which is not re-derived from today's
   * key states — a key added mid-run would then settle against a row that never
   * reserved. It is read from where the reservation actually is: a provider with
   * an open usage commitment for this run was key-funded, and the rest were not.
   */
  async settle(fleetId: string, body: SettleRequest, now: number): Promise<{ settled: true }> {
    const zone = await this.zones.forFleet(fleetId);
    const configured = new Map((await this.budgets.listByFleet(fleetId)).map((b) => [b.provider, b]));
    const settled: LedgerCharge[] = [];
    const creditFunded: { provider: ProviderId; cents: Cents }[] = [];

    for (const actual of body.actuals) {
      const doc = configured.get(actual.provider) ?? null;
      const window = periodWindow(doc?.period ?? 'calendar-month', now, zone);
      const row = await this.usage.find(fleetId, actual.provider, window.start);
      if (row === null || !row.openRuns.some((r) => r.runId === body.runId)) {
        // No per-key reservation. Either this provider was paid from credits,
        // or the settle names a run that never committed at all — resolved
        // after the loop, when the credit store can answer.
        creditFunded.push({ provider: actual.provider, cents: actual.cents });
        continue;
      }
      await this.usage.settle({
        fleetId,
        provider: actual.provider,
        periodStart: window.start,
        runId: body.runId,
        actualCents: actual.cents,
      });
      await this.notifyIfOwed(fleetId, actual.provider, window.start, now);
      settled.push({ provider: actual.provider, cents: actual.cents });
    }

    if (creditFunded.length > 0) {
      const creditCents = creditFunded.reduce((total, charge) => total + charge.cents, 0);
      const outcome = await this.credits.settle({
        fleetId,
        runId: body.runId,
        actualCents: creditCents,
      });
      if (outcome.settled) {
        settled.push(...creditFunded);
      } else {
        // Settling a run that holds no commitment anywhere would subtract a
        // reservation that was never made, which is how a ledger goes negative.
        // Silence is wrong too, so it is a breadcrumb (CP §5).
        this.logger.warn(
          `settle for run ${body.runId} found no open commitment on ` +
            `${creditFunded.map((c) => c.provider).join(', ')} or on the credit balance — ignored`,
        );
      }
    }

    // Only the actuals that really landed a settle. Passing `body.actuals`
    // wholesale would put a provider's figure on the row after the usage
    // ledger had rejected it, and the transaction list would then disagree
    // with the budget position rendered directly above it.
    if (settled.length > 0) {
      await this.ledger.settle({ fleetId, runId: body.runId, charges: settled });
    }
    return { settled: true };
  }

  // ── notices ────────────────────────────────────────────────────────────────

  /**
   * Send whatever this position owes, exactly once, over both channels.
   *
   * The latch is written first and the send happens after. That order loses a
   * notice when the send fails, and gains the guarantee that a retry storm
   * cannot mail a person forty times. Losing one warning is the smaller harm:
   * the position is on three clients regardless, and a duplicate-sending budget
   * alert is the thing that teaches people to filter the sender.
   */
  private async notifyIfOwed(
    fleetId: string,
    provider: ProviderId,
    periodStart: number,
    now: number,
  ): Promise<void> {
    const doc = await this.budgets.find(fleetId, provider);
    if (doc === null || doc.limitCents <= 0) return;

    const row = await this.usage.find(fleetId, provider, periodStart);
    if (row === null) return;

    const position = budgetPositionOf({
      limitCents: doc.limitCents,
      settledCents: row.settledCents,
      committedCents: row.committedCents,
      warnThreshold: doc.warnThreshold,
    });

    const owed = decideNotices({
      position,
      notice: { periodStart: row.periodStart, warnedAt: row.warnedAt, breachedAt: row.breachedAt },
      periodStart,
      warnThreshold: doc.warnThreshold,
    });
    if (owed.length === 0) return;

    const next = applyNotices(
      { periodStart: row.periodStart, warnedAt: row.warnedAt, breachedAt: row.breachedAt },
      owed,
      periodStart,
      now,
    );
    const before = await this.usage.latchNotices({
      fleetId,
      provider,
      periodStart,
      warnedAt: next.warnedAt,
      breachedAt: next.breachedAt,
    });

    // Only send what THIS caller latched. Two workers crossing the same
    // threshold both compute `owed`; the store's before-image is what tells
    // them apart, and the one that found a latch already set stays quiet.
    const zone = await this.zones.forFleet(fleetId);
    const window = periodWindow(doc.period, now, zone);

    for (const kind of owed) {
      const alreadySent = kind === 'warn' ? before.warnedAtBefore !== null : before.breachedAtBefore !== null;
      if (alreadySent) continue;
      const copy = noticeCopy({ provider, kind, position, periodResetLabel: window.resetLabel });
      try {
        await this.notifier.send({ fleetId, provider, kind, title: copy.title, body: copy.body });
      } catch (error: unknown) {
        // A failed send does not roll the latch back — see the doc comment.
        this.logger.warn(
          `budget ${kind} notice for ${provider} could not be delivered: ${String(error)}`,
        );
      }
    }
  }

  // ── plumbing ───────────────────────────────────────────────────────────────

  /**
   * Which providers this fleet holds a key for, where, and which were revoked.
   *
   * **The routing rule used to read `held-locally` and `held-in-cloud`
   * identically** — a key of either kind meant the key pays. That was wrong for
   * a cloud run and `DOS-key-vault` reversed it: a key in a Mac's Keychain is
   * not reachable from a Vercel Sandbox, and neither is a sealed one. Only
   * `held-in-cloud` is, which is why it needed a producer at all.
   *
   * The vault's answer is merged in here rather than being read separately by
   * `decideFunding`'s caller, so the state a client renders and the state the
   * funding rule decides on are the same value from the same read.
   */
  private async keyStatesFor(
    fleetId: string,
  ): Promise<{ states: Partial<Record<ProviderId, KeyStorageState>>; revoked: ProviderId[] }> {
    const states: Partial<Record<ProviderId, KeyStorageState>> = {};
    for (const doc of await this.budgets.listByFleet(fleetId)) {
      states[doc.provider] = doc.keyState;
    }
    const vault = await this.vault.reachabilityFor(fleetId);
    for (const provider of vault.held) {
      states[provider] = strongestKeyState(states[provider] ?? 'absent', 'held-in-cloud');
    }
    return { states, revoked: vault.revoked };
  }

  private async standingsFor(
    fleetId: string,
    requested: ProviderId[],
    now: number,
  ): Promise<ProviderStanding[]> {
    const zone = await this.zones.forFleet(fleetId);
    const configured = new Map((await this.budgets.listByFleet(fleetId)).map((b) => [b.provider, b]));

    // Deduplicated: a run naming the same provider twice must reserve once, and
    // a repeated id would otherwise produce two standings and two commitments.
    const unique = [...new Set(requested)];
    const periodStarts = new Map<ProviderId, number>();
    const windows = new Map<ProviderId, ReturnType<typeof periodWindow>>();
    for (const provider of unique) {
      const window = periodWindow(configured.get(provider)?.period ?? 'calendar-month', now, zone);
      windows.set(provider, window);
      periodStarts.set(provider, window.start);
    }

    const usageRows = await this.usage.listByFleetForPeriod(fleetId, periodStarts);
    const usageByProvider = new Map<ProviderId, UsageDoc>(usageRows.map((u) => [u.provider, u]));

    return unique.map((provider) => {
      const doc = configured.get(provider) ?? null;
      const used = usageByProvider.get(provider);
      const window = windows.get(provider)!;
      return {
        provider,
        budget:
          doc === null || doc.limitCents <= 0
            ? null
            : {
                provider,
                limitCents: doc.limitCents,
                period: doc.period,
                warnThreshold: doc.warnThreshold,
              },
        settledCents: used?.settledCents ?? 0,
        committedCents: used?.committedCents ?? 0,
        periodEnd: window.end,
        periodResetLabel: window.resetLabel,
      };
    });
  }
}

/** Exposed for the macOS/web clients that mask locally; kept here so one rule masks. */
export function maskFor(provider: ProviderId, key: string): string {
  return maskKey(key, providerDescriptor(provider).keyPrefix);
}

/** Used by the composer's cost card, which speaks dollars and stores cents. */
export function estimateHighCents(estimate: { highUsd: number }): Cents {
  return usdToCents(estimate.highUsd);
}
