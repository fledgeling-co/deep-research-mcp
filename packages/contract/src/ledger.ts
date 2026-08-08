/**
 * The ledger: what a charge is, and why it can never be a bare amount.
 *
 * APPS-00 § The ledger is legible requires that every transaction row carry the
 * AI-generated title and one-line summary of the run that incurred it. The
 * consequence is the whole design of this file: if a row must carry a label,
 * the label must exist **when the money moves**, which is at commit — before
 * the paid call, and long before anything is published. A ledger that read its
 * labels from the reports collection would render unlabelled rows for exactly
 * the runs a user most wants to understand: the one running now, the one that
 * failed, the one they cancelled.
 *
 * So `commitRequestSchema` requires a `RunLabel`, `RunLabel` requires a
 * non-blank title and summary, and `labelFromQuestion` is total — it turns any
 * question, including an empty one, into a valid label without a model call.
 * Together those three make an unlabelled charge **unrepresentable** rather
 * than merely forbidden, which is the same discipline that gives `MeterStyle`
 * no red case.
 *
 * This file EXTENDS the budget model merged in DOS-keys-budgets. `Cents`,
 * `formatMoney`, `ProviderId` and the period vocabulary are imported from
 * `./budget`, never restated — two money types in one product is the drift
 * CP §6.10 exists to prevent, and this repo already has a duplicate-key
 * reproduction from two device tables.
 */

import { z } from 'zod';
import { centsSchema, formatMoney, providerSchema } from './budget';
import { MAX_LABEL_SUMMARY, runLabelSchema } from './label';
import type { CommitRequest, Cents } from './budget';
import type { RunLabel } from './label';
import { runTierSchema } from './lifecycle';
import { runExecutionSchema } from './run-execution';

// ── the basis, stated once ───────────────────────────────────────────────────

/**
 * What these numbers ARE, rendered on every surface that shows a total.
 *
 * The brief asks whether the ledger reconciles against provider consoles. It
 * does not, and the honest move is to say so rather than to let a user assume
 * it. The difference is structural, not incidental: a commitment charges the
 * estimate band's HIGH end and only settles to actuals when a run reports them,
 * so an unsettled run reads higher here than at the provider.
 *
 * One constant rather than three sentences, for the same reason `noticeCopy` is
 * one function — a user who checks two clients must not read two claims.
 */
export const LEDGER_BASIS_NOTE =
  "Dossier's own committed and settled figures. Your provider's console is the billing record and may differ.";

// ── what a transaction is ────────────────────────────────────────────────────

/**
 * The two kinds of row this ledger holds. Exported as a tuple so the Mongo
 * schema derives its enum from it rather than retyping it (CP §6.3): a third
 * kind added here and not there would be silently rejected at write time by a
 * schema nobody thought to update.
 */
export const LEDGER_ENTRY_KINDS = ['run', 'credit-purchase'] as const;
export const ledgerEntryKindSchema = z.enum(LEDGER_ENTRY_KINDS);
export type LedgerEntryKind = z.infer<typeof ledgerEntryKindSchema>;

export const LEDGER_STATES = ['committed', 'settled', 'cancelled', 'refunded'] as const;
export const ledgerStateSchema = z.enum(LEDGER_STATES);
/**
 * What the money actually did. Four states, and **no row may hold all four** —
 * the two row kinds below take disjoint subsets of them.
 *
 * - `committed` — the estimate's high end is reserved and the run is in flight,
 *   or a payment has been started and not yet confirmed. The amount is real: it
 *   is subtracted from the remainder and it refuses other runs.
 * - `settled` — reconciled to actuals. A free-panel run settles at zero; a
 *   confirmed credit purchase settles at what was paid.
 * - `cancelled` — the run stopped and the commitment stands. `UsageStore.settle`
 *   already refuses to refund on failure, so this records what the system does
 *   rather than adding a rule to it. **Runs only.**
 * - `refunded` — a credit purchase reversed. **Declared with no producer in
 *   `DOS-credits`** (spec §8): credits are not refundable in-product, and
 *   fixing the wire shape now means adding the support action later is not a
 *   breaking contract change — the same move `keyStorageState` made for
 *   `held-in-cloud`. **Purchases only.**
 */
