/**
 * The entitlement: one thing, sold through two tills that cannot see each other.
 *
 * Apple requires StoreKit for a digital subscription consumed in its app, and
 * Stripe is the only sane till on the web, so the same product is sold twice —
 * at two different prices, on two different clocks, with two different refund
 * mechanisms. APPS-00 § Commercial model requires that these reconcile to **one
 * entitlement** and that the app never sells the same entitlement twice.
 *
 * Three decisions carry the whole file.
 *
 * **The subject is the ACCOUNT.** Not the device, not the fleet. A device is
 * something you pair; an account is something you buy with. Keying entitlement
 * on the fleet would make "subscribe on the iPhone, use it on the web" false by
 * construction, which is the brief's first acceptance criterion.
 *
 * **Status is derived, never stored.** A persisted `active` is a lie the moment
 * the clock passes it, and the failure mode is granting cloud runs to a
 * subscription that ended last week.
 *
 * **`purchaseOffer` cannot offer a plan to someone who already holds one.** The
 * plans live inside one case of a union that an entitled caller never reaches,
 * so "never sell the same entitlement twice" is a property of the type rather
 * than a rule a caller has to remember. This is the same discipline that gives
 * `MeterStyle` no red case.
 *
 * Money is imported from `./budget` and never restated — `Cents`, `formatMoney`.
 * Two money types in one product is the drift CP §6.10 exists to prevent, and
 * this repo already has a duplicate-key reproduction from two device tables.
 */

import { z } from 'zod';
import { centsSchema, formatMoney, type Cents } from './budget';

// ── the catalogue ────────────────────────────────────────────────────────────

export const PLAN_IDS = ['monthly', 'quarterly', 'annual'] as const;
export const planSchema = z.enum(PLAN_IDS);
export type PlanId = z.infer<typeof planSchema>;

/**
 * Which till a price is quoted at. Not "which device" — an iPad and an iPhone
 * buy at the same App Store price, and a Mac browser and a phone browser buy at
 * the same web price.
 */
export const BILLING_PLATFORMS = ['web', 'app-store'] as const;
export const billingPlatformSchema = z.enum(BILLING_PLATFORMS);
export type BillingPlatform = z.infer<typeof billingPlatformSchema>;

export type PlanDescriptor = {
  id: PlanId;
  /** `Monthly`, as both mocks write it. */
  label: string;
  months: number;
  /** The Stripe price. */
  webCents: Cents;
  /**
   * The StoreKit price, carrying Apple's cut.
   *
   * A separate number rather than `webCents * 1.15`, because App Store price
   * points are a rounded ladder rather than a continuum and the mock already
   * shows a plan that does not land on exactly +15% (quarterly, at 14.85%).
   * Computing it would make the catalogue disagree with the mock, and the mock
   * is authoritative on behaviour.
   */
  appStoreCents: Cents;
};

/**
 * Prices verbatim from the two mocks — `dossier-web-mock.html`'s `/pricing`
 * card and `dossier-ios-mock.html`'s paywall.
 *
 * Quarterly is `$37.90` there, not the `$37.95` an exact +15% gives. It ships as
 * drawn; `appStoreUplift` reports what each plan actually carries rather than
 * asserting a constant that one plan would fail.
 */
export const PLANS: readonly PlanDescriptor[] = [
  { id: 'monthly', label: 'Monthly', months: 1, webCents: 1200, appStoreCents: 1380 },
  { id: 'quarterly', label: 'Quarterly', months: 3, webCents: 3300, appStoreCents: 3790 },
  { id: 'annual', label: 'Annual', months: 12, webCents: 12000, appStoreCents: 13800 },
];

export function planDescriptor(id: PlanId): PlanDescriptor {
  const found = PLANS.find((plan) => plan.id === id);
  // Unreachable while `PlanId` is the enum over `PLANS`; the throw is what keeps
  // the return type non-nullable at every call site rather than pushing a `?.`
  // into every consumer.
  if (found === undefined) throw new Error(`Unknown plan: ${id}`);
  return found;
}

