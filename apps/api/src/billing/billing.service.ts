import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CLOUD_UNAVAILABLE_NOTE,
  accessUntil,
  isEntitledStatus,
  linkStateFrom,
  standingOf,
  mergeEntitlementRecord,
  purchaseOffer,
  reconcile,
  statusChip,
  statusOf,
  type BillingPlatform,
  type CloudAccess,
  type EntitlementRecord,
  type FleetLinkOutcome,
  type FleetLinkStanding,
  type FleetLinkState,
  type FleetDetachOutcome,
  type FleetReleaseOutcome,
  type FleetTenancy,
  type PlanId,
  type PurchaseOffer,
  type Reconciliation,
  type StatusChip,
} from '@dossier/contract';
import {
  CHECKOUT,
  ENTITLEMENT_STORE,
  FLEET_LINK_STORE,
  FLEET_TENANCY_STORE,
  PORTAL_SESSIONS,
  WEBHOOK_EVENT_LOG,
  type BillingEvent,
  type Checkout,
  type EntitlementDoc,
  type EntitlementStore,
  type FleetLinkStore,
  type FleetReleaseAuthorisation,
  type FleetTenancyStore,
  type PortalSessions,
  type WebhookEventLog,
} from './ports';

/** What `apply` did, so the controller can log a duplicate without calling it one. */
export type ApplyOutcome =
  | { kind: 'applied'; doc: EntitlementDoc }
  | { kind: 'duplicate' }
  | { kind: 'stale' };

/**
 * Where a subscription ended up when it was bound to a subject.
 *
 * A union rather than `EntitlementDoc | null`, because the two refusals mean
 * opposite things to the person holding the phone and a nullable document
 * cannot tell them apart. `already-owned` is somebody else's account and there
 * is nothing to be done; `held-elsewhere` is another device set with no account
 * yet, which signing in resolves. A caller that wants to say which cannot
 * accidentally not say it.
 */
export type EntitlementBinding =
  | { kind: 'bound'; doc?: EntitlementDoc }
  | { kind: 'already-owned'; doc: EntitlementDoc }
  | { kind: 'held-elsewhere' }
  | { kind: 'no-record' };

/**
 * What redeeming a client-submitted transaction did.
 *
 * Both cases carry the view, because both are a 200 and the paywall re-renders
 * from the server's answer either way — the difference is only whether it also
 * explains that the subscription is in use somewhere else.
 */
export type AppleRedemption =
  | { kind: 'redeemed'; view: EntitlementView }
  | { kind: 'held-elsewhere'; view: EntitlementView };

export type EntitlementView = {
  reconciliation: Reconciliation;
  offer: PurchaseOffer;
  chip: StatusChip;
};

function toRecord(doc: EntitlementDoc): EntitlementRecord & { sequence: number } {
  return {
    source: doc.source,
    sourceKey: doc.sourceKey,
    planId: doc.planId,
    currentPeriodEnd: doc.currentPeriodEnd,
    graceUntil: doc.graceUntil,
    revokedAt: doc.revokedAt,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
    sequence: doc.sequence,
  };
}

