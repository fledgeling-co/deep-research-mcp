import { Inject, Injectable } from '@nestjs/common';
import {
  CREDITS_GATE_REASON,
  creditPositionOf,
  creditsViewOf,
  decideFunding,
  isTopUpAmount,
  PAYMENTS_NOT_CONNECTED,
  type Cents,
  type CreditBalance,
  type CreditStanding,
  type CreditsView,
  type FundingDecision,
  type KeyStorageState,
  type ProviderId,
  type ProviderStanding,
  type RunExecution,
  type TopUpHandoff,
} from '@dossier/contract';
import type { CostBand } from '@dossier/contract';
import { ENTITLEMENTS, type Entitlements } from '../pairing/ports';
import { CREDIT_PAYMENTS, CREDIT_STORE, type CreditPayments, type CreditStore } from './ports';
import { LedgerService } from '../ledger/ledger.service';

/**
 * The credit balance: read it, gate it, spend it, and grant it.
 *
 * The service holds no rules. Where the gate's sentence comes from, what a
 * balance buys, which money pays for which provider — all of it is
 * `@dossier/contract` and all of it is mirrored in `packages/dossier-kit`, so
 * the Mac deciding locally and this service deciding for the cloud reach the
 * same verdict and print the same words. What is left here is reading the
 * world, writing atomically, and refusing.
 *
 * **The entitlement is not this service's question.** `DOS-auth-billing` owns
 * creating one and `DOS-pairing` declared the port; this reads that port and
 * nothing else. A second `isSubscribed` here would disagree with the first one
 * the first time a refund landed, and the disagreement would show up as credits
 * that spend for somebody the fleet screen calls unsubscribed.
 */
@Injectable()
export class CreditsService {
  constructor(
    @Inject(CREDIT_STORE) private readonly store: CreditStore,
    @Inject(CREDIT_PAYMENTS) private readonly payments: CreditPayments,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
    // A service rather than a port: the ledger's own rules — which period a row
    // belongs to, how a label is built — live in `LedgerService`, and reaching
    // past it to the store would put a second copy of them here.
    private readonly ledger: LedgerService,
  ) {}

  // ── read ───────────────────────────────────────────────────────────────────

  /**
   * What the Credits surface shows. One of two shapes, never both, never
   * neither.
   *
   * The mock draws the balance card and the gate card side by side because a
   * mock shows every state at once. A `$0.00` balance offered to somebody who
   * cannot have one is the disabled control the brief forbids in a different
   * hat, so the union is resolved here and the client renders what it is given.
   */
  async viewFor(fleetId: string): Promise<CreditsView> {
    const [entitlement, doc] = await Promise.all([
      this.entitlements.forFleet(fleetId),
      this.store.find(fleetId),
    ]);

    return creditsViewOf({
      entitled: entitlement.available,
      unavailableReason: entitlement.unavailableReason,
      ledger: {
        grantedCents: doc?.grantedCents ?? 0,
        settledCents: doc?.settledCents ?? 0,
        committedCents: doc?.committedCents ?? 0,
      },
    });
  }

  /** The position alone, for the funding decision and for the run composer. */
  async standingFor(fleetId: string): Promise<CreditStanding> {
    const [entitlement, doc] = await Promise.all([
      this.entitlements.forFleet(fleetId),
      this.store.find(fleetId),
    ]);

    return {
      entitled: entitlement.available,
      unavailableReason: entitlement.unavailableReason ?? CREDITS_GATE_REASON,
      balance: this.positionOf(doc),
    };
  }

  // ── the pre-spend decision ─────────────────────────────────────────────────

  /**
   * Which money pays for which provider, and whether the run fits at all.
   *
   * Delegates to `decideFunding`, which delegates the key-funded half to
   * `decideSpend` — so every budget rule merged in `DOS-keys-budgets` applies
   * unchanged and a breached budget still refuses. Credits never pay around a
   * ceiling the user set.
   */
  async decide(input: {
    fleetId: string;
    standings: ProviderStanding[];
    keyStates: Partial<Record<ProviderId, KeyStorageState>>;
    /** Providers whose vaulted key was revoked. A vault fact, not a location. */
    revoked?: ProviderId[];
    estimate: CostBand;
    requested: ProviderId[];
    execution?: RunExecution;
  }): Promise<FundingDecision> {
    const credits = await this.standingFor(input.fleetId);
    return decideFunding({
      standings: input.standings,
      keyStates: input.keyStates,
      revoked: input.revoked,
      credits,
      estimate: input.estimate,
      requested: input.requested,
      execution: input.execution,
    });
  }

