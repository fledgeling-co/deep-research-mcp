/**
 * The support console's vocabulary — and, more importantly, its two invariants.
 *
 * **Nothing here is a second model of anything.** `CloudAccess`, `Cents`,
 * `ProviderId`, `KeyStorageState`, `BudgetPeriod`, `Entitlement`,
 * `Reconciliation` and `RunLabel` are imported from the modules that own them.
 * This repo has already paid for two device tables once; a console that
 * restated an entitlement so it could add a field would be the same mistake
 * with a support engineer's name on it.
 *
 * The one new noun is a **suspension**. It is not a device, a budget, a ledger
 * entry, a lifecycle state, a sync envelope, an entitlement or a credit
 * balance, which is why it gets a file rather than a field on one of those.
 *
 * ── the two invariants ──────────────────────────────────────────────────────
 *
 * **1. No provider key material is ever rendered, even to an admin.**
 * `AdminProviderRow` has no field a key could occupy — not the key, and not the
 * masked last-four the owner's own screens show. `redactProviderRow` is the one
 * mapper, and every schema on the admin view is `.strict()`, so a field added
 * upstream cannot reach a template by spread. That is a property of the types,
 * checkable by a test, rather than a rule a reviewer has to notice.
 *
 * **2. A suspension withholds OUR execution and touches nothing at the till.**
 * `applySuspension` folds into `CloudAccess` — the same shape `reconcile()`
 * already returns — and there is deliberately no function here that revokes an
 * entitlement, cancels a subscription or moves money. Those are visible to a
 * customer's bank and no audit row can undo them.
 *
 * ── naming ──────────────────────────────────────────────────────────────────
 *
 * `standing` is taken twice (`ProviderStanding`, `CreditStanding`), `status`
 * once (`EntitlementStatus`) and `state` three times (`LedgerRunState`,
 * `RunState`, `KeyStorageState`). A fourth homonym is a worse trade than an
 * unfamiliar word, so the abuse hold is a `Suspension` and its verbs are
 * `suspend` and `reinstate`.
 */

import { z } from 'zod';
import {
  budgetPeriodSchema,
  centsSchema,
  keyStorageStateSchema,
  providerSchema,
  type Cents,
} from './budget';
import type { CloudAccess } from './entitlement';
import { fleetLinkHolderSchema, fleetTenancySchema } from './entitlement';
import { runLabelSchema } from './label';

// ── the subject ──────────────────────────────────────────────────────────────

/**
 * Both kinds are load-bearing and neither is redundant.
 *
 * Entitlement's normal subject is the ACCOUNT — that is what makes "subscribe
 * on the iPhone, use it on the web" true. But `billing/ports.ts` binds a
 * StoreKit purchase made before sign-in to the **fleet**, and a free anonymous
 * fleet can burn sandbox time without ever creating an account. A console that
 * could only address accounts could not act on the abuser who never made one.
 */
export const ADMIN_SUBJECT_KINDS = ['account', 'fleet'] as const;
export const adminSubjectKindSchema = z.enum(ADMIN_SUBJECT_KINDS);
export type AdminSubjectKind = z.infer<typeof adminSubjectKindSchema>;

export const adminSubjectSchema = z
  .object({
    kind: adminSubjectKindSchema,
    id: z.string().min(1).max(128),
  })
  .strict();
export type AdminSubject = z.infer<typeof adminSubjectSchema>;

/** `account:abc123`. One string for a store key and a log line. */
export function subjectKey(subject: AdminSubject): string {
  return `${subject.kind}:${subject.id}`;
}

// ── suspension ───────────────────────────────────────────────────────────────

/** Long enough to say what happened; short enough that it is a reason, not a log. */
export const MAX_SUSPENSION_REASON = 500;

export const suspensionRecordSchema = z
  .object({
    subjectKind: adminSubjectKindSchema,
    subjectId: z.string().min(1).max(128),
    /** Epoch ms. */
    suspendedAt: z.number().int(),
    /**
     * Required, and free text. It is shown back to admins and written into the
     * audit row; it is never shown to the user, because a support console is
     * not a notification channel and half a sentence typed in a hurry is not
     * something to send anybody.
     */
    reason: z.string().min(1).max(MAX_SUSPENSION_REASON),
    /** The acting admin's email. */
    actor: z.string().min(1).max(320),
  })
  .strict();
