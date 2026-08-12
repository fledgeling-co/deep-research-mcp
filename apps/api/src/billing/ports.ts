import type {
  EntitlementSource,
  FleetLinkClaim,
  FleetLinkHolder,
  FleetTenancy,
  PlanId,
} from '@dossier/contract';

/**
 * The billing storage and provider ports.
 *
 * Same reasoning as the pairing and ledger ports: the rules are pure and live in
 * `@dossier/contract`, so what remains is orchestration plus persistence, and
 * persistence enters through an interface because the correctness this feature
 * turns on is only testable if a test can drive the store.
 *
 * For billing that correctness is specifically: **a webhook delivered twice
 * grants one entitlement, a webhook delivered late does not undo a refund, and
 * a purchase at one till is readable at the other.** None of those are testable
 * against a mocked Mongoose model; all of them are testable against a store that
 * really is idempotent.
 */

export const ENTITLEMENT_STORE = Symbol('EntitlementStore');
export const FLEET_LINK_STORE = Symbol('FleetLinkStore');
export const FLEET_TENANCY_STORE = Symbol('FleetTenancyStore');
export const WEBHOOK_EVENT_LOG = Symbol('WebhookEventLog');
export const STRIPE_WEBHOOKS = Symbol('StripeWebhooks');
export const APPLE_WEBHOOKS = Symbol('AppleWebhooks');
export const CHECKOUT = Symbol('Checkout');
export const PORTAL_SESSIONS = Symbol('PortalSessions');

// ── the stored entitlement ───────────────────────────────────────────────────

/**
 * One row per subscription, keyed by `{source, sourceKey}`.
 *
 * **Both `accountId` and `fleetId` are nullable, and at least one is set.** An
 * entitlement's subject is normally the account — that is what makes "bought on
 * the iPhone, entitled on the web" work. But a StoreKit purchase made before the
 * phone has an account carries no `appAccountToken`, and refusing that purchase
 * would be refusing money from a user the paywall never asked to sign in. Such a
 * record binds to the fleet that presented it and is adopted by an account
 * later.
 *
 * `sequence` is the till's own ordering clock, stored so a late delivery can be
 * recognised as late. See `mergeEntitlementRecord` in the contract.
 */
export type EntitlementDoc = {
  source: EntitlementSource;
  sourceKey: string;
  accountId: string | null;
  fleetId: string | null;
  planId: PlanId;
  currentPeriodEnd: number;
  graceUntil: number | null;
  revokedAt: number | null;
  cancelAtPeriodEnd: boolean;
  sequence: number;
  updatedAt: number;
  /**
   * When an account ADOPTED this fleet-bound record, or null.
   *
   * Set by `adoptFleetRecords`, cleared by `releaseFleetRecords`, and it exists
   * because release has to be the exact inverse of adoption rather than an
   * inference about it. `{fleetId, accountId}` is not that set: `apply` takes
   * `stored?.accountId ?? event.accountId`, so a fleet-bound record whose next
   * Apple notification carries an `appAccountToken` acquires its account from
   * Apple and was never adopted. Un-adopting that on release would hand one
   * person's subscription back to a fleet, where the next account to link would
   * adopt it — the takeover `DOS-fleet-account-link` removed, arriving by a
   * route nobody was watching.
   *
   * Rows written before `DOS-fleet-unlink` have no value here, and the release
   * filter's `$ne: null` does not match a missing field. That is deliberate: a
   * pre-existing adoption stays with the account rather than being un-adopted
   * on a guess about how it got there.
   */
  adoptedAt: number | null;
};

export interface EntitlementStore {
  /**
   * Write the row for a subscription. **Idempotent on `{source, sourceKey}`.**
   *
   * `findOne` then `create` is the race CP §6.3 names, and it is not theoretical
   * here: both tills retry, and two deliveries of one event landing on two
   * instances at once is the ordinary case rather than the exotic one. This is
   * an upsert against a unique index.
   */
  upsert(doc: EntitlementDoc): Promise<EntitlementDoc>;

  find(source: EntitlementSource, sourceKey: string): Promise<EntitlementDoc | null>;

  listForAccount(accountId: string): Promise<EntitlementDoc[]>;

  /** Records bound to a fleet and not yet adopted by an account. */
  listForFleet(fleetId: string): Promise<EntitlementDoc[]>;

  /**
   * Adopt every fleet-bound record into an account.
   *
   * Returns how many moved. A record already bound to a DIFFERENT account is
   * never re-bound — that would be one account claiming another's subscription,
   * which is the IDOR this whole flow is shaped to avoid.
   *
   * Stamps `adoptedAt` on everything it moves, which is what lets
   * `releaseFleetRecords` invert exactly this and nothing else.
   */
  adoptFleetRecords(fleetId: string, accountId: string): Promise<number>;