export function priceCents(id: PlanId, platform: BillingPlatform): Cents {
  const plan = planDescriptor(id);
  return platform === 'app-store' ? plan.appStoreCents : plan.webCents;
}

/** `$12.00`, `$13.80`. A subscription price is a fact, never a band. */
export function formatPlanPrice(id: PlanId, platform: BillingPlatform): string {
  return formatMoney(priceCents(id, platform), 'exact');
}

/** What the App Store price actually carries over the web price, as a fraction. */
export function appStoreUplift(id: PlanId): number {
  const plan = planDescriptor(id);
  return (plan.appStoreCents - plan.webCents) / plan.webCents;
}

/**
 * The other till's price, disclosed — in both directions, as both mocks do.
 *
 * The web card reads `$13.80 on the App Store`; the phone's reads
 * `$12 on the web. The difference is Apple's cut.` The asymmetry in formatting
 * is the mocks' own: the web quotes an exact figure because a buyer is comparing
 * two numbers, and the phone rounds because it is explaining a difference. Both
 * are copied rather than reasoned into a single rule.
 *
 * The mocks draw this on the featured card only. It is available for every plan
 * because the disclosure requirement is per price, not per card; where it is
 * rendered is the client's call.
 */
export function crossPlatformNote(id: PlanId, platform: BillingPlatform): string {
  const plan = planDescriptor(id);
  return platform === 'app-store'
    ? `${formatMoney(plan.webCents, 'compact')} on the web. The difference is Apple's cut.`
    : `${formatMoney(plan.appStoreCents, 'exact')} on the App Store`;
}

// ── the copy, stated once ────────────────────────────────────────────────────

/**
 * Why cloud cannot take work. Rendered on the fleet row, the dispatch refusal
 * and the phone's paywall, so it is one constant for the same reason
 * `LEDGER_BASIS_NOTE` is: a user who checks two clients must not read two
 * claims.
 *
 * It deliberately does not distinguish "never subscribed" from "lapsed". The
 * mocks draw one sentence, and the second half of it — *your own Macs stay
 * free* — is the part that matters in both cases.
 */
export const CLOUD_UNAVAILABLE_NOTE = 'Cloud runs need a subscription. Your own Macs stay free.';

/** The web pricing card's footnote, verbatim. */
export const FREE_TIER_NOTE =
  'Priced to cover sandbox cost, not to profit. Running on your own Mac stays free, for ever — as does pointing the apps at your own deployment.';

/** The phone paywall's footnote, verbatim — the promise this file implements. */
export const ONE_ENTITLEMENT_NOTE =
  'One subscription entitles you on iPhone, iPad, Mac and the web — bought once, wherever you buy it.';

// ── what a till told us ──────────────────────────────────────────────────────

export const ENTITLEMENT_SOURCES = ['stripe', 'apple'] as const;
export const entitlementSourceSchema = z.enum(ENTITLEMENT_SOURCES);
export type EntitlementSource = z.infer<typeof entitlementSourceSchema>;

export const entitlementRecordSchema = z
  .object({
    source: entitlementSourceSchema,
    /**
     * The till's own identifier for this subscription — Stripe's
     * `sub_...`, Apple's `originalTransactionId`. Unique per source, and the
     * key a retried webhook upserts on, so a redelivery updates one row instead
     * of inserting a second.
     */
    sourceKey: z.string().min(1).max(128),
    planId: planSchema,
    /**
     * Epoch ms. Access runs UP TO this instant and not through it — the moment
     * a period ends it has ended, which is the boundary a renewal is expected to
     * have already moved.
     */
    currentPeriodEnd: z.number().int(),
    /**
     * Set while the till is retrying a failed payment — Stripe `past_due`,
     * Apple's `gracePeriodExpiresDate`. Null when there is no retry in flight.
     *
     * Grace is entitled. Both tills retry for days before giving up, and cutting
     * cloud access at the instant a card bounces refuses runs to people whose
     * bank is merely slow.
     */
    graceUntil: z.number().int().nullable(),
    /**
     * A refund, a chargeback, or Apple's `REVOKE`. Terminal.
     *
     * Its PRESENCE is the fact; the value records when. A refund inside a paid
     * period removes access immediately, so this is checked before the clock is
     * — and no later notification un-revokes a record, because a genuine
     * resubscription writes a new one.
     */
    revokedAt: z.number().int().nullable(),
    /** The user cancelled; access runs to the end of the period they paid for. */
    cancelAtPeriodEnd: z.boolean(),
  })
  .strict();