export type SuspensionRecord = z.infer<typeof suspensionRecordSchema>;

/**
 * What a suspended subject is told, through `CloudAccess.unavailableReason`.
 *
 * A sentence rather than a code, for the same reason `CLOUD_UNAVAILABLE_NOTE`
 * is one: every client renders `unavailableReason` verbatim, and DESIGN.md §9
 * requires errors to say what happened and what to do. It names support as the
 * next step because there is nothing the user can do in the product to lift it.
 *
 * It deliberately does not say *why* — the admin's reason is internal, often
 * half-written, and occasionally about a third party.
 */
export const SUSPENSION_NOTE =
  'Cloud runs are suspended on this account. Contact support. Your own Macs stay free.';

/**
 * Fold a suspension into the cloud answer.
 *
 * Reinstating **deletes** the suspension row rather than clearing a flag, so
 * there is no `suspended: false` state a query could forget to filter on — the
 * audit log is what remembers that it happened. Hence a boolean here rather
 * than a nullable record: the caller has already answered "is there a row".
 *
 * An already-unavailable cloud keeps its own reason. A user with no
 * subscription who is also suspended should read the sentence that is true for
 * everyone in their position; overwriting it would tell somebody who never
 * subscribed that they have been suspended.
 */
export function applySuspension(cloud: CloudAccess, suspended: boolean): CloudAccess {
  if (!suspended) return cloud;
  if (!cloud.available) return cloud;
  return { available: false, unavailableReason: SUSPENSION_NOTE };
}

// ── the audit log ────────────────────────────────────────────────────────────

/**
 * A read of somebody's account IS an action.
 *
 * A support console's real risk is not that somebody suspends the wrong account
 * — that is loud and reversible — it is that somebody browses accounts they
 * have no business in, and only an access log ever catches that.
 *
 * `fleet.detach` is the console's one action on somebody else's machines: it is
 * the only path in the product that overrides a holder, so the row naming who
 * did it and why is not a by-product of the feature, it is the feature.
 *
 * `reservations.reconcile` records a release of money held against runs that
 * never ran (`DOS-stranded-reservations`). It is written per fleet whose money
 * actually moved, and only on a call that applied — a dry run changes nothing
 * and has nothing to record.
 *
 * `vault.history` records a read of one key's release log. It is the strongest
 * case in this enum for auditing a read: the subject of that view is *who has
 * been reading a secret*, and an operator trawling it leaves no other trace.
 * The delivery-health view is audited by contrast — it names no subject, so an
 * audit row would need an `AdminSubject` that does not exist.
 */
export const ADMIN_AUDIT_ACTIONS = [
  'subject.lookup',
  'subject.suspend',
  'subject.reinstate',
  'fleet.detach',
  'reservations.reconcile',
  'vault.history',
] as const;
export const adminAuditActionSchema = z.enum(ADMIN_AUDIT_ACTIONS);
export type AdminAuditAction = z.infer<typeof adminAuditActionSchema>;

/**
 * Before/after for a suspension. Two values, so a row cannot record a third.
 *
 * A link is a different axis from a hold, so `fleet.detach` leaves both **null**
 * rather than widening this enum with `linked`/`unlinked` — widening it would
 * make `before: 'linked'` type-check on a *suspend* row, which buys one row's
 * detail by spending the property this comment names. What the detach changed is
 * recorded as a `FleetTenancy`, in fields that describe a tenancy.
 */
export const ADMIN_SUSPENSION_SNAPSHOTS = ['clear', 'suspended'] as const;
export const adminSuspensionSnapshotSchema = z.enum(ADMIN_SUSPENSION_SNAPSHOTS);
export type AdminSuspensionSnapshot = z.infer<typeof adminSuspensionSnapshotSchema>;

export const adminAuditEntrySchema = z
  .object({
    id: z.string().min(1).max(64),
    /** Epoch ms. Ordering key, with `id` as the tie-break. */
    at: z.number().int(),
    /** The acting admin's email. Never blank — that is the point of the row. */
    actor: z.string().min(1).max(320),
    action: adminAuditActionSchema,
    subjectKind: adminSubjectKindSchema,
    subjectId: z.string().min(1).max(128),
    reason: z.string().max(MAX_SUSPENSION_REASON).nullable(),
    before: adminSuspensionSnapshotSchema.nullable(),
    after: adminSuspensionSnapshotSchema.nullable(),
  })
  .strict();