  /**
   * Give back exactly what `adoptFleetRecords` took. Returns how many moved.
   *
   * The inverse, and it has to be narrow. Leaving adopted records behind would
   * make linking an irreversible capture of other people's purchases: a
   * subscription bought on a shared machine before that machine's fleet had any
   * account gets adopted by whoever attaches the fleet, and a release that left
   * it there would make that permanent while the till kept billing the person
   * whose machine no longer works.
   *
   * `adoptedAt: { $ne: null }` is in the filter for the same reason
   * `accountId: null` is in adoption's: a post-fetch check is one refactor away
   * from releasing a record the account acquired independently of any link.
   */
  releaseFleetRecords(fleetId: string, accountId: string): Promise<number>;

  /**
   * How many of this fleet's records on this account **cannot be decided
   * about** — the rows written before `adoptedAt` existed.
   *
   * The field is absent on those rows, not null. Every write path here sets it
   * explicitly (`apply` passes `stored?.adoptedAt ?? null`, adoption sets a
   * number, release sets null) and the Mongoose schema defaults it, so an absent
   * field is provably pre-`DOS-fleet-unlink` — which makes this a discriminator
   * rather than an inference.
   *
   * It counts them and moves nothing. `spec-DOS-admin-fleet-detach` §4 argues
   * both backfills and rejects both: to a timestamp it re-creates the takeover
   * route by marking Apple-acquired records as adopted, and to null it changes
   * no behaviour at all while destroying the evidence that the row was ever
   * undecided. So they stay, and the forced detach reports the number to the one
   * person who can resolve it by asking.
   *
   * Rows carrying an explicit `adoptedAt: null` are **not** counted. Those were
   * decided — the account acquired them from a later Apple notification rather
   * than from any link — and a count that was non-zero on healthy data would
   * train an admin to ignore it.
   */
  countUnstampedRecords(fleetId: string, accountId: string): Promise<number>;
}

// ── the account ↔ fleet link ─────────────────────────────────────────────────

/**
 * Who is asking for a fleet to be released, and on what grounds.
 *
 * **The authorisation is an argument rather than a second method**, because a
 * staff detach implemented as its own delete would be two writers to one link
 * row — the shape `DOS-fleet-account-link` removed, and this time the second
 * writer is the one with no holder check at all.
 *
 * There is no default. A new caller of `release` cannot omit this and inherit
 * the permissive form; it does not compile. And neither member becomes a branch
 * around the delete: `holder` filters `{fleetId, accountId}`, `admin` filters
 * `{fleetId}`, and the authorisation is the query in both cases.
 */
export type FleetReleaseAuthorisation =
  | { kind: 'holder'; accountId: string }
  | { kind: 'admin' };

/**
 * What the delete did, and — when it deleted something — what was there.
 *
 * `findOneAndDelete` returns the document it removed, so the former holder and
 * the tenancy's `linkedAt` arrive as RESULTS of the delete rather than as a read
 * before it. That is what lets the admin path stay one atomic round trip while
 * still knowing whose records to move back and what tenancy to record.
 *
 * The two cases that released nothing carry neither, per the discipline
 * `FleetLinkOutcome` states about `adopted`: a caller reaching for `accountId`
 * without narrowing the union does not compile. `owned-elsewhere` is reachable
 * only under `holder` authorisation — an admin is not claiming the fleet, so
 * there is no refusal for it to receive.
 */
export type FleetReleaseResult =
  | { claim: 'released'; accountId: string; linkedAt: number }
  | { claim: 'not-linked' }
  | { claim: 'owned-elsewhere' };

/**
 * Which account a fleet belongs to.
 *
 * `DOS-auth-billing` owns this because entitlement is unreadable without it —
 * the API reads by fleet and the tills sell to an account. `DOS-cloud-sync` owns
 * claiming reports and syncing settings, both of which are facts about an
 * already-linked account, and should consume this rather than define a second
 * link. Two device tables was this repo's most expensive mistake; two
 * account links would be the same mistake with money attached.
 */
