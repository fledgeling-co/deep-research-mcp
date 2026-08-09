/**
 * Per-key budgets: the vocabulary, the arithmetic and the two decisions.
 *
 * Four provider keys is four independent budgets, each with its own limit, its
 * own period and its own warn threshold (APPS-00 § Budgeting). One global cap
 * cannot express "I will spend $60 on Gemini and $20 on Perplexity", so nothing
 * in this file aggregates across providers except where a caller asks it to.
 *
 * The load-bearing decision is in `decideSpend`. The engine commits an estimate
 * to its ledger BEFORE it makes the paid call, so a budget that subtracts after
 * the fact has already failed — the money is gone by the time it notices. The
 * check is therefore a precondition of the commit, and `commitFor` is the only
 * thing that moves a number.
 *
 * CP §6.10: `apps/api` produces these shapes, `apps/web` and `apps/macos`
 * consume them, and `packages/dossier-kit` mirrors the rules in Swift against
 * the same fixture table. The compiler enforces parity on the TypeScript side;
 * `budget.fixtures.json` enforces it across the language boundary.
 */

import { z } from 'zod';
import type { CostBand } from './device';
import { runLabelSchema } from './label';
import { runExecutionSchema } from './run-execution';

// ── money ────────────────────────────────────────────────────────────────────

/**
 * Currency as integer minor units. No float ever holds a currency value here.
 *
 * `41.20 + 17.40 !== 58.60` in IEEE 754, and a budget wrong by a cent at its
 * ceiling refuses a run it should have allowed or allows one it should have
 * refused. Both are the failure this feature exists to prevent, so the type is
 * the guard rather than a convention.
 */
export type Cents = number;

export const centsSchema = z.number().int().min(0);

/**
 * A limit is capped rather than unbounded. `Number.MAX_SAFE_INTEGER` cents is
 * ninety trillion dollars; the cap exists so a fat-fingered or hostile value
 * cannot produce an `Infinity` remainder that silently disables every check.
 */
export const MAX_LIMIT_CENTS = 100_000_000; // $1,000,000

/**
 * Dollars from the wire (`CostBand`) into cents, rounding AWAY FROM ZERO.
 *
 * `costBandSchema` predates this file and carries floats, because it exists to
 * render `~$1–3` rather than to do arithmetic. Reusing it is deliberate: a
 * second cost type is exactly the cross-service drift CP §6.10 warns about.
 * The rounding direction is the safe one — a fractional cent in a ceiling check
 * rounds towards refusing, never towards spending money the budget did not have.
 */
export function usdToCents(usd: number): Cents {
  // `<= 0` rather than `< 0`: `Math.ceil(0 * 100 - 1e-9)` is `-0`, which is not
  // `0` under `Object.is` and propagates as a poisoned zero through every
  // comparison and every serialisation downstream.
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.ceil(usd * 100 - 1e-9);
}

/**
 * `4120` -> `$41.20`, and in `compact` form `6000` -> `$60`.
 *
 * Both forms appear in the mocks and they are not interchangeable. The macOS
 * card writes `$41.20 / $60.00`; the popover, the iOS Spend tab and the medium
 * widget all write `$41.20 / $60`. The rule is that `compact` drops a zero
 * fraction and `exact` never does.
 */
export function formatMoney(cents: Cents, form: 'compact' | 'exact' = 'exact'): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  const sign = negative ? '-' : '';
  if (form === 'compact' && fraction === 0) return `${sign}$${whole}`;
  return `${sign}$${whole}.${String(fraction).padStart(2, '0')}`;
}

/** `$41.20 / $60.00` (exact) or `$41.20 / $60` (compact). */
export function formatPair(
  spent: Cents,
  limit: Cents,
  form: 'compact' | 'exact' = 'exact',
): string {
  return `${formatMoney(spent, form)} / ${formatMoney(limit, form)}`;
}

// ── providers ────────────────────────────────────────────────────────────────

export const PROVIDER_IDS = ['gemini', 'perplexity', 'openai', 'xai', 'vercel'] as const;
export const providerSchema = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof providerSchema>;