export type AdminAuditEntry = z.infer<typeof adminAuditEntrySchema>;

// ── the forced detach ────────────────────────────────────────────────────────

/**
 * What a staff-initiated detach did.
 *
 * **Two cases, not three.** There is no `owned-elsewhere` here, unlike
 * `FleetReleaseOutcome`: that state is the refusal handed to a *claimant*, and
 * an admin is not claiming a fleet. The whole authorisation is "this caller is
 * staff", so the only question left is whether there was a tenancy to end.
 *
 * `not-linked` carries nothing, per the discipline `FleetLinkOutcome` and
 * `FleetReleaseOutcome` both follow: the case that did not do the thing does not
 * carry the thing's result, and a caller reaching for `restored` without
 * narrowing the union does not compile.
 *
 * `stranded` is the count of records this fleet left with the former account
 * that **could not be decided about** — rows written before `adoptedAt` existed,
 * which might have been adopted and might not. They are deliberately left where
 * they are (`spec-DOS-admin-fleet-detach` §4 argues both backfills and rejects
 * both) and deliberately reported, because the admin holding the support
 * conversation can resolve by asking what a filter can only guess at. Records
 * carrying an explicit `adoptedAt: null` are NOT counted — those are correct by
 * design, and a number that was non-zero on healthy data would be ignored.
 */
export const fleetDetachOutcomeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('detached'),
      formerAccountId: z.string().min(1).max(128),
      restored: z.number().int().min(0),
      stranded: z.number().int().min(0),
    })
    .strict(),
  z.object({ kind: z.literal('not-linked') }).strict(),
]);
export type FleetDetachOutcome = z.infer<typeof fleetDetachOutcomeSchema>;

// ── the read model ───────────────────────────────────────────────────────────

/**
 * One provider, as an admin may see it.
 *
 * **There is no `maskedKey` and there is no key.** The owner's own screens show
 * `sk-••••••••••••••••3f9a` because it helps them tell two of their own keys
 * apart; an admin looking at somebody else's account has no such need, and
 * last-four is still key material. `.strict()` is what stops a future spread
 * from putting one here by accident.
 */
export const adminProviderRowSchema = z
  .object({
    provider: providerSchema,
    keyState: keyStorageStateSchema,
    /** Null when no ceiling is configured. */
    limitCents: centsSchema.nullable(),
    period: budgetPeriodSchema.nullable(),
    settledCents: centsSchema,
    committedCents: centsSchema,
    periodStart: z.number().int(),
    /**
     * Whether the position is over its ceiling.
     *
     * Carried rather than recomputed per surface so the console cannot disagree
     * with the user's own screen about whether they are breached — and so the
     * console never has to decide, which is what keeps DESIGN.md's "a breach is
     * never a filled red bar" a rendering rule with one input.
     */
    breached: z.boolean(),
  })
  .strict();
export type AdminProviderRow = z.infer<typeof adminProviderRowSchema>;

/**
 * The shape `redactProviderRow` accepts.
 *
 * Structural rather than an import of `apps/api`'s `BudgetDoc`: the contract
 * package must not depend on an app. It names only the fields the mapper reads,
 * so a `BudgetDoc` carrying `maskedKey` is assignable and its extra field
 * simply has nowhere to go.
 */
export type ProviderRowSource = {
  provider: AdminProviderRow['provider'];
  keyState: AdminProviderRow['keyState'];
  limitCents: Cents;
  period: AdminProviderRow['period'];
  settledCents: Cents;
  committedCents: Cents;
  periodStart: number;
};

/**
 * The redaction, written once.
 *
 * Every field is named explicitly. A spread would be shorter and would carry
 * whatever the source gained next, which on a document that has held a masked
 * key is precisely the mistake this function exists to make impossible.
 *
 * `limitCents <= 0` becomes `null`, matching `BudgetsService.rowsFor`: a zero
 * ceiling is how "no budget configured" is stored, and rendering it as a $0.00
 * limit would show every unconfigured provider as permanently breached.
 */