export type EntitlementRecord = z.infer<typeof entitlementRecordSchema>;

// ── status ───────────────────────────────────────────────────────────────────

export const ENTITLEMENT_STATUSES = ['active', 'grace', 'lapsed', 'revoked'] as const;
export const entitlementStatusSchema = z.enum(ENTITLEMENT_STATUSES);
export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>;

export function statusOf(record: EntitlementRecord, now: number): EntitlementStatus {
  if (record.revokedAt !== null) return 'revoked';
  if (now < record.currentPeriodEnd) return 'active';
  if (record.graceUntil !== null && now < record.graceUntil) return 'grace';
  return 'lapsed';
}

/** The one place that decides which statuses buy cloud runs. */
export function isEntitledStatus(status: EntitlementStatus): boolean {
  return status === 'active' || status === 'grace';
}

/**
 * The last instant this record could still entitle, ignoring revocation.
 *
 * `graceUntil` can only extend a period, never shorten it, so the max is taken
 * rather than assuming the till sends them in order.
 */
export function accessUntil(record: EntitlementRecord): number {
  return Math.max(record.currentPeriodEnd, record.graceUntil ?? 0);
}

// ── the reconciled answer ────────────────────────────────────────────────────

export type Entitlement = {
  planId: PlanId;
  source: EntitlementSource;
  /** Only ever `active` or `grace` — an `Entitlement` that does not entitle is not one. */
  status: Extract<EntitlementStatus, 'active' | 'grace'>;
  /** When access runs out if nothing renews. */
  until: number;
  cancelAtPeriodEnd: boolean;
};

/**
 * What `apps/api`'s `Entitlements` port answers with, and what the fleet's cloud
 * row is built from. Defined here so the API's `CloudEntitlement` can alias it
 * rather than restate it.
 */
export type CloudAccess = {
  available: boolean;
  /** Why it cannot take work, when it cannot. Stated, never blank. */
  unavailableReason: string | null;
};

export type Reconciliation = {
  /** Null when nothing entitles. */
  entitlement: Entitlement | null;
  /**
   * Every OTHER record entitling right now.
   *
   * Carried rather than discarded because a user who double-subscribed is
   * paying twice and has a right to be told so — silently ignoring the loser
   * would hide real money from the person spending it.
   */
  alsoActive: Entitlement[];
  cloud: CloudAccess;
};

function toEntitlement(record: EntitlementRecord, status: EntitlementStatus): Entitlement {
  return {
    planId: record.planId,
    source: record.source,
    // `reconcile` only ever passes an entitling status; the cast is narrowing a
    // union the caller has already checked, not asserting over untrusted input.
    status: status === 'grace' ? 'grace' : 'active',
    until: accessUntil(record),
    cancelAtPeriodEnd: record.cancelAtPeriodEnd,
  };
}

/**
 * Two tills, one answer.
 *
 * **The winner is the record whose access runs latest, and Apple on a tie.**
 *
 * The rule is about who can be refunded, not about who is senior. Both sources
 * can be revoked, but only one of them can be revoked by a third party without
 * asking us first — Apple refunds through its own support channel and tells us
 * afterwards. Picking the latest expiry means a user who bought on both tills
 * keeps the access they actually paid for until the last day either receipt
 * covers, which is the only rule that never takes away something already bought.
 *
 * The Apple tie-break exists so the rule is total. Two records expiring in the
 * same millisecond is not exotic — a user subscribing on both tills in one
 * sitting produces exactly that — and a reconciliation that depends on array
 * order is not a function.
 */