export type ProviderDescriptor = {
  id: ProviderId;
  /** Display name, as the macOS mock's key rows write it. */
  label: string;
  /**
   * Where a stranger goes to get one. DESIGN.md §7: "a 'get a key' tertiary
   * link sits on the row, because a stranger with no key is the common case."
   * A row without one would render a dead-ended empty state.
   */
  consoleUrl: string;
  /** Kept in the masked display so a row is identifiable at a glance. */
  keyPrefix: string;
  /**
   * Whether the product works without it. The mock's xAI row says so plainly —
   * "Needed only for live X search. Everything else works without it." — and a
   * first-run screen that implies five keys are required is a first-run screen
   * nobody finishes.
   */
  optionalNote: string | null;
};

export const PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    consoleUrl: 'https://aistudio.google.com/apikey',
    keyPrefix: 'sk-',
    optionalNote: null,
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    consoleUrl: 'https://www.perplexity.ai/settings/api',
    keyPrefix: 'pplx-',
    optionalNote: null,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    consoleUrl: 'https://platform.openai.com/api-keys',
    keyPrefix: 'sk-proj-',
    optionalNote: null,
  },
  {
    id: 'xai',
    label: 'xAI',
    consoleUrl: 'https://console.x.ai',
    keyPrefix: 'xai-',
    optionalNote: 'Needed only for live X search. Everything else works without it.',
  },
  {
    id: 'vercel',
    label: 'Vercel AI Gateway',
    consoleUrl: 'https://vercel.com/account/tokens',
    keyPrefix: 'vck_',
    optionalNote: 'Only needed to run through the AI SDK rather than a signed-in CLI.',
  },
] as const;

export function providerDescriptor(id: ProviderId): ProviderDescriptor {
  const found = PROVIDERS.find((p) => p.id === id);
  // `PROVIDERS` covers the enum exhaustively; the throw is the assertion that
  // says so, and it fires in a test rather than in production if one is added.
  if (found === undefined) throw new Error(`No descriptor for provider ${id}`);
  return found;
}

// ── key masking ──────────────────────────────────────────────────────────────

/**
 * Total rendered width of a masked key, in characters.
 *
 * DESIGN.md §7: "The key itself is never rendered in full — last four
 * characters in mono, the rest as a fixed bullet run." *Fixed* is the operative
 * word and it is a security property, not a layout one: a bullet run whose
 * length tracks the real key length publishes that length to anyone reading
 * over a shoulder or a screenshot. The mock's three rows measure 23, 23 and 22
 * characters against wildly different key lengths, which is that rule drawn.
 */
export const MASKED_KEY_WIDTH = 23;

const BULLET = '•';

/**
 * `sk-••••••••••••••••3f9a`. Never the key.
 *
 * The prefix and the last four are the identifying part — enough to tell two
 * OpenAI keys apart when replacing one — and everything between them is a
 * constant-width run that encodes nothing.
 */
export function maskKey(key: string, prefix: string): string {
  const trimmed = key.trim();
  const last4 = trimmed.length >= 4 ? trimmed.slice(-4) : trimmed.padStart(4, BULLET);
  const bullets = Math.max(4, MASKED_KEY_WIDTH - prefix.length - last4.length);
  return `${prefix}${BULLET.repeat(bullets)}${last4}`;
}

// ── periods ──────────────────────────────────────────────────────────────────

export const BUDGET_PERIODS = ['calendar-month', 'rolling-30d', 'provider-cycle'] as const;
export const budgetPeriodSchema = z.enum(BUDGET_PERIODS);
export type BudgetPeriod = z.infer<typeof budgetPeriodSchema>;