export type LedgerState = z.infer<typeof ledgerStateSchema>;

/** A run is never `refunded`: a committed estimate is not given back. */
export const LEDGER_RUN_STATES = ['committed', 'settled', 'cancelled'] as const;
export const ledgerRunStateSchema = z.enum(LEDGER_RUN_STATES);
export type LedgerRunState = z.infer<typeof ledgerRunStateSchema>;

/** A purchase is never `cancelled`: money either arrived, or went back. */
export const LEDGER_PURCHASE_STATES = ['committed', 'settled', 'refunded'] as const;
export const ledgerPurchaseStateSchema = z.enum(LEDGER_PURCHASE_STATES);
export type LedgerPurchaseState = z.infer<typeof ledgerPurchaseStateSchema>;

// `RunTier` is owned by ./lifecycle, which defines it alongside RUN_TIERS and
// the composer's select options. Two branches defined it independently; the
// barrel turned that into a compile error, which is the right place to find out.
// Imported for use here, NOT re-exported — a second export of the same name from
// a second module reintroduces the ambiguity the barrel just caught.

export const ledgerEngineSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('provider'), provider: providerSchema, tier: runTierSchema }),
  /** A panel of signed-in CLIs spends no API credit. It is still a run. */
  z.object({ kind: z.literal('free-panel') }),
]);
export type LedgerEngine = z.infer<typeof ledgerEngineSchema>;

export const ledgerPanelSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('providers'), count: z.number().int().min(2).max(16) }),
  z.object({ kind: z.literal('clis'), count: z.number().int().min(2).max(16) }),
]);
export type LedgerPanel = z.infer<typeof ledgerPanelSchema>;

export const ledgerChargeSchema = z.object({
  provider: providerSchema,
  cents: centsSchema,
});
export type LedgerCharge = z.infer<typeof ledgerChargeSchema>;

/**
 * One run, one row.
 *
 * Per RUN rather than per provider, because that is the unit a person
 * recognises: the mock's row is "$4.10 · gemini max · panel of 5", one amount
 * for one thing they asked for. The per-provider split is carried in
 * `charges` for the budget screens that need it, and the schema asserts the
 * two agree — a total that does not match its parts is the oldest ledger bug
 * there is.
 */
export const ledgerRunEntrySchema = z
  .object({
    kind: z.literal('run'),
    runId: z.string().min(1).max(64),
    label: runLabelSchema,
    /** The whole run's charge. Always the sum of `charges`. */
    amountCents: centsSchema,
    state: ledgerRunStateSchema,
    /** When the charge was made, epoch ms. Ordering key, with `runId`. */
    at: z.number().int(),
    engine: ledgerEngineSchema,
    panel: ledgerPanelSchema.nullable(),
    charges: z.array(ledgerChargeSchema).max(16),
  })
  .superRefine((entry, ctx) => {
    const sum = entry.charges.reduce((total, charge) => total + charge.cents, 0);
    if (sum !== entry.amountCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountCents'],
        message: `amountCents ${entry.amountCents} does not equal the sum of charges ${sum}`,
      });
    }
    if (entry.engine.kind === 'free-panel' && entry.amountCents !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountCents'],
        message: 'a free-panel run cannot carry a charge',
      });
    }
  });
export type LedgerRunEntry = z.infer<typeof ledgerRunEntrySchema>;