export interface FleetLinkStore {
  /**
   * Claim a fleet for an account. **First writer wins.**
   *
   * Deliberately not an upsert that sets `accountId`. A fleet is a set of paired
   * devices and pairing is how it grows, so two people can hold a credential for
   * one fleet — and an unconditional set means the second one to press the
   * button takes the first one's machines. `recordsForFleet` reads
   * `accountFor(fleetId)`, so the first account then keeps paying for cloud its
   * own fleet no longer has. That was the behaviour before
   * `DOS-fleet-account-link`, and it is why this returns a state rather than
   * void: the caller has to be able to tell a refusal from a success.
   *
   * Idempotent in both directions it can be: relinking to the same account is
   * `already-linked` and rewrites nothing, and a refusal changes nothing at all.
   * `linkedAt` records when the fleet was FIRST attached and is never moved.
   */
  link(fleetId: string, accountId: string): Promise<FleetLinkClaim>;

  /**
   * Give a fleet up. **Only the holder can — unless staff are asking.**
   *
   * The mirror of `link`, and the asymmetry between them is the whole security
   * property: the incumbent may release, the claimant may not take. A release
   * that deleted the row without checking who asked would be the takeover `link`
   * refuses, in two steps rather than one — release, then link, and
   * `recordsForFleet` reads the new account.
   *
   * So the authorisation belongs in the delete FILTER rather than in a check
   * around it. One atomic round trip, and there is no branch for a later
   * refactor to loosen. `not-linked` means there was nothing to release, which
   * is what a second press of the button is and is not an error;
   * `owned-elsewhere` means somebody else holds it and nothing was touched.
   *
   * Under `admin` authorisation the filter is the fleet alone, so an empty
   * delete is unambiguously `not-linked` and the refusal read never happens —
   * there is no refusal to distinguish when nothing could have refused.
   *
   * The row is DELETED rather than emptied. `link` claims with `$setOnInsert`,
   * which writes only on insert, so a surviving row could never be re-claimed
   * and the `{fleetId}` unique index would keep a second one out — a soft delete
   * would wedge the fleet permanently unlinkable. It also gives `linkedAt` its
   * stated meaning back: a relink is a new attachment, not a restored one.
   */
  release(fleetId: string, by: FleetReleaseAuthorisation): Promise<FleetReleaseResult>;

  accountFor(fleetId: string): Promise<string | null>;

  /**
   * The whole live link — who holds this fleet, and when they took it.
   *
   * `accountFor` above answers the *relation*, which is all most callers need
   * and all `/claim` is ever told. This answers the tenancy in progress, for the
   * two surfaces that state a start date: the console's held-since line, and the
   * holder's own `/claim` panel.
   *
   * **`accountFor` is implemented in terms of this in both adapters**, rather
   * than issuing its own query. Two reads of one row are two chances to drift,
   * and the row here decides who pays for cloud — a narrow read that disagreed
   * with the wide one about the same fleet is the shape of the bug
   * `DOS-fleet-account-link` already fixed once.
   *
   * Null for a fleet nobody holds. There is no released case to represent: a
   * release DELETES the row, so this is either a tenancy in progress or nothing
   * at all. `FleetTenancyStore` holds the ones that ended, and `FleetLinkHolder`
   * has no `releasedAt` for one of those to be poured into.
   */
  holderOf(fleetId: string): Promise<FleetLinkHolder | null>;
  /**
   * The other direction: every fleet an account owns.
   *
   * Added by `DOS-admin`, which needs it because everything usage-shaped in
   * this product is keyed by fleet — budgets, the ledger, credits, devices —
   * while the thing a support engineer looks up is an account. Read-only, and
   * indexed on `accountId` for it.
   */
  fleetsForAccount(accountId: string): Promise<string[]>;
}

/**
 * Who held a fleet BEFORE — and deliberately nothing about who holds it now.
 *
 * A separate port rather than two more methods on `FleetLinkStore`, and that
 * separation is the brief's constraint made structural: this interface has no
 * method that could be mistaken for `accountFor`. A row is written only when a
 * tenancy ends, so there is no open row here for a query to read as the present
 * tense; anything that tried would find nothing at all for every currently-held
 * fleet, which fails loudly rather than plausibly.
 *
 * Both authorisations write one. A history recording only staff detaches would
 * say a fleet had never been held before, of a fleet two accounts had attached
 * and released — a partial record that lies by omission is worse than none,
 * because it looks complete.
 */
export interface FleetTenancyStore {
  /**
   * Record a tenancy that has ended.
   *
   * Append-only. There is no update and no delete, because the value of this
   * collection is entirely that it is what happened — a support engineer
   * reading it a year later needs it to be a record rather than a view.
   */
  record(tenancy: FleetTenancy): Promise<void>;

  /** Who held this fleet, most recently released first. */
  forFleet(fleetId: string, limit: number): Promise<FleetTenancy[]>;

  /** Which fleets this account used to hold, most recently released first. */
  forAccount(accountId: string, limit: number): Promise<FleetTenancy[]>;
}