export function redactProviderRow(source: ProviderRowSource): AdminProviderRow {
  const limitCents = source.limitCents > 0 ? source.limitCents : null;
  const used = source.settledCents + source.committedCents;
  return {
    provider: source.provider,
    keyState: source.keyState,
    limitCents,
    period: limitCents === null ? null : source.period,
    settledCents: source.settledCents,
    committedCents: source.committedCents,
    periodStart: source.periodStart,
    breached: limitCents !== null && used >= limitCents,
  };
}

/**
 * Spend over one accounting window.
 *
 * Two of these are shown, not one. A single number cannot show a change in
 * slope, and a change in slope is what the brief means by *runaway usage needs
 * to be visible before it is a bill*.
 */
export const adminUsageWindowSchema = z
  .object({
    label: z.string().min(1).max(40),
    periodStart: z.number().int(),
    periodEnd: z.number().int(),
    totalCents: centsSchema,
    runCount: z.number().int().min(0),
  })
  .strict();
export type AdminUsageWindow = z.infer<typeof adminUsageWindowSchema>;

/**
 * One ledger row, carrying its label.
 *
 * DESIGN.md §7: a bare amount and a timestamp is not an acceptable row. That
 * rule does not relax because the reader is an admin — a support engineer
 * reading an unlabelled debit is exactly the person who most needs to know what
 * it bought.
 */
export const adminLedgerRowSchema = z
  .object({
    entryId: z.string().min(1).max(64),
    kind: z.enum(['run', 'credit-purchase']),
    label: runLabelSchema,
    amountCents: centsSchema,
    state: z.string().min(1).max(24),
    at: z.number().int(),
  })
  .strict();
export type AdminLedgerRow = z.infer<typeof adminLedgerRowSchema>;

export const adminCreditsSchema = z
  .object({
    grantedCents: centsSchema,
    settledCents: centsSchema,
    committedCents: centsSchema,
  })
  .strict();
export type AdminCredits = z.infer<typeof adminCreditsSchema>;

/**
 * One machine.
 *
 * `lastSeenAt` is carried nullable and the row is rendered **dimmed rather than
 * dropped** when it is stale — DESIGN.md §7: a fleet that silently drops a
 * machine is how a user concludes the product is broken, and an admin looking
 * at an abuse report needs the machine that went quiet most of all.
 */
export const adminDeviceRowSchema = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    pairedAt: z.number().int(),
    lastSeenAt: z.number().int().nullable(),
    runningCount: z.number().int().min(0),
    keyCount: z.number().int().min(0),
  })
  .strict();
export type AdminDeviceRow = z.infer<typeof adminDeviceRowSchema>;

/**
 * What one entitlement record looks like to an admin.
 *
 * Flatter than `EntitlementRecord` and derived from it — the admin needs the
 * till, the plan, the clock and whether it is currently entitling, all of which
 * `statusOf` already decides. Re-deriving the status here would be a second
 * copy of the rule that decides who gets cloud runs.
 */
export const adminEntitlementRowSchema = z
  .object({
    source: z.enum(['stripe', 'apple']),
    sourceKey: z.string().min(1).max(128),
    planId: z.string().min(1).max(24),
    status: z.enum(['active', 'grace', 'lapsed', 'revoked']),
    currentPeriodEnd: z.number().int(),
    graceUntil: z.number().int().nullable(),
    revokedAt: z.number().int().nullable(),
    cancelAtPeriodEnd: z.boolean(),
    /** Which of account / fleet this record is bound to, and to what. */
    boundTo: adminSubjectSchema.nullable(),
  })
  .strict();
export type AdminEntitlementRow = z.infer<typeof adminEntitlementRowSchema>;

/**
 * The composed answer.
 *
 * `.strict()` at every level, so nothing arrives here by accident — which is
 * the mechanism behind invariant 1, not merely a tidy habit.
 *
 * `readAt` and `readFrom` are provenance: which services answered, and when.
 * DESIGN.md §2 re-scopes `--info` to provenance and nothing else, and this is
 * the one thing on the console's surfaces that qualifies.
 */