/**
 * One credit purchase, one row — **in this same ledger, not a second table.**
 *
 * `DOS-credits` requires purchases to appear alongside run costs, and
 * `packages/contract` owns that vocabulary, so the row type is extended rather
 * than forked. What a purchase is not, it cannot claim to be: there is no
 * engine field, no panel and no `charges`, so a purchase cannot pretend to have
 * spent on a provider, and a run cannot omit the engine that spent its money.
 *
 * `amountCents` is `min(1)` and stays **unsigned**. Direction lives in the
 * discriminant, never in the sign of a cents value — `centsSchema` refuses a
 * negative precisely so that no arithmetic anywhere has to guess which way a
 * row points, and `formatLedgerAmount` renders the `+`.
 */
export const ledgerPurchaseEntrySchema = z
  .object({
    kind: z.literal('credit-purchase'),
    /** The payment this row records. Idempotency key for the grant. */
    purchaseId: z.string().min(1).max(64),
    /**
     * A purchase is labelled like everything else. DOS-ledger's rule is that a
     * charge cannot be unlabelled, and `purchaseLabel` is total, so the new arm
     * inherits the rule without inheriting a new mechanism.
     */
    label: runLabelSchema,
    amountCents: centsSchema.min(1),
    state: ledgerPurchaseStateSchema,
    at: z.number().int(),
  })
  .strict();
export type LedgerPurchaseEntry = z.infer<typeof ledgerPurchaseEntrySchema>;

/**
 * A row is a run's cost or a credit purchase. There is no third kind, and the
 * two cannot be confused because every reader must narrow before it can reach a
 * field that only one of them has.
 */
export const ledgerEntrySchema = z.discriminatedUnion('kind', [
  ledgerRunEntrySchema,
  ledgerPurchaseEntrySchema,
]);
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

/**
 * The row's identity, without the caller knowing which arm it holds.
 *
 * Both clients key a list on this. Reaching for `entry.runId` in a list that
 * can now hold a purchase is the mistake this exists to make unavailable —
 * it would be `undefined`, and React would silently key two rows the same.
 */