/**
 * The periods a **write** may choose, which is not the same set as the periods
 * the wire can carry — and conflating the two was a reachable 500.
 *
 * `BUDGET_PERIODS` above is the **decode vocabulary**: every value any client
 * must be able to read. It keeps all three deliberately (`spec-DOS-keys-budgets.md`
 * §3.2) because `packages/dossier-kit`'s `BudgetPeriod` is a Swift `Codable`
 * enum with raw values — a shipped Mac or iOS app meeting a period its enum
 * lacks fails to decode the ENTIRE budgets response, not just that row. Naming
 * all three now is what keeps a future second period a partial degradation
 * (`BudgetPeriods.window` returns nil and the shell already renders "the period
 * resets") rather than a blank screen.
 *
 * This constant is the **selectable set**, and until a period picker exists it
 * holds one value. Before it existed, `PUT /v1/budgets/:provider` validated
 * against `BUDGET_PERIODS`, accepted `rolling-30d`, stored it, and then returned
 * the whole board — which calls `periodWindow` on every stored period and
 * throws for that one. One schema-valid request left a fleet's budgets board
 * answering 500 on every client, and on the support console, until the row was
 * deleted.
 *
 * Adding a period is this line plus a surface to select it on. `periodWindow`
 * still throws for anything it cannot label, because §3.2 is right that a silent
 * monthly fallback hides the gap; closing the write door is what makes the throw
 * unreachable rather than making it lenient.
 */
export const SELECTABLE_BUDGET_PERIODS = ['calendar-month'] as const;
export const selectableBudgetPeriodSchema = z.enum(SELECTABLE_BUDGET_PERIODS);
export type SelectableBudgetPeriod = z.infer<typeof selectableBudgetPeriodSchema>;

/**
 * The window a budget's spend is counted over, half-open: `[start, end)`.
 *
 * Half-open matters at exactly one instant a month and it matters absolutely: a
 * spend landing on the boundary belongs to the new period and is counted once.
 * A closed interval counts it in both and a budget that double-counts at
 * midnight on the first is a budget that refuses runs for no visible reason.
 */
export type PeriodWindow = {
  start: number;
  end: number;
  /** `Aug` — the popover and the card. */
  label: string;
  /** `August` — the medium widget's `Budgets · August`. */
  longLabel: string;
  /** `1 Sep` — the breached card's "refused until 1 Sep". */
  resetLabel: string;
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  const cached = partsFormatterCache.get(zone);
  if (cached !== undefined) return cached;
  // Constructing an Intl.DateTimeFormat is not cheap and `periodWindow` is
  // called once per budget per read — five providers on every fleet poll.
  const made = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  partsFormatterCache.set(zone, made);
  return made;
}

function zonedParts(ms: number, zone: string): ZonedParts {
  const parts = partsFormatter(zone).formatToParts(new Date(ms));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found === undefined ? 0 : Number(found.value);
  };
  // `hour12: false` yields hour 24 for midnight in some ICU versions.
  const hour = read('hour') % 24;
  return {
    year: read('year'), month: read('month'), day: read('day'),
    hour, minute: read('minute'), second: read('second'),
  };
}