export const adminSubjectViewSchema = z
  .object({
    subject: adminSubjectSchema,
    /** The account's email, when the subject resolved through one. */
    email: z.string().max(320).nullable(),
    /** The fleets this subject covers. An account may have several. */
    fleetIds: z.array(z.string().min(1).max(128)).max(50),
    /**
     * The account currently holding a FLEET subject **and when it took it**, and
     * null for an account subject — which holds its own fleets and already lists
     * them above.
     *
     * The console is told which account holds a fleet where `/claim` refuses to
     * tell a user: `FleetLinkState` is documented as a relation and never an
     * identifier because returning it there would hand one user's account id to
     * another user's browser. This is a different audience, behind an allowlist
     * re-checked on every session read, where every lookup is itself audited.
     * It is here because the forced detach needs a holder to name, and an
     * unattached fleet has no detach to offer.
     *
     * **One object rather than a `heldBy` and a `heldSince` beside it.** Two
     * fields can disagree, and the disagreement has a reading: an account id
     * with a null date is a fleet held by somebody since nothing — a state the
     * store cannot produce and a renderer would have to invent copy for. A live
     * link is always stamped (`fleetLinkSchema` declares `linkedAt` required,
     * and `link()` writes it in the same `$setOnInsert` that creates the row),
     * so the inner date is not nullable and the impossible pair has no shape.
     *
     * `FleetLinkHolder` carries no `releasedAt`, which is what keeps this apart
     * from `tenancies` below: the live holder cannot be rendered as history and
     * a released row cannot be rendered here.
     */
    heldBy: fleetLinkHolderSchema.nullable(),

    suspension: suspensionRecordSchema.nullable(),
    /** What a client would be told right now. Already includes the suspension. */
    cloudAvailable: z.boolean(),
    cloudReason: z.string().max(200).nullable(),

    entitlements: z.array(adminEntitlementRowSchema).max(50),
    /**
     * More than one record entitling right now — the user is paying twice.
     *
     * `reconcile()` already carries this as `alsoActive` because a user who
     * double-subscribed has a right to be told; the console surfaces it because
     * that is the support ticket it is most often the answer to.
     */
    payingTwice: z.boolean(),

    usage: z.array(adminUsageWindowSchema).max(4),
    providers: z.array(adminProviderRowSchema).max(16),
    credits: adminCreditsSchema.nullable(),
    ledger: z.array(adminLedgerRowSchema).max(50),
    devices: z.array(adminDeviceRowSchema).max(100),
    /**
     * Tenancies that have ENDED — who held this fleet before, or which fleets
     * this account used to hold. Never one in progress; see `FleetTenancy`.
     *
     * The same evidence read from whichever side the support email arrived on,
     * which is why it is one field rather than a fleet-shaped one and an
     * account-shaped one.
     */
    tenancies: z.array(fleetTenancySchema).max(50),
    /**
     * Records on a held fleet that **cannot be decided about** — written before
     * `adoptedAt` existed, so they might have come with the fleet and might not.
     *
     * The same count `FleetDetachOutcome` reports as `stranded`, read *before*
     * the detach rather than only inside the response to one. The admin who
     * needs it is the one deciding whether to detach; today they learn a fleet
     * left undecidable records once the records have already been left.
     *
     * `spec-DOS-admin-fleet-detach` §4 argues both backfills and rejects both —
     * to a timestamp re-creates the takeover route by marking Apple-acquired
     * records as adopted, to null destroys the evidence a row was ever
     * undecided — and reports the count instead. This is a read of that count
     * and changes neither the records nor what a detach does with them.
     *
     * Zero for an account subject and for an unheld fleet: the count is about
     * what a *particular* holder would leave behind, so with no holder there is
     * nothing to be undecided between.
     */
    unstampedRecords: z.number().int().min(0),
    audit: z.array(adminAuditEntrySchema).max(50),

    readAt: z.number().int(),
    readFrom: z.array(z.string().min(1).max(40)).max(8),
  })
  .strict();
export type AdminSubjectView = z.infer<typeof adminSubjectViewSchema>;

/**
 * A device is dimmed rather than dropped once it has been quiet this long.
 *
 * Five minutes: the fleet heartbeat is a minute, so this is four missed beats —
 * long enough not to flicker on one slow network round trip, short enough that
 * an admin watching a live abuse case sees the machine stop.
 */
export const DEVICE_STALE_AFTER_MS = 5 * 60 * 1000;

export function isDeviceStale(device: AdminDeviceRow, now: number): boolean {
  if (device.lastSeenAt === null) return true;
  return now - device.lastSeenAt > DEVICE_STALE_AFTER_MS;
}