export function reconcile(records: readonly EntitlementRecord[], now: number): Reconciliation {
  const entitling = records
    .map((record) => ({ record, status: statusOf(record, now) }))
    .filter((pair) => isEntitledStatus(pair.status));

  if (entitling.length === 0) {
    return {
      entitlement: null,
      alsoActive: [],
      cloud: { available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE },
    };
  }

  const ranked = [...entitling].sort((left, right) => {
    const byExpiry = accessUntil(right.record) - accessUntil(left.record);
    if (byExpiry !== 0) return byExpiry;
    if (left.record.source === right.record.source) return 0;
    return left.record.source === 'apple' ? -1 : 1;
  });

  const [winner, ...rest] = ranked;
  // `entitling.length > 0` is checked above, so `ranked` is non-empty.
  if (winner === undefined) throw new Error('unreachable: ranked is non-empty');

  return {
    entitlement: toEntitlement(winner.record, winner.status),
    alsoActive: rest.map((pair) => toEntitlement(pair.record, pair.status)),
    cloud: { available: true, unavailableReason: null },
  };
}

// ── applying what a till just told us ────────────────────────────────────────

/**
 * Fold an incoming notification into what is already stored for that
 * subscription.
 *
 * Two rules, and both of them are bugs waiting to happen if they live in a
 * service rather than here.
 *
 * **A stale delivery changes nothing.** Both tills retry, and both can deliver
 * out of order — a `DID_RENEW` arriving after the `REFUND` that followed it
 * would otherwise restore access to a refunded subscription. `sequence` is the
 * till's own ordering clock (Stripe's `event.created`, Apple's `signedDate`).
 *
 * **Revocation is terminal for the PERIOD it revoked, not for ever.** The
 * obvious rule — once `revokedAt` is set it can never be cleared — is wrong on
 * Apple, because `originalTransactionId` is stable across a resubscription: a
 * user who is refunded and then buys again arrives on the same key, and a
 * permanently-revoked record would refuse cloud runs to someone who has just
 * paid. So a refund sticks while the period it applies to is the current one,
 * and an event carrying a LATER period end is a new purchase that starts clean.
 *
 * `null` means "ignore this event", which the caller reports rather than
 * treating as a failure — a duplicate is the expected case, not an error.
 */
export function mergeEntitlementRecord(input: {
  stored: (EntitlementRecord & { sequence: number }) | null;
  incoming: EntitlementRecord & { sequence: number };
}): (EntitlementRecord & { sequence: number }) | null {
  const { stored, incoming } = input;
  if (stored === null) return incoming;
  if (incoming.sequence <= stored.sequence) return null;
  if (stored.source !== incoming.source || stored.sourceKey !== incoming.sourceKey) {
    // Two different subscriptions cannot merge into one row. Reaching this means
    // the caller looked the stored record up by the wrong key.
    throw new Error('mergeEntitlementRecord: records describe different subscriptions');
  }

  const startsANewPeriod = incoming.currentPeriodEnd > stored.currentPeriodEnd;
  return {
    ...incoming,
    revokedAt: startsANewPeriod ? incoming.revokedAt : (stored.revokedAt ?? incoming.revokedAt),
  };
}

// ── what a pricing surface may show ──────────────────────────────────────────
/** Where a subscription is cancelled or changed. Never both. */
export const MANAGE_TARGETS = ['stripe-portal', 'app-store-settings'] as const;
export const manageTargetSchema = z.enum(MANAGE_TARGETS);
export type ManageTarget = z.infer<typeof manageTargetSchema>;

export function manageTargetFor(source: EntitlementSource): ManageTarget {
  return source === 'apple' ? 'app-store-settings' : 'stripe-portal';
}

export const planOfferSchema = z.object({
  planId: planSchema,
  label: z.string().max(40),
  priceCents: centsSchema,
  /** Pre-formatted so two clients cannot format one price two ways. */
  price: z.string().max(20),
  crossPlatformNote: z.string().max(120),
});
export type PlanOffer = z.infer<typeof planOfferSchema>;

/**
 * What a pricing surface is allowed to render.
 *
 * **Only `offer` carries plans.** An entitled caller cannot reach a plan list,
 * so a Subscribe button cannot be rendered for someone who already holds the
 * entitlement — the brief's "must never be sold the same entitlement twice",
 * enforced by the compiler rather than by a reviewer noticing.
 *
 * `manage-elsewhere` is the case the two-till problem actually needs: a user
 * entitled through Apple opening the web pricing page is shown their status and
 * pointed at the App Store, because Stripe cannot cancel an Apple subscription
 * and charging them again would be the second sale.
 */