export function ledgerEntryId(entry: LedgerEntry): string {
  switch (entry.kind) {
    case 'run':
      return entry.runId;
    case 'credit-purchase':
      return entry.purchaseId;
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

/**
 * The words a purchase row carries. Total, and with no model call.
 *
 * Lives here rather than in `label.ts` for one reason: it needs `formatMoney`,
 * which is in `budget.ts`, which imports `label.ts`. Putting it in the leaf
 * module would close that loop into the import cycle `label.ts`'s own header
 * exists to prevent.
 *
 * `provenance` is `generated` and that is not a fiction: nothing was inferred
 * and nothing is pending, so `provisional` would promise an upgrade that will
 * never come and `unavailable` would claim a failure that never happened.
 */
export function purchaseLabel(amountCents: Cents): RunLabel {
  return {
    title: CREDIT_TOP_UP_TITLE,
    summary: `${formatMoney(amountCents, 'exact')} added — credits pay for a run when no key of yours covers it.`,
    provenance: 'generated',
  };
}

export const CREDIT_TOP_UP_TITLE = 'Credit top-up';

// ── how a row reads ──────────────────────────────────────────────────────────

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const whenFormatterCache = new Map<string, Intl.DateTimeFormat>();

function whenFormatter(zone: string): Intl.DateTimeFormat {
  const cached = whenFormatterCache.get(zone);
  if (cached !== undefined) return cached;
  const made = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  whenFormatterCache.set(zone, made);
  return made;
}

/**
 * `8 Aug 14:09`, in the account's zone.
 *
 * Assembled from numeric parts and a local month table rather than taken from a
 * locale pattern. `Intl`'s own `MMM` output and Swift's `DateFormatter` agree
 * today and are free to disagree at any ICU or OS revision, and this string is
 * pinned across the two languages by fixture. Numeric parts are the stable
 * thing both can produce.
 */
export function formatLedgerWhen(at: number, zone: string): string {
  const parts = whenFormatter(zone).formatToParts(new Date(at));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found === undefined ? 0 : Number(found.value);
  };
  const day = read('day');
  const month = SHORT_MONTHS[read('month') - 1] ?? '';
  // `hour12: false` yields hour 24 for midnight in some ICU versions.
  const hour = read('hour') % 24;
  const minute = read('minute');
  return `${day} ${month} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function engineLabel(engine: LedgerEngine): string {
  switch (engine.kind) {
    case 'provider':
      return `${engine.provider} ${engine.tier}`;
    case 'free-panel':
      return 'free panel';
    default: {
      const _exhaustive: never = engine;
      return _exhaustive;
    }
  }
}

function panelLabel(panel: LedgerPanel): string {
  switch (panel.kind) {
    case 'providers':
      return `panel of ${panel.count}`;
    case 'clis':
      return `${panel.count} CLIs`;
    default: {
      const _exhaustive: never = panel;
      return _exhaustive;
    }
  }
}

/**
 * The mono meta line, as parts: `['8 Aug 14:09', 'gemini max', 'panel of 5']`.
 *
 * Parts rather than a joined string because iOS drops the line entirely for
 * width and iPadOS may show a subset; a client that needs fewer takes fewer,
 * and none of them gets to invent one. Join with ` · `.
 *
 * Two state rules for a run, both taken from the mocks rather than reasoned
 * into existence:
 *
 * - **`cancelled` replaces the engine parts with the word.** The macOS mock's
 *   cancelled row reads `29 Jul 11:02 · cancelled` and nothing else, because
 *   the summary is already explaining the cancellation and which engine it was
 *   about to use is no longer the salient fact.
 * - **`committed` appends the word** and keeps the engine, because a run that
 *   is spending right now is precisely when the engine matters.
 *
 * A purchase follows the same grammar with `credit top-up` where the engine
 * would be, so the two kinds read as one list rather than as two formats
 * sharing a column.
 */
export function ledgerMetaParts(entry: LedgerEntry, zone: string): string[] {
  const when = formatLedgerWhen(entry.at, zone);

  switch (entry.kind) {
    case 'run': {
      if (entry.state === 'cancelled') return [when, 'cancelled'];
      const parts = [when, engineLabel(entry.engine)];
      if (entry.panel !== null) parts.push(panelLabel(entry.panel));
      if (entry.state === 'committed') parts.push('committed');
      return parts;
    }
    case 'credit-purchase': {
      const parts = [when, CREDIT_TOP_UP_META];
      // `settled` adds nothing: a confirmed purchase is the resting state and
      // the amount already says what happened. The other two are exceptions and
      // are named.
      if (entry.state === 'committed') parts.push('committed');
      if (entry.state === 'refunded') parts.push('refunded');
      return parts;
    }
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

/** What a purchase row writes where a run writes its engine. */
export const CREDIT_TOP_UP_META = 'credit top-up';

export const META_SEPARATOR = ' · ';

/** The whole meta line. Clients that render it as one string use this. */
export function ledgerMetaLine(entry: LedgerEntry, zone: string): string {
  return ledgerMetaParts(entry, zone).join(META_SEPARATOR);
}

export const ledgerAmountStyleSchema = z.enum(['normal', 'faint']);
/**
 * How the amount is painted. There is no `strikethrough` and no `error` case.
 *
 * A cancelled run's money was really spent, so striking it through would be a
 * lie about the balance; the macOS mock renders `$0.90` in the same weight as
 * every other amount and lets the summary carry the cancellation. The only
 * distinction the mock draws is that a zero is `faint` — present, countable,
 * and visibly not a charge.
 *
 * A purchase is therefore never faint: its amount is `min(1)`, so the zero that
 * would make it faint cannot exist. That is asserted rather than assumed.
 */
export type LedgerAmountStyle = z.infer<typeof ledgerAmountStyleSchema>;

export function ledgerAmountStyle(entry: LedgerEntry): LedgerAmountStyle {
  return entry.amountCents === 0 ? 'faint' : 'normal';
}

/**
 * `$4.10`, `$0.00`, and `+$25.00` for a purchase. Exact, always — a ledger
 * amount is a fact, not a band.
 *
 * The leading `+` is the *only* marker of direction in the list, and it is
 * enough, because the row's own words already say what it is: "Credit top-up"
 * in the title and "$25.00 added" in the summary. A second device — a colour, a
 * second column, an arrow — would be spending the design system's restraint on
 * a distinction the words have already drawn.
 */
export function formatLedgerAmount(entry: LedgerEntry): string {
  const money = formatMoney(entry.amountCents, 'exact');
  switch (entry.kind) {
    case 'run':
      return money;
    case 'credit-purchase':
      return `+${money}`;
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

// ── the period summary ───────────────────────────────────────────────────────

export const ledgerSummarySchema = z.object({
  /** `Aug`, from the merged `periodWindow`. */
  periodLabel: z.string().max(20),
  /** `August 2026` — what the period bar actually writes. */
  longLabel: z.string().max(40),
  /**
   * **Spend over the period. Credit purchases are not in it.**
   *
   * The mock's period bar reads `$58.60 across 11 runs`, and its own words are
   * a *run* count. Folding a $25 top-up into that figure would make it mean
   * neither spend nor turnover, on the one screen where a person is reconciling
   * money. Purchases appear in the list below the bar and not in the bar.
   */
  totalCents: centsSchema,
  runCount: z.number().int().min(0),
});
export type LedgerSummary = z.infer<typeof ledgerSummarySchema>;

/**
 * `August 2026` — the period bar's heading.
 *
 * The year is read **in the account's zone**, from the period's own start
 * instant. `periodWindow` returns local midnight on the first, so that instant
 * carries the right local year; reading it in UTC does not. In Auckland the
 * January period starts at `2025-12-31T11:00Z`, whose UTC year is 2025 — a
 * heading reading "January 2025" for January 2026, wrong once a year, on the
 * screen where a user is reconciling money.
 */
export function ledgerLongLabel(periodStart: number, longMonth: string, zone: string): string {
  const year = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric' }).format(
    new Date(periodStart),
  );
  return `${longMonth} ${year}`;
}

/**
 * `$58.60 across 11 runs`, exactly as the mock's period bar writes it.
 *
 * Counted over the whole PERIOD, never over the page. The mock shows that total
 * above four rows out of eleven, and a summary computed from the page would
 * quietly turn that into a bug that only shows up once someone scrolls.
 */
export function formatLedgerSummary(summary: LedgerSummary): string {
  const runs = summary.runCount === 1 ? '1 run' : `${summary.runCount} runs`;
  return `${formatMoney(summary.totalCents, 'exact')} across ${runs}`;
}

// ── paging ───────────────────────────────────────────────────────────────────

/**
 * A keyset cursor over `(at, entryId)`, never an offset.
 *
 * An offset re-reads a shifting list: a run committing while someone pages
 * pushes a row they already saw onto the next page, and the eleven runs in the
 * header stop reconciling with what is on screen. The tie-break on `entryId`
 * matters because two runs dispatched in the same millisecond is not exotic
 * here — a panel starts several at once — and because the list now holds two
 * kinds of row whose ids come from different namespaces.
 *
 * Deliberately NOT mirrored in Swift: the native clients receive `nextCursor`
 * and hand it back untouched, so its encoding is between `apps/api` and
 * itself. A shape with only one implementation cannot drift.
 */
const cursorPayloadSchema = z.object({
  at: z.number().int(),
  entryId: z.string().min(1).max(64),
});
export type LedgerCursor = z.infer<typeof cursorPayloadSchema>;

export function encodeLedgerCursor(cursor: LedgerCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export class InvalidLedgerCursorError extends Error {
  constructor() {
    super('That page link is not valid. Reload the ledger to start from the top.');
    this.name = 'InvalidLedgerCursorError';
  }
}

/**
 * Decode, or fail with a typed error the caller turns into a 400.
 *
 * CP §6.3: a cursor is untrusted input, and the failure this guards against is
 * specific — an unguarded `new Date(garbage)` or `JSON.parse` surfacing as a
 * 500 with a stack trace instead of a 400 with a sentence.
 */
export function decodeLedgerCursor(raw: string): LedgerCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidLedgerCursorError();
  }
  const result = cursorPayloadSchema.safeParse(parsed);
  if (!result.success) throw new InvalidLedgerCursorError();
  return result.data;
}

export const LEDGER_PAGE_SIZE = 25;
export const LEDGER_MAX_PAGE_SIZE = 100;

export const ledgerPageSchema = z.object({
  entries: z.array(ledgerEntrySchema).max(LEDGER_MAX_PAGE_SIZE),
  summary: ledgerSummarySchema,
  /** Null at the end of the list. */
  nextCursor: z.string().max(512).nullable(),
  /** Carried on the wire so a client cannot ship a stale copy of the sentence. */
  basisNote: z.string().max(300),
  /** The account's zone, so every client formats one instant identically. */
  zone: z.string().max(64),
  /** Server clock at read time; clients render against it, never their own. */
  now: z.number().int(),
});
export type LedgerPage = z.infer<typeof ledgerPageSchema>;

// ── the write side ───────────────────────────────────────────────────────────

/**
 * The commit, carrying everything the row needs. **One call, not two.**
 *
 * `budget.ts` cannot import the engine and panel shapes — they are built on
 * `providerSchema`, which lives there, and the import would cycle — so the full
 * commit shape is assembled here, in the later layer. That is a layering
 * detail; the design decision it serves is not.
 *
 * The decision: the row is written in the same call that moves the money. A
 * separate "now record the ledger entry" request would open a window in which a
 * charge exists with no row against it, and every failure in that window — a
 * dropped connection, a crashed worker, a retry that lands only the first half
 * — produces exactly the unlabelled debit this feature exists to abolish. The
 * shape makes the window unreachable rather than making it rare.
 */
export const commitWithRunRequestSchema = z
  .object({
    estimate: z.object({ lowUsd: z.number().min(0), highUsd: z.number().min(0) }),
    requested: z.array(providerSchema).min(1).max(16),
    /** Where the run executes. Defaults to `local`; see `preflightRequestSchema`. */
    execution: runExecutionSchema.default('local'),
    runId: z.string().min(1).max(64),
    label: runLabelSchema,
    engine: ledgerEngineSchema,
    panel: ledgerPanelSchema.nullable(),
  })
  .strict();
export type CommitWithRunRequest = z.infer<typeof commitWithRunRequestSchema>;

/**
 * A compile-time assertion that the fuller shape really does satisfy the
 * merged one. If `commitRequestSchema` gains a field and this one does not,
 * this line stops compiling — which is the parity guard CP §6.10 asks for,
 * bought with one declaration instead of a test that has to be remembered.
 */
const _commitShapesAgree: (input: CommitWithRunRequest) => CommitRequest = (input) => input;
void _commitShapesAgree;

export const setLedgerLabelRequestSchema = z.object({ label: runLabelSchema }).strict();
export type SetLedgerLabelRequest = z.infer<typeof setLedgerLabelRequestSchema>;

export const cancelLedgerEntryRequestSchema = z
  .object({
    /**
     * Why it stopped, in the user's words on the row.
     *
     * Required, and it replaces the summary rather than being appended to it —
     * the macOS mock's cancelled row reads "Cancelled after 4 minutes — the
     * estimate already committed is not refunded", which is the sentence that
     * stops the amount looking like a billing error.
     */
    summary: z.string().min(1).max(MAX_LABEL_SUMMARY),
  })
  .strict();
export type CancelLedgerEntryRequest = z.infer<typeof cancelLedgerEntryRequestSchema>;