/** The zone's UTC offset in milliseconds at a given instant. */
function offsetAt(ms: number, zone: string): number {
  const p = zonedParts(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

/**
 * The epoch instant of local midnight on `year-month-01` in `zone`.
 *
 * Two passes, because the offset must be sampled at the answer rather than at
 * the guess: a month starting inside a DST transition has a different offset
 * from the naive UTC instant a single pass would use, and a one-hour error at a
 * period boundary silently moves a day's spend into the wrong month.
 */
function zonedMonthStart(year: number, month: number, zone: string): number {
  const naive = Date.UTC(year, month - 1, 1);
  const firstPass = naive - offsetAt(naive, zone);
  return naive - offsetAt(firstPass, zone);
}

export class UnsupportedPeriodError extends Error {
  constructor(readonly period: BudgetPeriod) {
    super(
      `The ${period} period is declared on the wire but not implemented. ` +
        'Only calendar-month ships in DOS-keys-budgets; see spec §3.2.',
    );
    this.name = 'UnsupportedPeriodError';
  }
}

/**
 * `rolling-30d` and `provider-cycle` are in the enum with no implementation, on
 * purpose. Fixing the wire shape now means adding the second period later is
 * not a breaking contract change (CP §6.10), and throwing rather than silently
 * falling back to a month makes the gap loud — a period we cannot label is a
 * period we cannot render on a card.
 */
export function periodWindow(period: BudgetPeriod, now: number, zone: string): PeriodWindow {
  if (period !== 'calendar-month') throw new UnsupportedPeriodError(period);

  const here = zonedParts(now, zone);
  const start = zonedMonthStart(here.year, here.month, zone);
  const nextMonth = here.month === 12 ? 1 : here.month + 1;
  const nextYear = here.month === 12 ? here.year + 1 : here.year;
  const end = zonedMonthStart(nextYear, nextMonth, zone);

  return {
    start,
    end,
    label: SHORT_MONTHS[here.month - 1] ?? '',
    longLabel: LONG_MONTHS[here.month - 1] ?? '',
    // The mock writes `until 1 Sep`: the reset instant is the first of the next
    // month, which is the first day a refused key works again.
    resetLabel: `1 ${SHORT_MONTHS[nextMonth - 1] ?? ''}`,
  };
}

// ── position ─────────────────────────────────────────────────────────────────

/**
 * How the meter is painted. **There is deliberately no red-filled case.**
 *
 * DESIGN.md §7 calls the breached bar "the single easiest thing to get wrong":
 * `--error` is close enough to `--proof` by family to read as a second red
 * moment, and the accent budget allows one. A meter at or over its ceiling is
 * `hatched`, and the breach carries its role by hatch, icon, label and wash.
 * The Swift `MeterStyle` in `apps/macos` already takes this shape; this is its
 * counterpart, not a second opinion.
 */
export const meterStyleSchema = z.enum(['ink-fill', 'hatched']);
export type MeterStyle = z.infer<typeof meterStyleSchema>;

export const budgetToneSchema = z.enum(['normal', 'warning', 'breached']);
export type BudgetTone = z.infer<typeof budgetToneSchema>;

/** The mock states `Warn at 80%` on the card; `apps/macos` already uses 0.8. */
export const DEFAULT_WARN_THRESHOLD = 0.8;
export const MIN_WARN_THRESHOLD = 0.5;

export const warnThresholdSchema = z
  .number()
  .min(MIN_WARN_THRESHOLD)
  .lt(1)
  .default(DEFAULT_WARN_THRESHOLD);

export const budgetSchema = z.object({
  provider: providerSchema,
  limitCents: centsSchema.max(MAX_LIMIT_CENTS),
  period: budgetPeriodSchema,
  warnThreshold: warnThresholdSchema,
});
export type Budget = z.infer<typeof budgetSchema>;

export type BudgetPosition = {
  /** Spend over limit, unclamped, so a 120% breach can be stated as one. */
  fraction: number;
  tone: BudgetTone;
  meter: MeterStyle;
  /** Clamped to 0…1 — what the bar actually draws. */
  meterFraction: number;
  /** Never negative. `$0.00 of $25.00 remains` is the mock's own wording. */
  remainingCents: Cents;
  spentCents: Cents;
  limitCents: Cents;
};

/**
 * The whole presentation decision, pure.
 *
 * `committedCents` is the part that is easy to leave out and expensive to leave
 * out: an estimate committed before a paid call is money the budget no longer
 * has, even though nothing has settled. A position that ignores it lets two
 * runs started forty seconds apart both fit in the same last $5.
 */
/**
 * The whole number of percent spent, computed from CENTS rather than from the
 * float fraction.
 *
 * This is not fussiness. `17.40 / 20` is `0.869999…` in binary, so
 * `floor(fraction * 100)` yields **86** in Swift and **87** in JavaScript for
 * the same budget — the two clients would print different percentages for the
 * same key, which is exactly the drift the shared fixture table exists to
 * catch. It did catch it. Integer arithmetic over minor units is exact and both
 * implementations do it the same way.
 */
export function percentUsed(position: Pick<BudgetPosition, 'spentCents' | 'limitCents'>): number {
  if (position.limitCents <= 0) return 0;
  return Math.floor((position.spentCents * 100) / position.limitCents);
}

export function budgetPositionOf(input: {
  limitCents: Cents;
  settledCents: Cents;
  committedCents: Cents;
  warnThreshold?: number;
}): BudgetPosition {
  const { limitCents, settledCents, committedCents } = input;
  const threshold = input.warnThreshold ?? DEFAULT_WARN_THRESHOLD;
  const spentCents = settledCents + committedCents;

  if (limitCents <= 0) {
    // No limit set is an ABSENT budget, not a zero one. A key with no ceiling
    // shows an empty ink track and blocks nothing; inventing a ceiling of zero
    // here would refuse every run on every unbudgeted key.
    return {
      fraction: 0,
      tone: 'normal',
      meter: 'ink-fill',
      meterFraction: 0,
      remainingCents: 0,
      spentCents,
      limitCents: 0,
    };
  }

  const fraction = spentCents / limitCents;
  const remainingCents = Math.max(0, limitCents - spentCents);

  if (fraction >= 1) {
    return {
      fraction,
      tone: 'breached',
      meter: 'hatched',
      meterFraction: 1,
      remainingCents,
      spentCents,
      limitCents,
    };
  }

  return {
    fraction,
    tone: fraction >= threshold ? 'warning' : 'normal',
    meter: 'ink-fill',
    meterFraction: Math.min(Math.max(fraction, 0), 1),
    remainingCents,
    spentCents,
    limitCents,
  };
}

// ── the pre-spend decision ───────────────────────────────────────────────────

/** One provider's standing, as the decision needs to see it. */
export type ProviderStanding = {
  provider: ProviderId;
  /** Null for a key with no ceiling set. An absent budget blocks nothing. */
  budget: Budget | null;
  settledCents: Cents;
  committedCents: Cents;
  /** End of the current window, for the refusal's `until 1 Sep`. */
  periodEnd: number;
  periodResetLabel: string;
};

export const spendRefusalSchema = z.object({
  provider: providerSchema,
  providerLabel: z.string().max(60),
  estimateLowCents: centsSchema,
  estimateHighCents: centsSchema,
  remainingCents: centsSchema,
  limitCents: centsSchema,
  periodEnd: z.number().int(),
  periodResetLabel: z.string().max(20),
  /** The sentence the card renders. Stated, never reconstructed from a code. */
  message: z.string().max(300),
});
export type SpendRefusal = z.infer<typeof spendRefusalSchema>;

export const spendCommitmentSchema = z.object({
  provider: providerSchema,
  cents: centsSchema,
});
export type SpendCommitment = z.infer<typeof spendCommitmentSchema>;

export const spendDecisionSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), commitments: z.array(spendCommitmentSchema).max(16) }),
  z.object({
    ok: z.literal(false),
    /** Every offending provider, never only the first. */
    refusals: z.array(spendRefusalSchema).max(16),
    /** Always false. Nothing ran, so nothing was charged. */
    charged: z.literal(false),
    /** Headline, e.g. `This run would exceed the OpenAI budget`. */
    message: z.string().max(300),
  }),
]);
export type SpendDecision = z.infer<typeof spendDecisionSchema>;