export type PurchaseOffer =
  | { kind: 'offer'; plans: PlanOffer[]; freeTierNote: string }
  | { kind: 'entitled'; entitlement: Entitlement; manageAt: ManageTarget; note: string }
  | { kind: 'manage-elsewhere'; entitlement: Entitlement; manageAt: ManageTarget; note: string };

function platformOf(source: EntitlementSource): BillingPlatform {
  return source === 'apple' ? 'app-store' : 'web';
}

export function purchaseOffer(
  reconciliation: Reconciliation,
  platform: BillingPlatform,
): PurchaseOffer {
  const held = reconciliation.entitlement;
  if (held === null) {
    return {
      kind: 'offer',
      plans: PLANS.map((plan) => ({
        planId: plan.id,
        label: plan.label,
        priceCents: priceCents(plan.id, platform),
        price: formatPlanPrice(plan.id, platform),
        crossPlatformNote: crossPlatformNote(plan.id, platform),
      })),
      freeTierNote: platform === 'app-store' ? ONE_ENTITLEMENT_NOTE : FREE_TIER_NOTE,
    };
  }

  const manageAt = manageTargetFor(held.source);
  const boughtHere = platformOf(held.source) === platform;
  return {
    kind: boughtHere ? 'entitled' : 'manage-elsewhere',
    entitlement: held,
    manageAt,
    note: boughtHere ? ONE_ENTITLEMENT_NOTE : manageElsewhereNote(manageAt),
  };
}

function manageElsewhereNote(target: ManageTarget): string {
  switch (target) {
    case 'app-store-settings':
      return 'Subscribed on the App Store. Manage it in your Apple account settings — it already covers this device.';
    case 'stripe-portal':
      return 'Subscribed on the web. Manage it in your Dossier account — it already covers this device.';
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

// ── the chip every client's nav renders ──────────────────────────────────────

/**
 * Two tones, and there is deliberately no `info` case.
 *
 * DESIGN.md §2: `--info` marks provenance and never run status — and never, by
 * the same argument, account status. The web mock draws `Subscribed · monthly`
 * as `chip-ok` and `No subscription` as a plain chip; nothing here can produce a
 * third thing.
 */
export const statusChipToneSchema = z.enum(['ok', 'neutral']);
export type StatusChipTone = z.infer<typeof statusChipToneSchema>;

export const statusChipSchema = z.object({
  text: z.string().max(40),
  tone: statusChipToneSchema,
});
export type StatusChip = z.infer<typeof statusChipSchema>;

/** `Subscribed · monthly` / `No subscription`, exactly as the web mock writes them. */
export function statusChip(entitlement: Entitlement | null): StatusChip {
  if (entitlement === null) return { text: 'No subscription', tone: 'neutral' };
  return { text: `Subscribed · ${planDescriptor(entitlement.planId).id}`, tone: 'ok' };
}

// ── the account ↔ fleet link ─────────────────────────────────────────────────

/**
 * Where a fleet stands relative to the account asking about it.
 *
 * `apps/api` owns the row; three surfaces render this — the web `/claim` panel,
 * the API's own responses and the Mac's settings model — so the vocabulary is
 * defined once here, beside the entitlement rules it decides. `recordsForFleet`
 * reads `accountFor(fleetId)`, which makes this link the thing that turns a
 * subscription into cloud access for a set of machines.
 *
 * **A relation, never an identifier.** `owned-elsewhere` says that some other
 * account holds this fleet and deliberately does not say which: the UI has to
 * render "these machines belong to another account" and has no use for the id,
 * while returning it would hand one user's account id to another user's browser.
 */
export const fleetLinkStateSchema = z.enum(['unlinked', 'linked', 'owned-elsewhere']);
export type FleetLinkState = z.infer<typeof fleetLinkStateSchema>;

/**
 * The stated reason a link was refused.
 *
 * A constant for the same reason `CLOUD_UNAVAILABLE_NOTE` is one: a user who
 * checks two clients must not read two claims. It says what is true and what to
 * do, and it does not accuse — the ordinary way to reach it is a machine paired
 * to a fleet somebody else already attached, not an attack.
 */
export const FLEET_LINK_TAKEN_NOTE =
  'These machines are already attached to another account. A fleet belongs to one account, so they cannot move here on their own.';

/**
 * What a link attempt did.
 *
 * **`owned-elsewhere` carries no `adopted` count, and that is the point.** It is
 * the `PurchaseOffer` discipline again: the case that did not do the thing does
 * not carry the thing's result. `{ kind: 'owned-elsewhere', adopted: 0 }` reads
 * to a hurried caller as "linked, nothing to adopt", and a caller that reaches
 * for `adopted` without narrowing the union does not compile.
 *
 * `linked` and `already-linked` are kept apart because the copy differs — one is
 * "your machines are attached now", the other is "they already were" — and a
 * caller that genuinely does not care can project both through `stateOfOutcome`.
 *
 * `.strict()` on each member so the runtime shape matches the type: zod strips
 * unknown keys by default, which would quietly accept a smuggled
 * `{ kind: 'owned-elsewhere', adopted: 0 }` off the wire and hand back the very
 * value the union exists to make unrepresentable.
 */
export const fleetLinkOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linked'), adopted: z.number().int().min(0) }).strict(),
  z.object({ kind: z.literal('already-linked'), adopted: z.number().int().min(0) }).strict(),
  z.object({ kind: z.literal('owned-elsewhere') }).strict(),
]);
export type FleetLinkOutcome = z.infer<typeof fleetLinkOutcomeSchema>;