  /**
   * Reserve credits for a run, at the estimate band's HIGH end.
   *
   * The same rule the budget uses, for the same reason: reserving the low end
   * and then overspending is the failure the whole feature exists to prevent.
   * It is also what makes the brief's third criterion true — a run whose credits
   * would run out cannot run out part-way, because the high end was taken
   * before the paid call.
   *
   * Returns false when the balance moved between the decision and the write.
   * The caller turns that into the same refusal any other shortfall produces,
   * carrying the same evidence, rather than into a bare conflict.
   */
  async commit(input: { fleetId: string; runId: string; cents: Cents }): Promise<boolean> {
    if (input.cents === 0) return true;
    const outcome = await this.store.commit(input);
    return outcome.outcome !== 'no-longer-fits';
  }

  /**
   * Reconcile a credit-funded run to actuals. Never refunds on failure.
   *
   * A settle for a run holding no credit commitment is logged and ignored
   * rather than silently subtracting a reservation that was never made, which
   * is how a balance goes negative (CP §5: a breadcrumb, not silence).
   */
  async settle(input: {
    fleetId: string;
    runId: string;
    actualCents: Cents;
  }): Promise<{ settled: boolean }> {
    const settled = await this.store.settle(input);
    // The caller logs the breadcrumb, because it is the one that knows which
    // providers the settle named and can say so in the message.
    return { settled: settled !== null };
  }

  // ── buying ─────────────────────────────────────────────────────────────────

  /**
   * Start a top-up. **Grants nothing.**
   *
   * Three refusals before a payment provider is even asked, and each one is
   * stated rather than returned as a status code the UI would have to caption:
   * an unentitled account (the gate), an amount no screen offered, and no
   * payment provider configured. Credits are added by `grantFromPayment` and by
   * nothing else.
   */
  async startTopUp(input: { fleetId: string; cents: Cents }): Promise<TopUpHandoff> {
    const entitlement = await this.entitlements.forFleet(input.fleetId);
    if (!entitlement.available) {
      const reason = entitlement.unavailableReason?.trim();
      return {
        ok: false,
        message: reason !== undefined && reason.length > 0 ? reason : CREDITS_GATE_REASON,
      };
    }

    // An arbitrary integer from a request body is a price no screen showed, and
    // a checkout for it is a charge the user did not agree to.
    if (!isTopUpAmount(input.cents)) {
      return { ok: false, message: 'That is not one of the offered top-up amounts.' };
    }

    const started = await this.payments.startTopUp({ fleetId: input.fleetId, cents: input.cents });
    if (!started.ok) return { ok: false, message: started.message || PAYMENTS_NOT_CONNECTED };
    return { ok: true, checkoutUrl: started.checkoutUrl, purchaseId: started.purchaseId };
  }

  /**
   * Apply a confirmed payment. **The only thing that raises a balance.**
   *
   * Reachable from a verified payment webhook and from nothing else — there is
   * no controller route that reaches it, which is what makes "a balance cannot
   * be minted without a payment" a property of the wiring rather than of a
   * check somebody could remove.
   *
   * Idempotent on `purchaseId` twice over: the store's conditional update
   * refuses a second grant, and the ledger row's insert-only upsert refuses a
   * second row. A webhook delivered four times therefore produces one grant and
   * one transaction, and the two cannot disagree because the second write is
   * skipped only when the first was.
   */
  async grantFromPayment(input: {
    fleetId: string;
    purchaseId: string;
    cents: Cents;
    at: number;
  }): Promise<{ applied: boolean; balance: CreditBalance }> {
    const outcome = await this.store.grant(input);

    if (outcome.outcome === 'granted') {
      // The row goes in with the money, not after it. A separate "now record
      // the purchase" step would open a window in which a balance rose with
      // nothing in the ledger saying why — which is the unlabelled movement
      // DOS-ledger exists to abolish, pointing the other way.
      await this.ledger.recordPurchase({
        fleetId: input.fleetId,
        purchaseId: input.purchaseId,
        amountCents: input.cents,
        state: 'settled',
        at: input.at,
      });
    }

    return {
      applied: outcome.outcome === 'granted',
      balance: this.positionOf(outcome.doc),
    };
  }

  // ── plumbing ───────────────────────────────────────────────────────────────

  private positionOf(
    doc: { grantedCents: Cents; settledCents: Cents; committedCents: Cents } | null,
  ): CreditBalance {
    return creditPositionOf({
      grantedCents: doc?.grantedCents ?? 0,
      settledCents: doc?.settledCents ?? 0,
      committedCents: doc?.committedCents ?? 0,
    });
  }
}