/**
 * Would this run fit? Decided before the paid call, never after.
 *
 * Two rules here are the ones a re-implementation gets wrong:
 *
 * 1. **The estimate charged is the HIGH end of the band.** Reserving the low
 *    end and then overspending is precisely the failure this feature prevents,
 *    and the mock's refusal argues the top against the remainder — "Estimated
 *    $3–7; $0.00 of $25.00 remains this period."
 * 2. **Every offending provider is reported.** A panel of four keys failing on
 *    two must say so, or the user raises one limit and is refused again by the
 *    other — which reads as the product being broken rather than as a second
 *    budget doing its job.
 */
export function decideSpend(input: {
  standings: ProviderStanding[];
  estimate: CostBand;
  /** Which providers this run would actually spend on. */
  requested: ProviderId[];
}): SpendDecision {
  const estimateLowCents = usdToCents(input.estimate.lowUsd);
  const estimateHighCents = usdToCents(input.estimate.highUsd);

  const byProvider = new Map(input.standings.map((s) => [s.provider, s]));
  const refusals: SpendRefusal[] = [];
  const commitments: SpendCommitment[] = [];

  for (const provider of input.requested) {
    const standing = byProvider.get(provider);
    // A provider with no standing has no budget row at all, which is the same
    // situation as a budget with no limit: no ceiling, nothing to refuse.
    if (standing === undefined || standing.budget === null) {
      commitments.push({ provider, cents: estimateHighCents });
      continue;
    }

    const position = budgetPositionOf({
      limitCents: standing.budget.limitCents,
      settledCents: standing.settledCents,
      committedCents: standing.committedCents,
      warnThreshold: standing.budget.warnThreshold,
    });

    if (position.limitCents <= 0) {
      commitments.push({ provider, cents: estimateHighCents });
      continue;
    }

    if (estimateHighCents > position.remainingCents) {
      const label = providerDescriptor(provider).label;
      refusals.push({
        provider,
        providerLabel: label,
        estimateLowCents,
        estimateHighCents,
        remainingCents: position.remainingCents,
        limitCents: position.limitCents,
        periodEnd: standing.periodEnd,
        periodResetLabel: standing.periodResetLabel,
        // The mock's own sentence, with its own numbers substituted.
        message:
          `Estimated ${formatMoney(estimateLowCents, 'compact')}–${formatMoney(estimateHighCents, 'compact').replace('$', '')}; ` +
          `${formatMoney(position.remainingCents)} of ${formatMoney(position.limitCents)} remains this period. ` +
          'Nothing has been charged.',
      });
      continue;
    }

    commitments.push({ provider, cents: estimateHighCents });
  }

  if (refusals.length > 0) {
    const names = refusals.map((r) => r.providerLabel);
    const subject =
      names.length === 1
        ? `the ${names[0]} budget`
        : `the ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} budgets`;
    return {
      ok: false,
      refusals,
      charged: false,
      message: `This run would exceed ${subject}`,
    };
  }

  return { ok: true, commitments };
}