/**
 * What a store's claim did, without the adoption count the service adds.
 *
 * Named rather than inlined so the port signature reads as what it is, and
 * derived from the outcome rather than declared beside it so the two can never
 * drift into three cases and two.
 */
export type FleetLinkClaim = FleetLinkOutcome['kind'];

/**
 * The decision, given whoever currently holds the fleet.
 *
 * First writer wins. The store calls this with the row it just claimed and the
 * status read calls it with the row it found, so "am I allowed to link" and
 * "what does the page say" cannot drift into two answers — which is exactly how
 * a screen ends up offering a button the server will refuse.
 */
export function linkStateFrom(
  incumbentAccountId: string | null,
  callerAccountId: string,
): FleetLinkState {
  if (incumbentAccountId === null) return 'unlinked';
  return incumbentAccountId === callerAccountId ? 'linked' : 'owned-elsewhere';
}

/**
 * The state a page should show once an outcome is in hand.
 *
 * Both `linked` and `already-linked` end at `linked`, because after either one
 * the fleet is attached to the caller — the distinction is about what just
 * happened, not about what is now true.
 */
export function stateOfOutcome(outcome: FleetLinkOutcome): FleetLinkState {
  return outcome.kind === 'owned-elsewhere' ? 'owned-elsewhere' : 'linked';
}

/**
 * The tenancy IN PROGRESS — who holds a fleet now, and since when.
 *
 * The counterpart to `FleetTenancy`, and the pair is deliberately asymmetric:
 * **this type has no `releasedAt` and no way to grow one.** A tenancy that ended
 * carries a non-nullable `releasedAt` because a row exists only because it
 * ended; a tenancy in progress has no end to record, so the absence is the
 * difference rather than a null standing in for it.
 *
 * That is what keeps a released row from being read as a claim about who holds a
 * fleet now. It is not a rule a renderer has to remember: a holder cannot be
 * pushed into the tenancy history without inventing an end date that did not
 * happen, and a tenancy cannot be rendered as the live holder without dropping
 * one that did. The two shapes cannot be confused because neither can be
 * widened into the other.
 *
 * `FleetLinkStore` remains the sole answer to "who holds this now"; this is that
 * answer with the date it already stored attached, not a second place to look.
 */
export const fleetLinkHolderSchema = z
  .object({
    accountId: z.string().min(1).max(128),
    /** When the fleet was FIRST attached. Never moved by a repeat press. */
    linkedAt: z.number().int(),
  })
  .strict();