// ── idempotency ──────────────────────────────────────────────────────────────

export interface WebhookEventLog {
  /**
   * True the FIRST time this event id is seen, false afterwards.
   *
   * Atomic — a check followed by a write lets two concurrent deliveries of one
   * event both believe they are first, which is exactly the case the retry
   * behaviour of both providers makes common.
   */
  claim(source: EntitlementSource, eventId: string): Promise<boolean>;
}

// ── what a verified webhook becomes ──────────────────────────────────────────

/**
 * One shape for both tills.
 *
 * Deliberately not "a Stripe event" and "an Apple notification": the
 * idempotency, ordering and revocation rules must not be allowed to differ
 * between the two, and the surest way to keep them identical is to have one
 * function apply both. Everything provider-specific is finished by the time a
 * value of this type exists.
 */
export type BillingEvent = {
  source: EntitlementSource;
  /** The provider's own event id. The idempotency key. */
  eventId: string;
  /** The till's ordering clock — Stripe `event.created`, Apple `signedDate`. */
  sequence: number;
  /** Stripe `sub_…` / Apple `originalTransactionId`. */
  sourceKey: string;
  /**
   * Who bought it, when the till knows — Stripe's `client_reference_id`, Apple's
   * `appAccountToken`. Null for an App Store purchase made before sign-in.
   *
   * Set by US at purchase time and echoed back, never read from a free-form
   * body field. A body that could name an arbitrary account would be an IDOR
   * with a valid signature on it.
   */
  accountId: string | null;
  planId: PlanId;
  currentPeriodEnd: number;
  graceUntil: number | null;
  revokedAt: number | null;
  cancelAtPeriodEnd: boolean;
};

/**
 * Verification and parsing in ONE call, and there is no other way in.
 *
 * BP §11 and CP §4 A08 both say verify the signature before parsing the body.
 * Stating it as a rule leaves it to a reviewer to notice when someone reaches
 * for `JSON.parse` first; making the parsed value unobtainable except as the
 * return of the verifier means an unverified body has no type to become.
 *
 * `null` means "verified, but not an event that changes an entitlement" — Stripe
 * sends dozens of types and Apple sends `TEST` — which is a 200, not an error.
 */
export interface StripeWebhooks {
  verifyAndParse(rawBody: Buffer, signatureHeader: string | undefined): BillingEvent | null;
}

export interface AppleWebhooks {
  verifyAndParse(rawBody: Buffer): Promise<BillingEvent | null>;

  /**
   * Verify a transaction the CLIENT submitted.
   *
   * On the same interface as the webhook, and behind the same implementation,
   * because the two must never disagree about whether a transaction is real.
   * A separate port would be a second verifier with a second set of policy
   * decisions, and the one this repo already made — pin the root, pin the alg,
   * check every validity window — is not one to have twice.
   *
   * `null` means verified but not ours (a product id we do not sell), which is
   * not an error. Anything unverifiable throws.
   */
  verifyTransaction(signedTransaction: string): Promise<BillingEvent | null>;
}

// ── starting a purchase ──────────────────────────────────────────────────────

export type CheckoutSession = {
  /** Where the browser is sent. Always the provider's own domain. */
  url: string;
};

/**
 * The web till's "start a purchase" call.
 *
 * A port rather than a direct SDK call so the service is testable without
 * network access or a live Stripe key, and so the account id is threaded in one
 * place — it becomes the `client_reference_id` that comes back on the webhook,
 * which is the whole mechanism tying a web purchase to an account.
 */
export interface Checkout {
  create(input: { accountId: string; planId: PlanId; returnUrl: string }): Promise<CheckoutSession>;
}

// ── managing an existing purchase ────────────────────────────────────────────

export type PortalSession = {
  /** Where the browser is sent. Always the provider's own domain. */
  url: string;
};

/**
 * The web till's "manage what you already bought" call.
 *
 * Keyed by the **subscription** id, which is what we store — `EntitlementDoc`'s
 * `sourceKey` is Stripe's `sub_…`. The portal itself is keyed by the customer,
 * and resolving one to the other is the adapter's job rather than this
 * interface's: making the port take a customer id would push a Stripe-shaped
 * identifier we do not hold into the service, and would mean storing and
 * back-filling a second key on every entitlement row to satisfy it.
 *
 * A port for the same reason `Checkout` is one: the service's refusals — not
 * entitled, entitled through Apple, entitled with no live Stripe record — are
 * the part worth testing, and they are only testable without a live Stripe key
 * if the call out is an interface.
 */
export interface PortalSessions {
  create(input: { subscriptionId: string; returnUrl: string }): Promise<PortalSession>;
}