// ── warnings: exactly once, per threshold, per period ────────────────────────

/**
 * The latch. Not a comparison against a previous value — a latch.
 *
 * The brief's criterion is that crossing the warn threshold sends exactly one
 * email and one push, "not one per subsequent run". Comparing this run's
 * fraction against the last one's satisfies that only while the runs are
 * ordered and nothing is retried; a persisted latch satisfies it under
 * concurrency, restarts and replays, which is the environment this actually
 * runs in.
 */
export const budgetNoticeSchema = z.object({
  /** Which window these latches belong to. Moving it rearms both. */
  periodStart: z.number().int(),
  warnedAt: z.number().int().nullable(),
  breachedAt: z.number().int().nullable(),
});
export type BudgetNotice = z.infer<typeof budgetNoticeSchema>;

export type NoticeKind = 'warn' | 'breach';

/**
 * Which notices this position owes, in the order they must be sent.
 *
 * Returns both when a single expensive run crosses warn and breach together.
 * They are different facts — "you are close" and "runs are now refused" — and
 * collapsing them to the second loses the one that was actionable earlier.
 */
export function decideNotices(input: {
  position: BudgetPosition;
  notice: BudgetNotice;
  periodStart: number;
  warnThreshold?: number;
}): NoticeKind[] {
  const threshold = input.warnThreshold ?? DEFAULT_WARN_THRESHOLD;
  // A stale latch is a cleared latch: the row's period has rolled over and
  // whatever was sent last month says nothing about this one.
  const fresh = input.notice.periodStart === input.periodStart;
  const warnedAt = fresh ? input.notice.warnedAt : null;
  const breachedAt = fresh ? input.notice.breachedAt : null;

  const out: NoticeKind[] = [];
  if (input.position.limitCents <= 0) return out;
  if (input.position.fraction >= threshold && warnedAt === null) out.push('warn');
  if (input.position.fraction >= 1 && breachedAt === null) out.push('breach');
  return out;
}

/** The latch after `kinds` have been recorded. Written with the spend, not after. */
export function applyNotices(
  notice: BudgetNotice,
  kinds: NoticeKind[],
  periodStart: number,
  now: number,
): BudgetNotice {
  const fresh = notice.periodStart === periodStart;
  const next: BudgetNotice = {
    periodStart,
    warnedAt: fresh ? notice.warnedAt : null,
    breachedAt: fresh ? notice.breachedAt : null,
  };
  for (const kind of kinds) {
    if (kind === 'warn') next.warnedAt = now;
    if (kind === 'breach') next.breachedAt = now;
  }
  return next;
}

/**
 * The message body for both channels.
 *
 * One function rather than two, because the iOS mock's push and the email say
 * the same thing and a user who gets both should not read two different
 * numbers: "Perplexity budget at 87% — $2.60 left of $20 this month."
 */