export type FleetLinkHolder = z.infer<typeof fleetLinkHolderSchema>;

/**
 * Where a fleet stands relative to ONE account, with the evidence that account
 * is entitled to and nothing more.
 *
 * **`linkedAt` rides only on `linked`, and that is a disclosure boundary rather
 * than a convenience.** `FleetLinkState` is documented above as a relation and
 * never an identifier, because naming the other account would hand one user's
 * account id to another user's browser. A `linkedAt` for a fleet somebody else
 * holds is the same leak in a different field: it is not an identifier, but it
 * dates a stranger's activity — when they claimed those machines, and so when
 * they signed up, subscribed, or lost a laptop. A claimant refused with "held by
 * another account, since 3 August" has been told something the refusal was
 * careful not to tell them.
 *
 * A conditional would leave that one careless spread away. Here `owned-elsewhere`
 * has no field to populate and `.strict()` rejects one that arrives off the wire
 * anyway — the same discipline `FleetLinkOutcome` and `FleetReleaseOutcome`
 * follow, where the case that did not do the thing does not carry the thing's
 * result. There is no branch to forget.
 *
 * `state` is the discriminant, so a reader that only parses `state` reads this
 * exactly as it read the bare `{ state }` this replaced.
 */
export const fleetLinkStandingSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('linked'), linkedAt: z.number().int() }).strict(),
  z.object({ state: z.literal('owned-elsewhere') }).strict(),
  z.object({ state: z.literal('unlinked') }).strict(),
]);
export type FleetLinkStanding = z.infer<typeof fleetLinkStandingSchema>;

/**
 * The standing, given whoever currently holds the fleet.
 *
 * Derived here rather than assembled at each caller, for the reason
 * `linkStateFrom` gives: the page on load and the page after a write must not
 * disagree about the same rows. It is also the **only** construction site of a
 * standing that carries a timestamp, so the disclosure rule above has one place
 * to be true rather than one place per surface.
 */
export function standingOf(
  holder: FleetLinkHolder | null,
  callerAccountId: string,
): FleetLinkStanding {
  if (holder === null) return { state: 'unlinked' };
  if (holder.accountId !== callerAccountId) return { state: 'owned-elsewhere' };
  return { state: 'linked', linkedAt: holder.linkedAt };
}

// ── releasing the link ───────────────────────────────────────────────────────

/**
 * Where to send somebody the refusal has stranded.
 *
 * A constant beside `FLEET_LINK_TAKEN_NOTE` for the reason that one is a
 * constant: `DOS-admin` will have to describe this same route from the support
 * console, and two descriptions of one policy is how a support answer ends up
 * contradicting a screen.
 *
 * It names the ordinary route first — the account holding the fleet can detach
 * it — because that is the one the user can act on without anybody's help, and a
 * refusal that leads with "contact support" trains people not to try.
 */
export const FLEET_LINK_SUPPORT_NOTE =
  'Whoever holds these machines can detach them, and then you can attach them here. If that account is gone, support can detach them for you — quote your device id.';

/**
 * What a release attempt did.
 *
 * The mirror of `FleetLinkOutcome`, and it inherits the same discipline: **the
 * two cases that released nothing carry no `restored` count.**
 * `{ kind: 'owned-elsewhere', restored: 0 }` reads to a hurried caller as
 * "detached, nothing came back", and a caller reaching for `restored` without
 * narrowing the union does not compile.
 *
 * `not-linked` and `owned-elsewhere` are kept apart because they are different
 * facts and the page says different things about them. One is "there is nothing
 * to detach", which is what a second press of the button means and is not an
 * error; the other is "these are not yours". Collapsing them would tell a user
 * with no link at all that somebody else holds their machines.
 *
 * `.strict()` per member for the same reason the link union has it: zod strips
 * unknown keys by default, which would quietly accept the very shape this union
 * exists to make unrepresentable.
 */