/**
 * Billing: two tills, one entitlement.
 *
 * Every decision worth arguing about is in `@dossier/contract` — which statuses
 * entitle, which record wins when both tills are live, whether a late delivery
 * may undo a refund, and whether a pricing surface may show a Subscribe button.
 * What is here is the part a pure function cannot do: reading the stores,
 * claiming an event id before acting on it, and resolving a fleet to the account
 * that bought for it.
 *
 * The rule that shapes the whole class: **one `apply` for both tills.** Stripe
 * and Apple differ in how they sign, how they name things and what they retry,
 * and all of that is finished by the time a `BillingEvent` exists. Two apply
 * paths would be two idempotency rules and two revocation rules, which is how
 * one till ends up quietly more permissive than the other.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(ENTITLEMENT_STORE) private readonly entitlements: EntitlementStore,
    @Inject(FLEET_LINK_STORE) private readonly links: FleetLinkStore,
    @Inject(FLEET_TENANCY_STORE) private readonly tenancies: FleetTenancyStore,
    @Inject(WEBHOOK_EVENT_LOG) private readonly events: WebhookEventLog,
    @Inject(CHECKOUT) private readonly checkout: Checkout,
    @Inject(PORTAL_SESSIONS) private readonly portal: PortalSessions,
  ) {}

  /**
   * Apply a verified notification.
   *
   * The order matters and is the reason this is not four lines. The event id is
   * claimed FIRST, so a redelivery cannot race the read-merge-write below and
   * produce two rows. Then the merge decides — in the contract, not here —
   * whether this delivery is newer than what is stored and what it does to a
   * refund. A `null` merge is a stale delivery: expected, logged at debug, and a
   * 200.
   */
  async apply(event: BillingEvent): Promise<ApplyOutcome> {
    const first = await this.events.claim(event.source, event.eventId);
    if (!first) return { kind: 'duplicate' };

    const stored = await this.entitlements.find(event.source, event.sourceKey);
    const merged = mergeEntitlementRecord({
      stored: stored === null ? null : toRecord(stored),
      incoming: {
        source: event.source,
        sourceKey: event.sourceKey,
        planId: event.planId,
        currentPeriodEnd: event.currentPeriodEnd,
        graceUntil: event.graceUntil,
        revokedAt: event.revokedAt,
        cancelAtPeriodEnd: event.cancelAtPeriodEnd,
        sequence: event.sequence,
      },
    });
    if (merged === null) return { kind: 'stale' };

    // The subject is never downgraded. A record that has found its account keeps
    // it even if a later notification arrives without the token — Apple omits
    // `appAccountToken` from some notification types, and treating that as
    // "unbind this subscription" would silently strip a paying user's access.
    const accountId = stored?.accountId ?? event.accountId;

    const doc = await this.entitlements.upsert({
      ...merged,
      accountId,
      fleetId: stored?.fleetId ?? null,
      // Carried, never invented. A notification arriving with an account token
      // for a record that was never adopted must not look adopted afterwards —
      // release inverts adoption, and this is the field that says which records
      // adoption actually moved.
      adoptedAt: stored?.adoptedAt ?? null,
      updatedAt: Date.now(),
    });
    return { kind: 'applied', doc };
  }

  /**
   * Bind an App Store purchase that had no account token to the fleet that made
   * it, so the phone is entitled immediately rather than after a sign-in that
   * the paywall never asked for.
   *
   * The order of the guards is the whole security property, and each refusal
   * exists for a different reason:
   *
   * **An account already owns it — never taken.** That is somebody's
   * subscription and re-binding it is the IDOR this flow is shaped to avoid.
   *
   * **A different fleet already holds it — refused, first fleet wins.** This is
   * the guard that was missing while this method had no production callers.
   * Without it the entitlement goes to whoever submitted the transaction most
   * recently, which is not really an attack scenario so much as a family: one
   * Apple ID across two device sets, each relaunch quietly taking cloud access
   * back from the other. `FleetLinkStore.link` already chose first-writer-wins
   * for exactly this shape, with exactly this reasoning.
   *
   * The refusal is NAMED rather than returned as a bare document, because the
   * paywall has to be able to say "sign in to move this" instead of showing a
   * dead end — and the way out is real: see `claimForAccount`.
   */
  async bindToFleet(
    source: BillingEvent['source'],
    sourceKey: string,
    fleetId: string,
  ): Promise<EntitlementBinding> {
    const stored = await this.entitlements.find(source, sourceKey);
    if (stored === null) return { kind: 'no-record' };
    if (stored.accountId !== null) return { kind: 'already-owned', doc: stored };
    if (stored.fleetId !== null && stored.fleetId !== fleetId) {
      this.logger.log('Refused an App Store binding: the subscription is held by another fleet');
      return { kind: 'held-elsewhere' };
    }
    if (stored.fleetId === fleetId) return { kind: 'bound', doc: stored };
    return { kind: 'bound', doc: await this.entitlements.upsert({ ...stored, fleetId, updatedAt: Date.now() }) };
  }

  /**
   * Give an unowned subscription to an account that presented Apple's signature
   * for it.
   *
   * This is the escape hatch that makes first-fleet-wins survivable, and it is
   * load-bearing rather than a nicety. `adoptFleetRecords` filters
   * `{fleetId, accountId: null}`, so it only ever reaches the records of the
   * fleet being linked — which means somebody who never signed in and then lost
   * or wiped the phone that made the purchase could otherwise never move it.
   * Signing in on the replacement adopts the replacement's records, and the old
   * record is not one of them.
   *
   * The trust model is the one adoption already uses — possession plus an
   * authenticated account — reaching a single record by its transaction instead
   * of a set by its fleet. A record an account already owns is still never
   * taken.
   */
  async claimForAccount(
    source: BillingEvent['source'],
    sourceKey: string,
    accountId: string,
  ): Promise<EntitlementBinding> {
    const stored = await this.entitlements.find(source, sourceKey);
    if (stored === null) return { kind: 'no-record' };
    if (stored.accountId !== null && stored.accountId !== accountId) {
      return { kind: 'already-owned', doc: stored };
    }
    if (stored.accountId === accountId) return { kind: 'bound', doc: stored };
    return {
      kind: 'bound',
      doc: await this.entitlements.upsert({ ...stored, accountId, updatedAt: Date.now() }),
    };
  }

  /**
   * Redeem a transaction the phone just bought.
   *
   * Takes an already-VERIFIED event, for the same reason `apply` does: the
   * controller owns the boundary and holds the verifier, so a `BillingEvent`
   * only exists downstream of a passed signature. Verifying here as well would
   * be a second place that decides whether money is real.
   *
   * **Every outcome that is not a verification failure returns the view with a
   * 200, including a duplicate and a stale delivery.** That is not laxity; it is
   * what makes the purchase recoverable. The client deliberately leaves the
   * StoreKit transaction unfinished until this call succeeds, so Apple
   * redelivers it after a dropped connection or a kill — and a resubmission that
   * 409'd would turn the one recoverable failure into a permanent one.
   */
  async redeemAppleTransaction(
    event: BillingEvent,
    fleetId: string,
    now: number,
  ): Promise<AppleRedemption> {
    await this.apply(event);

    // Where it lands. Apple's own token wins when it carried one; otherwise an
    // account already holding this fleet claims it, and only failing both does
    // it bind to the fleet itself.
    let binding: EntitlementBinding = { kind: 'bound' };
    if (event.accountId === null) {
      const accountId = await this.links.accountFor(fleetId);
      binding =
        accountId === null
          ? await this.bindToFleet(event.source, event.sourceKey, fleetId)
          : await this.claimForAccount(event.source, event.sourceKey, accountId);
    }

    const view = await this.viewForFleet(fleetId, 'app-store', now);
    return binding.kind === 'held-elsewhere' || binding.kind === 'already-owned'
      ? { kind: 'held-elsewhere', view }
      : { kind: 'redeemed', view };
  }

  /**
   * Link a fleet to an account, and adopt anything that fleet bought before it
   * had one.
   *
   * The store decides who owns the fleet, because that decision has to be atomic
   * and this method is not. What is decided here is what follows from it: on a
   * refusal, **`adoptFleetRecords` is not called at all.** It already refuses to
   * move a record bound elsewhere, so calling it would be harmless — but asking
   * a store to move subscriptions on behalf of an account that has just failed
   * to prove it owns the fleet is the shape a later refactor loosens.
   */
  async linkFleet(fleetId: string, accountId: string): Promise<FleetLinkOutcome> {
    const claim = await this.links.link(fleetId, accountId);
    if (claim === 'owned-elsewhere') {
      this.logger.log('Refused a fleet link: the fleet is already held by another account');
      return { kind: 'owned-elsewhere' };
    }

    const adopted = await this.entitlements.adoptFleetRecords(fleetId, accountId);
    if (adopted > 0) {
      this.logger.log(`Adopted ${adopted} entitlement record(s) into an account`);
    }
    return { kind: claim, adopted };
  }

  /**
   * Give a fleet up. **Only the account holding it can, and that is the point.**
   *
   * The mirror of `linkFleet`, and it inherits the same division of labour: the
   * store decides who owns the fleet, because that decision has to be atomic and
   * this method is not. What is decided here is the order of the two writes.
   *
   * The link row goes FIRST. If the record release then fails, the fleet is
   * detached and the subscription is still on the account — the account can
   * attach again and re-adopt, so the state is recoverable. The reverse order
   * fails toward a holder whose subscription silently left while they still held
   * the fleet, which is not.
   *
   * On a refusal, `releaseFleetRecords` is not called at all — the same rule
   * `linkFleet` states for `adoptFleetRecords`. It would refuse on its own
   * filter, but asking a store to move subscriptions for an account that has
   * just failed to prove it holds the fleet is the shape a later refactor
   * loosens.
   */
  async releaseFleet(fleetId: string, accountId: string): Promise<FleetReleaseOutcome> {
    const ended = await this.endTenancy(fleetId, { kind: 'holder', accountId });
    if (ended === null) return { kind: 'not-linked' };
    if (ended.claim === 'owned-elsewhere') {
      this.logger.log('Refused a fleet release: the fleet is held by another account');
      return { kind: 'owned-elsewhere' };
    }
    return { kind: 'released', restored: ended.restored };
  }

  /**
   * The detach a user cannot do for themselves. **Same writer, different
   * authorisation.**
   *
   * The case it exists for is the one `releaseFleet` cannot reach: the holding
   * account is gone, so nobody who could prove they hold the fleet is available
   * to release it, and `owned-elsewhere` is permanent from the user's side.
   *
   * It routes through the same `endTenancy` as the holder path and differs only
   * in what it passes in and what it projects out. That is the constraint rather
   * than tidiness: two writers to one link row is what
   * `DOS-fleet-account-link` removed, and the second writer here would be the
   * one with no holder check at all — the one a later refactor would generalise.
   *
   * It does NOT write the audit row. `AdminService` does, beside its own
   * authorisation, per `spec-DOS-admin` §9: an audit row written down here would
   * be written for the holder's own release too, where there is no actor to name.
   */
  async detachFleet(fleetId: string, actor: string): Promise<FleetDetachOutcome> {
    const ended = await this.endTenancy(fleetId, { kind: 'admin' }, actor);
    // Unreachable under `admin` authorisation — there is no claimant to refuse —
    // but narrowing rather than asserting keeps that a property of the types.
    if (ended === null || ended.claim === 'owned-elsewhere') return { kind: 'not-linked' };

    const stranded = await this.entitlements.countUnstampedRecords(fleetId, ended.accountId);
    if (stranded > 0) {
      this.logger.log(
        `Detached a fleet leaving ${stranded} record(s) written before adoption was stamped`,
      );
    }
    return {
      kind: 'detached',
      formerAccountId: ended.accountId,
      restored: ended.restored,
      stranded,
    };
  }

  /**
   * End a tenancy: delete the link row, record what it was, move the records
   * back. One implementation, two authorisations.
   *
   * **The order is the decision.** The link row goes FIRST. If a later step
   * fails, the fleet is detached and the subscription is still on the account —
   * the account can attach again and re-adopt, so the state is recoverable. The
   * reverse order fails toward a holder whose subscription silently left while
   * they still held the fleet, which is not.
   *
   * The tenancy is written before the records move, because the tenancy really
   * ended the moment the row was deleted and a failure after that point must not
   * lose the evidence of it. Like the audit write it is fired and caught rather
   * than awaited into the caller's failure (CP §6.8): a history hiccup must not
   * leave a stranded user still stranded. The two records of a forced detach
   * live in two collections written by two independent calls, so losing the
   * evidence needs both to fail.
   *
   * On a refusal nothing else runs at all — the same rule `linkFleet` states for
   * `adoptFleetRecords`. `releaseFleetRecords` would refuse on its own filter,
   * but asking a store to move subscriptions for a caller who has just failed to
   * prove anything is the shape a later refactor loosens.
   */
  private async endTenancy(
    fleetId: string,
    by: FleetReleaseAuthorisation,
    actor: string | null = null,
  ): Promise<{ claim: 'released'; accountId: string; restored: number } | { claim: 'owned-elsewhere' } | null> {
    const result = await this.links.release(fleetId, by);
    if (result.claim === 'not-linked') return null;
    if (result.claim === 'owned-elsewhere') return { claim: 'owned-elsewhere' };

    this.recordTenancy({
      fleetId,
      accountId: result.accountId,
      linkedAt: result.linkedAt,
      releasedAt: Date.now(),
      endedBy: by.kind,
      actor,
    });

    const restored = await this.entitlements.releaseFleetRecords(fleetId, result.accountId);
    if (restored > 0) {
      this.logger.log(`Returned ${restored} adopted entitlement record(s) to a fleet`);
    }
    return { claim: 'released', accountId: result.accountId, restored };
  }

  /**
   * `void` marks the fire-and-forget as intentional (CP §1: no floating
   * promises), and the `.catch` logs the shape without the account id.
   */
  private recordTenancy(tenancy: FleetTenancy): void {
    void this.tenancies.record(tenancy).catch((error: unknown) => {
      this.logger.error(
        `Tenancy history write failed for a fleet released by ${tenancy.endedBy}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    });
  }

  /**
   * Where a fleet stands relative to an account, without writing anything.
   *
   * The page has to render before the user presses anything, and rendering must
   * not attach a fleet as a side effect of being looked at. Shares
   * `linkStateFrom` with the store so "may I link" and "what does the page say"
   * cannot become two answers.
   */
  async linkStateFor(fleetId: string, accountId: string): Promise<FleetLinkState> {
    return linkStateFrom(await this.links.accountFor(fleetId), accountId);
  }

  /**
   * The same read, plus the date the caller is entitled to.
   *
   * `standingOf` decides what crosses, not this method and not the controller:
   * `linkedAt` rides only on `linked`, so a fleet somebody else holds cannot be
   * dated to the claimant asking about it. That is a disclosure boundary rather
   * than a preference — the state is documented as a relation and never an
   * identifier because naming the other account would hand one user's account
   * id to another user's browser, and a date is the same disclosure in a
   * different field: it says when a stranger claimed those machines.
   *
   * The union has no field to populate on the refusing cases, so there is no
   * branch here to get wrong.
   */
  async standingFor(fleetId: string, accountId: string): Promise<FleetLinkStanding> {
    return standingOf(await this.links.holderOf(fleetId), accountId);
  }

  /** Every record that could entitle this fleet: its account's, plus its own. */
  private async recordsForFleet(fleetId: string): Promise<EntitlementRecord[]> {
    const accountId = await this.links.accountFor(fleetId);
    const own = await this.entitlements.listForFleet(fleetId);
    const account = accountId === null ? [] : await this.entitlements.listForAccount(accountId);

    // De-duplicated by the till's own key: an adopted record is returned by both
    // reads, and counting it twice would put a phantom entry in `alsoActive` and
    // tell a user they are paying twice when they are not.
    const seen = new Set<string>();
    const records: EntitlementRecord[] = [];
    for (const doc of [...account, ...own]) {
      const key = `${doc.source}:${doc.sourceKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(toRecord(doc));
    }
    return records;
  }

  /**
   * What `apps/api`'s `Entitlements` port answers with.
   *
   * A fleet with no link and no purchase of its own is the free tier, and it
   * gets the reason stated rather than a blank — which is what `NoEntitlements`
   * did before this module existed, so no surface changes shape when it lands.
   */
  async cloudAccessForFleet(fleetId: string, now: number): Promise<CloudAccess> {
    const records = await this.recordsForFleet(fleetId);
    if (records.length === 0) {
      return { available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE };
    }
    return reconcile(records, now).cloud;
  }

  async viewForFleet(
    fleetId: string,
    platform: BillingPlatform,
    now: number,
  ): Promise<EntitlementView> {
    return this.viewOf(await this.recordsForFleet(fleetId), platform, now);
  }

  async viewForAccount(
    accountId: string,
    platform: BillingPlatform,
    now: number,
  ): Promise<EntitlementView> {
    const docs = await this.entitlements.listForAccount(accountId);
    return this.viewOf(docs.map(toRecord), platform, now);
  }

  private viewOf(
    records: EntitlementRecord[],
    platform: BillingPlatform,
    now: number,
  ): EntitlementView {
    const reconciliation = reconcile(records, now);
    return {
      reconciliation,
      offer: purchaseOffer(reconciliation, platform),
      chip: statusChip(reconciliation.entitlement),
    };
  }

  /**
   * Start a web purchase — and refuse to start one for someone already entitled.
   *
   * `purchaseOffer` already makes a Subscribe button unrenderable for an
   * entitled user, but a checkout endpoint is reachable by POST regardless of
   * what the UI drew (CP §3). The same rule therefore holds at the server: no
   * session is created for a caller whose reconciliation already entitles them,
   * whichever till it came from. That is what "never sells the same entitlement
   * twice" means once you take the button away.
   */
  async startCheckout(input: {
    accountId: string;
    planId: PlanId;
    returnUrl: string;
    now: number;
  }): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    const view = await this.viewForAccount(input.accountId, 'web', input.now);
    if (view.offer.kind !== 'offer') {
      return { ok: false, reason: view.offer.note };
    }
    const session = await this.checkout.create({
      accountId: input.accountId,
      planId: input.planId,
      returnUrl: input.returnUrl,
    });
    return { ok: true, url: session.url };
  }

  /**
   * Open the billing portal for a subscription bought on the web.
   *
   * The mirror image of `startCheckout`, and it refuses in the mirror-image
   * cases: that one will not sell to the entitled, this one will not manage for
   * the unentitled. Both answer a refusal as `ok: false` rather than an error,
   * because the caller is a UI with a screen for it (matching `POST /v1/runs`).
   *
   * **An Apple-sourced entitlement is refused rather than redirected.** Stripe's
   * portal cannot cancel an App Store subscription, and sending someone there to
   * find their subscription missing is worse than saying where it lives. The
   * refusal carries `manage-elsewhere`'s own note, which is that sentence.
   *
   * The subscription id comes from the stored record, never from the caller.
   */
  async startPortal(input: {
    accountId: string;
    returnUrl: string;
    now: number;
  }): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    const view = await this.viewForAccount(input.accountId, 'web', input.now);
    if (view.offer.kind === 'offer') {
      return { ok: false, reason: 'There is no subscription on this account to manage.' };
    }
    if (view.offer.manageAt !== 'stripe-portal') {
      return { ok: false, reason: view.offer.note };
    }

    // `Entitlement` deliberately carries no `sourceKey` — it is what a UI may
    // render, and a subscription id is not that. So the doc backing it is found
    // the way `reconcile` found it: among this account's Stripe records, the
    // entitling one whose access runs longest. When `manageAt` is
    // `stripe-portal` the record reconcile picked IS Stripe-sourced, so ranking
    // the Stripe subset the same way lands on the same row.
    const docs = await this.entitlements.listForAccount(input.accountId);
    const live = docs
      .filter((doc) => doc.source === 'stripe' && isEntitledStatus(statusOf(toRecord(doc), input.now)))
      .sort((left, right) => accessUntil(toRecord(right)) - accessUntil(toRecord(left)));

    const subscription = live[0];
    if (subscription === undefined) {
      return { ok: false, reason: 'There is no subscription on this account to manage.' };
    }

    const session = await this.portal.create({
      subscriptionId: subscription.sourceKey,
      returnUrl: input.returnUrl,
    });
    return { ok: true, url: session.url };
  }
}