export function noticeCopy(input: {
  provider: ProviderId;
  kind: NoticeKind;
  position: BudgetPosition;
  periodResetLabel: string;
}): { title: string; body: string } {
  const label = providerDescriptor(input.provider).label;
  const percent = percentUsed(input.position);

  if (input.kind === 'breach') {
    return {
      title: `${label} budget reached`,
      body:
        `${formatPair(input.position.spentCents, input.position.limitCents)} spent. ` +
        `Runs using this key are refused until ${input.periodResetLabel}, or raise the limit.`,
    };
  }
  return {
    title: `${label} budget at ${percent}%`,
    body:
      `${formatMoney(input.position.remainingCents, 'compact')} left of ` +
      `${formatMoney(input.position.limitCents, 'compact')} this month. ` +
      'A max run would be refused.',
  };
}

// ── the wire ─────────────────────────────────────────────────────────────────

/**
 * Where the key material for a provider actually is.
 *
 * `held-in-cloud` was declared with **no producer** by `DOS-keys-budgets` and
 * kept that way by `DOS-cloud-sync`. `DOS-key-vault` is its producer: the vault
 * store in `apps/api/src/vault`, reached by one explicit deposit per key. The
 * state is DERIVED at read time from that store rather than written into a
 * budget row, so there is one fact in one place — see `vault.ts` and
 * `strongestKeyState`.
 *
 * `synced` was added by `DOS-cloud-sync` and is **not** that case, which is why
 * it is a fourth value rather than a reuse of the third.
 *
 *   `held-in-cloud` — the server can READ it, because a Vercel Sandbox has to
 *   make the paid call with it. APPS-00 § Web app: "this is the one place keys
 *   leave the user's machine, and it must be stated plainly in the UI."
 *
 *   `synced` — sealed on the device before it left, so the server holds a box
 *   it cannot open and cloud execution cannot use it. It exists so a second Mac
 *   or a phone can obtain the key, and for nothing else.
 *
 * Collapsing them would tell a user their key is available to cloud runs when
 * it is not, which is a lie about where their money can be spent from. Every
 * renderer of this enum is exhaustive so a fifth case cannot slip through an
 * `else`.
 */
export const keyStorageStateSchema = z.enum(['absent', 'held-locally', 'held-in-cloud', 'synced']);
export type KeyStorageState = z.infer<typeof keyStorageStateSchema>;

/**
 * Where a key of this state actually sits, in the words every surface uses.
 *
 * `held-in-cloud` used to read "in the cloud", and that string was the defect.
 * A user who had read the sync disclosure — "we store the sealed box and cannot
 * open it" — would read "in the cloud" as the same posture. They are opposite
 * postures, so the label now carries the fact that separates them. Every state
 * says where the key is AND who can read it, because those are the two things a
 * person is deciding about.
 */