export const fleetReleaseOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('released'), restored: z.number().int().min(0) }).strict(),
  z.object({ kind: z.literal('not-linked') }).strict(),
  z.object({ kind: z.literal('owned-elsewhere') }).strict(),
]);
export type FleetReleaseOutcome = z.infer<typeof fleetReleaseOutcomeSchema>;

/**
 * The three things a release can have done, without the `restored` count the
 * service adds.
 *
 * Derived from the outcome rather than declared beside it, like
 * `FleetLinkClaim`, so the store vocabulary and the wire shape can never drift
 * into three cases and two. `apps/api`'s `FleetReleaseResult` is this set with
 * the deleted row's details attached to the one case that has any — the store
 * layer names the claims, and this is where those names live.
 */
export type FleetReleaseClaim = FleetReleaseOutcome['kind'];

/**
 * The state a page should show once a release outcome is in hand.
 *
 * `released` and `not-linked` both end at `unlinked`, because after either one
 * this account holds nothing — the distinction is about what just happened, not
 * about what is now true. `owned-elsewhere` is unchanged by definition: a
 * release that was refused released nothing.
 *
 * The mirror of `stateOfOutcome`, and it exists for the same reason: a panel
 * that computed the next state itself would be a second place for the rule to
 * live, and the two would disagree on exactly the case nobody tested.
 */
export function stateAfterRelease(outcome: FleetReleaseOutcome): FleetLinkState {
  return outcome.kind === 'owned-elsewhere' ? 'owned-elsewhere' : 'unlinked';
}

// ── the tenancy history ──────────────────────────────────────────────────────

/**
 * Which authorisation ended a tenancy.
 *
 * `holder` is the account letting its own fleet go; `admin` is the forced detach
 * from the support console, which is the only path that overrides a holder. They
 * are kept apart because a support engineer reading a fleet's past needs to know
 * whether somebody chose to leave or was removed — the two lead to opposite
 * conversations, and a single `releasedAt` cannot tell them apart.
 */
export const FLEET_TENANCY_ENDINGS = ['holder', 'admin'] as const;
export const fleetTenancyEndingSchema = z.enum(FLEET_TENANCY_ENDINGS);
export type FleetTenancyEnding = z.infer<typeof fleetTenancyEndingSchema>;

/**
 * A tenancy that has ENDED. Never one in progress.
 *
 * `DOS-fleet-unlink` §5 deletes the link row on release rather than emptying it,
 * so a released-then-relinked fleet's earlier tenancy was unrecoverable — filed
 * as a deferred child and answered here.
 *
 * **`releasedAt` is not nullable, and that is the whole design.** A row exists
 * only because a tenancy ended, so there is no open row for a query to mistake
 * for the present tense. `FleetLinkStore` remains the sole answer to "who holds
 * this now"; anything that reached for this collection instead would find
 * nothing at all for every currently-held fleet, which fails loudly rather than
 * plausibly. The brief's constraint — a history that does not become a second
 * source of truth about who holds it now — is that property rather than a rule
 * somebody has to remember.
 *
 * The live counterpart is `FleetLinkHolder`, which has no `releasedAt` at all.
 * Neither type can be widened into the other, so a surface rendering both cannot
 * confuse them however carelessly it is written.
 *
 * `actor` is null when the holder let it go, because the holder is the account
 * this row already names, and a second copy of one fact is how two fields end up
 * disagreeing.
 *
 * It carries no `restored` count and no reason. Those are facts about an
 * operation, and this is a record of a tenancy — the audit log is where
 * operations live, and a tenancy row that grew a reason would be a second audit
 * log with a worse schema.
 */
export const fleetTenancySchema = z
  .object({
    fleetId: z.string().min(1).max(128),
    /** The account that held it. */
    accountId: z.string().min(1).max(128),
    /** When the tenancy began — carried from the link row that was deleted. */
    linkedAt: z.number().int(),
    /** When it ended. Always set: a row is written only because it ended. */
    releasedAt: z.number().int(),
    endedBy: fleetTenancyEndingSchema,
    /** The acting admin's email on a forced detach; null on a holder release. */
    actor: z.string().max(320).nullable(),
  })
  .strict();
export type FleetTenancy = z.infer<typeof fleetTenancySchema>;