export function keyLocationLabel(state: KeyStorageState): string {
  switch (state) {
    case 'absent':
      return 'no key set';
    case 'held-locally':
      return 'on this device';
    case 'held-in-cloud':
      return 'held for cloud runs — we can read it';
    case 'synced':
      return 'sealed in your account — we cannot read it';
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

/**
 * The row's second line: what this state means for a run, in one sentence.
 *
 * Separate from the label because a chip and a detail line have different
 * budgets. The label answers "where"; this answers "so what", which is the
 * question a person actually has when they are deciding whether to deposit a
 * key.
 */
export function keyStateDetail(state: KeyStorageState): string {
  switch (state) {
    case 'absent':
      return 'Cloud runs for this provider draw on credits, or are refused.';
    case 'held-locally':
      return 'A cloud run cannot reach it. Runs on the Mac that holds it spend it as normal.';
    case 'held-in-cloud':
      return 'A cloud run spends this key, under the budget you set for it.';
    case 'synced':
      return 'Your other devices can obtain it with your passphrase. A cloud run cannot — we cannot open it either.';
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

export const budgetRowSchema = z.object({
  provider: providerSchema,
  providerLabel: z.string().max(60),
  consoleUrl: z.string().max(300),
  optionalNote: z.string().max(200).nullable(),
  keyState: keyStorageStateSchema,
  /** `sk-••••••••••••••••3f9a`, or null when no key is set. NEVER the key. */
  maskedKey: z.string().max(64).nullable(),
  budget: budgetSchema.nullable(),
  settledCents: centsSchema,
  committedCents: centsSchema,
  periodStart: z.number().int(),
  periodEnd: z.number().int(),
  periodLabel: z.string().max(20),
  periodResetLabel: z.string().max(20),
  notice: budgetNoticeSchema,
});
export type BudgetRow = z.infer<typeof budgetRowSchema>;

export const budgetsResponseSchema = z.object({
  rows: z.array(budgetRowSchema).max(32),
  /** Server clock at read time; clients render `now` against it, never their own. */
  now: z.number().int(),
});
export type BudgetsResponse = z.infer<typeof budgetsResponseSchema>;

export const setBudgetRequestSchema = z
  .object({
    limitCents: centsSchema.max(MAX_LIMIT_CENTS),
    // The SELECTABLE set, not the decode vocabulary — a request may only choose
    // a period `periodWindow` can label. See SELECTABLE_BUDGET_PERIODS.
    period: selectableBudgetPeriodSchema.default('calendar-month'),
    warnThreshold: warnThresholdSchema,
  })
  .strict();
export type SetBudgetRequest = z.infer<typeof setBudgetRequestSchema>;

export const setProviderKeyRequestSchema = z
  .object({
    /**
     * The masked display string only. This endpoint records that a key exists
     * on a device and what it looks like; it does not accept key material, and
     * there is deliberately no field it could arrive in.
     *
     * `synced` is accepted here because the state has to be recordable — but a
     * sealed box still travels on `PUT /v1/sync` rather than on this route, so
     * this schema keeps having no field a secret could occupy. `held-in-cloud`
     * stays out: it has no producer, and accepting a state nothing can write
     * would make the wire claim a capability that does not exist.
     */
    maskedKey: z.string().max(64),
    keyState: z.enum(['absent', 'held-locally', 'synced']),
  })
  .strict();
export type SetProviderKeyRequest = z.infer<typeof setProviderKeyRequestSchema>;

export const preflightRequestSchema = z
  .object({
    estimate: z.object({ lowUsd: z.number().min(0), highUsd: z.number().min(0) }),
    requested: z.array(providerSchema).min(1).max(16),
    /**
     * Where the run executes (DOS-credits). **Defaults to `local`.**
     *
     * It is here rather than inferred because it decides *whose money pays*: a
     * run on the user's own Mac spends the user's own keys whether or not this
     * service was ever told about them, and inferring funding from the key
     * record alone would draw credits for a job executing on somebody's laptop.
     * The default is the safe direction — a caller that omits it never silently
     * spends ours.
     */
    execution: runExecutionSchema.default('local'),
  })
  .strict();
export type PreflightRequest = z.infer<typeof preflightRequestSchema>;

export const commitRequestSchema = preflightRequestSchema.extend({
  /** Idempotency key: the run this commitment belongs to. */
  runId: z.string().min(1).max(64),
  /**
   * What this charge BOUGHT, in words. Required (DOS-ledger).
   *
   * This is the field that puts title generation on the billing path rather
   * than only on the reports list. A commit is the moment money moves, and
   * APPS-00 § The ledger is legible requires every transaction row to carry the
   * run's title and one-line summary — so a commit that could omit one would
   * make an unlabelled row representable, and the acceptance criterion would go
   * back to being something a reviewer has to notice.
   *
   * Optional would defeat it. There is always a question to hand at commit
   * time and `labelFromQuestion` turns any question into a valid label with no
   * model call, so "nothing to put here" is never true.
   *
   * The engine and panel that go on the row travel separately, in
   * `recordLedgerEntryRequestSchema`, because they are facts about the run
   * rather than about the money.
   */
  label: runLabelSchema,
}).strict();
export type CommitRequest = z.infer<typeof commitRequestSchema>;

export const settleRequestSchema = z
  .object({
    runId: z.string().min(1).max(64),
    actuals: z
      .array(z.object({ provider: providerSchema, cents: centsSchema }))
      .min(1)
      .max(16),
  })
  .strict();
export type SettleRequest = z.infer<typeof settleRequestSchema>;
