/**
 * Credits: a balance we front, and therefore a balance only a subscriber has.
 *
 * Credits spend **our** provider accounts. That single fact produces every rule
 * in this file, and it is why the gate is not a policy bolted onto a feature:
 *
 * - Only cloud subscribers can add them, because the cloud is the only place we
 *   front provider spend (APPS-00 § Commercial model). A free user on their own
 *   Mac with their own keys has nothing for credits to pay for.
 * - The gate is **stated**, never merely enforced. `creditsViewSchema` is a
 *   union whose gated arm *requires* a reason sentence and has no field a
 *   disabled control could hang from, so a view that greys a button out and
 *   explains nothing is not a value this type can hold.
 * - Credits pay only where a key of the user's does not. `decideFunding` routes
 *   per provider, so a keyed provider keeps its own budget and its own refusal.
 *
 * **This file composes with `./budget` rather than replacing it.** `decideSpend`
 * is called, unmodified, for the key-funded half of a run; nothing here
 * re-implements a budget, re-derives a period, or introduces a second money
 * type. `Cents`, `formatMoney` and `ProviderId` come from `./budget` for the
 * reason its own header gives: two money models in one product is the drift
 * CP §6.10 exists to prevent.
 *
 * Mirrored in `packages/dossier-kit/Sources/DossierKit/Credits.swift`, pinned by
 * `credits.fixtures.json`, which both suites read.
 */

import { z } from 'zod';
import {
  centsSchema,
  decideSpend,
  formatMoney,
  providerDescriptor,
  providerSchema,
  usdToCents,
  type Cents,
  type ProviderId,
  type ProviderStanding,
  type SpendCommitment,
  type SpendRefusal,
  type SpendDecision,
  type KeyStorageState,
} from './budget';
import type { CostBand } from './device';
import { RUN_TIERS, type RunTier } from './lifecycle';
import type { RunExecution } from './run-execution';

// ── the sentences, stated once ───────────────────────────────────────────────

/**
 * Why credits are unavailable, when the entitlement does not say.
 *
 * `CloudEntitlement.unavailableReason` is nullable on the port `DOS-pairing`
 * declared, and a null reason rendered into the gate card would produce exactly
 * the unexplained gate the brief forbids. This is the fallback, verbatim from
 * the macOS mock's "Not subscribed" card.
 */
export const CREDITS_GATE_REASON =
  'Credits need a cloud subscription, because they spend our provider accounts rather than yours.';

/** On the balance card, under a hairline. The mock's own sentence. */
export const CREDITS_SPEND_RULE = 'Credits are spent only when no key of yours covers the run.';

/**
 * Both answers to the brief's first open question, in one line on the panel.
 *
 * Stated rather than buried in terms: an expiry a user discovers after the fact
 * is the shape of a complaint, and so is a refund policy discovered at the
 * point of asking for one.
 */
export const CREDITS_TERMS_NOTE =
  'Credits do not expire. They are not refundable once bought — they buy provider capacity we pay for.';

/**
 * What `startTopUp` says when no payment provider is wired.
 *
 * It refuses. It does **not** grant credits, and there is no development
 * shortcut that does: a top-up button that adds $25 to a balance while charging
 * nobody reports success for work it never did, which BP §26 names as shipping
 * a broken feature as a working one.
 */
export const PAYMENTS_NOT_CONNECTED =
  'Card payments are not connected yet, so credits cannot be bought here. Nothing has been charged.';

// ── the balance ──────────────────────────────────────────────────────────────

/**
 * What is stored, from which everything else is derived.
 *
 * Three running totals rather than one balance, for the same reason the budget
 * keeps `settledCents` and `committedCents` apart: an estimate reserved before
 * a paid call is money the account no longer has, and a single figure cannot
 * tell a user why the number they can spend is lower than the number they
 * bought.
 */
export const creditLedgerSchema = z.object({
  /** Everything ever granted by a confirmed payment. Only ever goes up. */
  grantedCents: centsSchema,
  /** Reconciled actuals. */
  settledCents: centsSchema,
  /** Reserved by runs in flight, at the estimate band's HIGH end. */
  committedCents: centsSchema,
});
export type CreditLedger = z.infer<typeof creditLedgerSchema>;

export const creditBalanceSchema = z.object({
  /** Granted minus settled. What has been bought and not yet spent. */
  balanceCents: centsSchema,
  /** Reserved by runs in flight. */
  committedCents: centsSchema,
  /** Balance minus commitments. **The number a new run is checked against.** */
  availableCents: centsSchema,
  grantedCents: centsSchema,
});
export type CreditBalance = z.infer<typeof creditBalanceSchema>;

/**
 * The position, pure.
 *
 * Clamped at zero rather than allowed negative. A negative available balance is
 * not a state this system can reach — a commitment is refused before it is
 * written — so representing one would only let an arithmetic slip elsewhere
 * render as a debt the user does not owe.
 */
export function creditPositionOf(ledger: CreditLedger): CreditBalance {
  const balanceCents = Math.max(0, ledger.grantedCents - ledger.settledCents);
  return {
    balanceCents,
    committedCents: ledger.committedCents,
    availableCents: Math.max(0, balanceCents - ledger.committedCents),
    grantedCents: ledger.grantedCents,
  };
}

// ── what a balance buys, as a band ───────────────────────────────────────────

/**
 * What a tier costs, canonically.
 *
 * The same two bands the composer's "Before you spend" card shows and the same
 * ones `apps/api`'s `estimateFor` used locally before this existed. Two copies
 * of a money constant is how the runs estimate on this screen and the estimate
 * on the composer come to disagree for the same account.
 */
export const TIER_ESTIMATES: Readonly<Record<RunTier, CostBand>> = {
  fast: { lowUsd: 1, highUsd: 3 },
  max: { lowUsd: 3, highUsd: 7 },
};

export function tierEstimate(tier: RunTier): CostBand {
  return TIER_ESTIMATES[tier];
}

/**
 * `≈ 8–24 fast runs, or 3–8 max runs` — a band, because it is a prediction.
 *
 * The balance itself is exact, because it is a fact. What that balance *buys*
 * is a forecast about future spend, and DESIGN.md's "costs are estimate bands,
 * never quotes" governs everything before spend. Deriving it from
 * `TIER_ESTIMATES` is the only way this line and the composer's cost card agree
 * for one account.
 *
 * **The macOS mock writes `≈ 6–24 fast runs, or 3–8 max runs` for $24.80.** The
 * max half is exactly derivable — `⌊24.80/7⌋ = 3`, `⌊24.80/3⌋ = 8` — and the
 * fast half is not: the `~$1–3` band the composer states gives `⌊24.80/3⌋ = 8`,
 * not 6. The rule is followed and the mock's number is corrected in the same
 * change, because a hand-written figure that cannot be reproduced from the
 * product's own bands would make this line wrong for every balance but one.
 */
export function runsEstimate(availableCents: Cents): string {
  const phrases: string[] = [];

  for (const tier of RUN_TIERS) {
    const band = TIER_ESTIMATES[tier];
    const most = Math.floor(availableCents / usdToCents(band.lowUsd));
    if (most < 1) continue;
    const fewest = Math.floor(availableCents / usdToCents(band.highUsd));
    phrases.push(
      fewest < 1
        ? `up to ${most} ${tier} ${most === 1 ? 'run' : 'runs'}`
        : `${fewest}–${most} ${tier} runs`,
    );
  }

  // Not "0 runs". A balance that cannot buy the cheapest run is a fact about
  // what to do next, and a zero in a band reads as an arithmetic result rather
  // than as an answer.
  if (phrases.length === 0) return NOT_ENOUGH_FOR_A_RUN;
  return `≈ ${phrases.join(', or ')}`;
}

export const NOT_ENOUGH_FOR_A_RUN = 'Not enough for a run yet';

// ── top-up options, with the accent budget made structural ───────────────────

export const topUpEmphasisSchema = z.enum(['primary', 'ghost']);
export type TopUpEmphasis = z.infer<typeof topUpEmphasisSchema>;

export const topUpOptionSchema = z.object({
  cents: centsSchema.min(100),
  /** `+ $25`, compact — the mock drops a zero fraction on a whole amount. */
  label: z.string().max(20),
  emphasis: topUpEmphasisSchema,
});
export type TopUpOption = z.infer<typeof topUpOptionSchema>;

/**
 * Exactly one option is filled, and the type says so.
 *
 * DESIGN.md's accent budget allows **one proof-red filled moment per viewport**
 * and the macOS mock spends this screen's on `+ $100`. A list of three primary
 * buttons is the single easiest way to break that rule, and it would pass every
 * other check in the repo. So the list is validated, not merely written
 * carefully — the same discipline that gives `MeterStyle` no red case.
 */
export const topUpOptionsSchema = z
  .array(topUpOptionSchema)
  .min(1)
  .max(4)
  .superRefine((options, ctx) => {
    const filled = options.filter((option) => option.emphasis === 'primary').length;
    if (filled !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: `the accent budget allows exactly one filled top-up; found ${filled}`,
      });
    }
  });

/** The mock's three amounts, in its order, with its emphasis. */
export const TOP_UP_OPTIONS: readonly TopUpOption[] = [
  { cents: 2_500, label: '+ $25', emphasis: 'ghost' },
  { cents: 5_000, label: '+ $50', emphasis: 'ghost' },
  { cents: 10_000, label: '+ $100', emphasis: 'primary' },
] as const;

// ── plans, disclosed on both surfaces ────────────────────────────────────────

export const planPriceSchema = z.object({
  surface: z.enum(['web', 'app-store']),
  label: z.string().max(20),
  /** `$12 / mo`. */
  price: z.string().max(20),
});
export type PlanPrice = z.infer<typeof planPriceSchema>;

/** APPS-00: the App Store price carries +15% to absorb Apple's cut. */
export const APP_STORE_UPLIFT = 1.15;
export const WEB_PLAN_MONTHLY_CENTS = 1_200;
export const APP_STORE_PLAN_MONTHLY_CENTS = Math.round(WEB_PLAN_MONTHLY_CENTS * APP_STORE_UPLIFT);

/**
 * Both prices, always, on both surfaces.
 *
 * APPS-00 requires the App Store's higher price to be *disclosed on the web*
 * rather than hidden from web buyers, and the mock draws both rows on the Mac.
 * Showing a surface only its own price is the omission this constant prevents.
 */
export const PLAN_PRICES: readonly PlanPrice[] = [
  { surface: 'web', label: 'Web', price: `${formatMoney(WEB_PLAN_MONTHLY_CENTS, 'compact')} / mo` },
  {
    surface: 'app-store',
    label: 'App Store',
    price: `${formatMoney(APP_STORE_PLAN_MONTHLY_CENTS, 'exact')} / mo`,
  },
] as const;

export const APPLE_CUT_NOTE =
  "The App Store price carries Apple’s cut. One subscription entitles you on every surface.";

export const SEE_PLANS_ACTION = 'See plans';

// ── the view: a union, so an unexplained gate cannot be rendered ─────────────

/**
 * What the Credits surface shows, decided on the server and rendered by three
 * clients.
 *
 * The `not-subscribed` arm has **no balance, no top-up list and no `disabled`
 * flag**, and its `reason` is `.min(1)`. There is therefore no value of this
 * type that renders a dead control, and none that renders a gate with nothing
 * to read — which is the brief's first acceptance criterion, held by the type
 * rather than by a reviewer noticing.
 *
 * The macOS mock draws both cards side by side because a mock's job is to show
 * every state at once. The product shows one: a `$0.00` balance offered to
 * somebody who cannot have one is the disabled control in a different hat.
 */
export const creditsViewSchema = z.discriminatedUnion('access', [
  z.object({
    access: z.literal('entitled'),
    balance: creditBalanceSchema,
    /** `$24.80`, exact — a balance is a fact. */
    balanceText: z.string().max(20),
    /** `≈ 8–24 fast runs, or 3–8 max runs` — a band, because it is a forecast. */
    runsEstimate: z.string().max(80),
    topUps: topUpOptionsSchema,
    spendRule: z.string().min(1).max(200),
    termsNote: z.string().min(1).max(200),
  }),
  z.object({
    access: z.literal('not-subscribed'),
    /** Never blank. This is the whole of "stated, not disabled". */
    reason: z.string().min(1).max(300),
    plans: z.array(planPriceSchema).min(1).max(4),
    appleNote: z.string().min(1).max(200),
    action: z.string().min(1).max(40),
  }),
]);
export type CreditsView = z.infer<typeof creditsViewSchema>;

/**
 * Build the view from the entitlement and the position.
 *
 * `unavailableReason` being null is the case this exists for: the port allows
 * it, and a null rendered into the card is the unexplained gate. The fallback
 * is applied here, once, rather than in each of three clients.
 */
export function creditsViewOf(input: {
  entitled: boolean;
  unavailableReason: string | null;
  ledger: CreditLedger;
}): CreditsView {
  if (!input.entitled) {
    const reason = input.unavailableReason?.trim();
    return {
      access: 'not-subscribed',
      reason: reason !== undefined && reason.length > 0 ? reason : CREDITS_GATE_REASON,
      plans: [...PLAN_PRICES],
      appleNote: APPLE_CUT_NOTE,
      action: SEE_PLANS_ACTION,
    };
  }

  const balance = creditPositionOf(input.ledger);
  return {
    access: 'entitled',
    balance,
    balanceText: formatMoney(balance.availableCents, 'exact'),
    runsEstimate: runsEstimate(balance.availableCents),
    topUps: [...TOP_UP_OPTIONS],
    spendRule: CREDITS_SPEND_RULE,
    termsNote: CREDITS_TERMS_NOTE,
  };
}

// ── routing: which money pays, per provider ──────────────────────────────────

export const fundingSourceSchema = z.enum(['key', 'credits']);
export type FundingSource = z.infer<typeof fundingSourceSchema>;

/**
 * "Credits are spent only when no key of the user's covers the run", read
 * literally — with the second half of the sentence, which is that credits only
 * exist where **we** front the spend.
 *
 * **Three conditions, and each one earns its place.**
 *
 * - The run executes in the **cloud**. On the user's own Mac their own keys are
 *   what runs the job, whether or not the cloud was ever told about them —
 *   `keyState` is what this service has been *told*, not what exists. Inferring
 *   funding from the record alone would draw credits for a run executing on
 *   somebody's laptop against a key we never saw, which is the wrong money
 *   entirely and the reason this parameter exists rather than being derived.
 * - **No key is held.** A key exists → the key pays, under its own budget, and a
 *   breached budget refuses. **Credits never pay around a ceiling the user set:**
 *   that would override two of the user's own decisions at once — the limit they
 *   chose and the money they bought — and turn a budget refusal into a
 *   suggestion.
 * - The account is **entitled**. Defence in depth rather than the primary guard:
 *   the dispatch guard already refuses a cloud run without a subscription, so an
 *   unentitled cloud run should be unreachable. Checking here means a future
 *   caller that skips that guard is refused rather than funded.
 *
 * So `key` means "the user's own provider account pays" and `credits` means
 * "ours does". It is about whose money moves.
 */
export function fundingFor(
  keyState: KeyStorageState,
  execution: RunExecution,
  entitled: boolean,
): FundingSource {
  return execution === 'cloud' && keyState === 'absent' && entitled ? 'credits' : 'key';
}

/**
 * A cloud run with no key and no subscription can be funded by nobody.
 *
 * Distinct from `fundingFor` returning `key`, which for a local run is the
 * truth. Here there is no key for us to use and no entitlement for us to spend
 * against, so the run is refused — and refused with the gate's own sentence,
 * because "add a key or subscribe" is the actionable part.
 */
export function isUnfundable(
  keyState: KeyStorageState,
  execution: RunExecution,
  entitled: boolean,
): boolean {
  return execution === 'cloud' && keyState === 'absent' && !entitled;
}

export const creditRefusalSchema = z.object({
  /** Which providers had no key and therefore needed credits. */
  providers: z.array(providerSchema).min(1).max(16),
  estimateLowCents: centsSchema,
  estimateHighCents: centsSchema,
  /** High end × the number of credit-funded providers. */
  requiredCents: centsSchema,
  availableCents: centsSchema,
  /**
   * Reserved by runs already in flight.
   *
   * A named field rather than a number folded into the remainder, because "you
   * have $2.40" and "you have $2.40 because $4.60 is committed to the run you
   * started ninety seconds ago" are different facts, and only the second is
   * actionable. This is the brief's "with the committed amount stated".
   */
  committedCents: centsSchema,
  message: z.string().max(400),
});
export type CreditRefusal = z.infer<typeof creditRefusalSchema>;

export const creditGateRefusalSchema = z.object({
  providers: z.array(providerSchema).min(1).max(16),
  reason: z.string().min(1).max(300),
  message: z.string().max(400),
});
export type CreditGateRefusal = z.infer<typeof creditGateRefusalSchema>;

/**
 * Every way a run can be refused, in one list.
 *
 * A union rather than three parallel arrays: the caller renders whatever it is
 * given without knowing which combination it holds, and a run refused by both a
 * budget and a balance says both — the same reason `decideSpend` reports every
 * offending provider rather than only the first.
 *
 * The `not-subscribed` arm fires on exactly one situation and it is a real one:
 * a **cloud** run naming a provider with no key, on an account with no
 * subscription. Nobody can fund that — there is no key for us to use and no
 * entitlement to spend against — and the honest answer names both ways out.
 */
export const fundingRefusalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('budget'), refusal: z.custom<SpendRefusal>() }),
  z.object({ kind: z.literal('credits'), refusal: creditRefusalSchema }),
  z.object({ kind: z.literal('not-subscribed'), refusal: creditGateRefusalSchema }),
]);
export type FundingRefusal = z.infer<typeof fundingRefusalSchema>;

/**
 * The sentence a refusal renders, without the caller narrowing by hand.
 *
 * Both arms carry a stated `message` and neither reconstructs one from a code,
 * so every surface — the run composer, the app MCP tool result, the Mac's card
 * — prints the same words for the same event. Reaching into the arm at each
 * call site is how three of them would end up printing two.
 */
export function fundingRefusalMessage(refusal: FundingRefusal): string {
  switch (refusal.kind) {
    case 'budget':
      return refusal.refusal.message;
    case 'credits':
      return refusal.refusal.message;
    case 'not-subscribed':
      return refusal.refusal.message;
    default: {
      const _exhaustive: never = refusal;
      return _exhaustive;
    }
  }
}

/** Which providers a refusal is about. Same reasoning as the message. */
export function fundingRefusalProviders(refusal: FundingRefusal): ProviderId[] {
  switch (refusal.kind) {
    case 'budget':
      return [refusal.refusal.provider];
    case 'credits':
      return refusal.refusal.providers;
    case 'not-subscribed':
      return refusal.refusal.providers;
    default: {
      const _exhaustive: never = refusal;
      return _exhaustive;
    }
  }
}

export type FundingAllocation = { provider: ProviderId; source: FundingSource; cents: Cents };

export type FundingDecision =
  | {
      ok: true;
      /** Per provider, so the ledger row's `charges` can be built from it. */
      allocations: FundingAllocation[];
      /** The key-funded half, in `decideSpend`'s own shape. */
      commitments: SpendCommitment[];
      /** What to reserve against the one balance. Zero when no credits are used. */
      creditCents: Cents;
    }
  | {
      ok: false;
      refusals: FundingRefusal[];
      /** Always false. Nothing ran, so nothing was charged. */
      charged: false;
      message: string;
    };

export type CreditStanding = {
  entitled: boolean;
  unavailableReason: string | null;
  balance: CreditBalance;
};

/**
 * Would this run fit, and out of whose money? Decided before the paid call.
 *
 * **Composes with `decideSpend`; does not replace it.** The requested providers
 * are partitioned by whether a key is held; the keyed half is handed to
 * `decideSpend` verbatim, so every budget rule, every fixture and every refusal
 * sentence merged in `DOS-keys-budgets` is untouched. Only the unkeyed half is
 * new, and it is checked against the balance **in aggregate** — there is one
 * balance, so three unkeyed providers at $7 each need $21, and checking each
 * one against the same $10 would pass all three.
 */
export function decideFunding(input: {
  standings: ProviderStanding[];
  /** Per provider, from the budget rows. A provider absent here has no key. */
  keyStates: Partial<Record<ProviderId, KeyStorageState>>;
  credits: CreditStanding;
  estimate: CostBand;
  requested: ProviderId[];
  /** Defaults to `local`: a caller that does not say never spends our money. */
  execution?: RunExecution;
}): FundingDecision {
  const estimateLowCents = usdToCents(input.estimate.lowUsd);
  const estimateHighCents = usdToCents(input.estimate.highUsd);

  // Deduplicated for the same reason `standingsFor` deduplicates: a run naming
  // one provider twice must reserve once.
  const unique = [...new Set(input.requested)];
  const execution = input.execution ?? 'local';
  const keyed: ProviderId[] = [];
  const credited: ProviderId[] = [];
  const unfundable: ProviderId[] = [];
  for (const provider of unique) {
    const state = input.keyStates[provider] ?? 'absent';
    if (isUnfundable(state, execution, input.credits.entitled)) {
      unfundable.push(provider);
      continue;
    }
    (fundingFor(state, execution, input.credits.entitled) === 'key' ? keyed : credited).push(
      provider,
    );
  }

  const refusals: FundingRefusal[] = [];

  if (unfundable.length > 0) {
    const reason = input.credits.unavailableReason?.trim();
    const stated = reason !== undefined && reason.length > 0 ? reason : CREDITS_GATE_REASON;
    refusals.push({
      kind: 'not-subscribed',
      refusal: {
        providers: unfundable,
        reason: stated,
        message:
          `${namesOf(unfundable)} ${unfundable.length === 1 ? 'has' : 'have'} no key stored for ` +
          `cloud runs, and ${lowerFirst(stated)}`,
      },
    });
  }

  const budget: SpendDecision =
    keyed.length > 0
      ? decideSpend({ standings: input.standings, estimate: input.estimate, requested: keyed })
      : { ok: true, commitments: [] };
  if (!budget.ok) {
    for (const refusal of budget.refusals) refusals.push({ kind: 'budget', refusal });
  }

  const requiredCents = estimateHighCents * credited.length;

  if (credited.length > 0 && requiredCents > input.credits.balance.availableCents) {
    refusals.push({
      kind: 'credits',
      refusal: {
        providers: credited,
        estimateLowCents,
        estimateHighCents,
        requiredCents,
        availableCents: input.credits.balance.availableCents,
        committedCents: input.credits.balance.committedCents,
        message: creditRefusalMessage({
          estimateLowCents,
          estimateHighCents,
          availableCents: input.credits.balance.availableCents,
          committedCents: input.credits.balance.committedCents,
        }),
      },
    });
  }

  if (refusals.length > 0) {
    return { ok: false, refusals, charged: false, message: headlineFor(refusals) };
  }

  const commitments = budget.ok ? budget.commitments : [];
  const allocations: FundingAllocation[] = [
    ...commitments.map((commitment) => ({
      provider: commitment.provider,
      source: 'key' as const,
      cents: commitment.cents,
    })),
    ...credited.map((provider) => ({
      provider,
      source: 'credits' as const,
      cents: estimateHighCents,
    })),
  ];

  return { ok: true, allocations, commitments, creditCents: requiredCents };
}

/**
 * The sentence the refusal card renders. Stated, never reconstructed from a
 * code, in the same register as `decideSpend`'s own refusal.
 */
export function creditRefusalMessage(input: {
  estimateLowCents: Cents;
  estimateHighCents: Cents;
  availableCents: Cents;
  committedCents: Cents;
}): string {
  const band =
    `Estimated ${formatMoney(input.estimateLowCents, 'compact')}–` +
    `${formatMoney(input.estimateHighCents, 'compact').replace('$', '')}`;
  const committed =
    input.committedCents > 0
      ? ` and ${formatMoney(input.committedCents)} is already committed to runs in flight`
      : '';
  return (
    `${band}; ${formatMoney(input.availableCents)} of your credit balance is available` +
    `${committed}. Nothing has been charged.`
  );
}

function namesOf(providers: ProviderId[]): string {
  const names = providers.map((provider) => providerDescriptor(provider).label);
  if (names.length === 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function headlineFor(refusals: FundingRefusal[]): string {
  const budget = refusals.filter((refusal) => refusal.kind === 'budget');
  const hasCredits = refusals.some((refusal) => refusal.kind === 'credits');
  const hasGate = refusals.some((refusal) => refusal.kind === 'not-subscribed');

  const parts: string[] = [];
  if (hasGate) parts.push('needs a key or a subscription');
  if (budget.length > 0) {
    const names = budget.map((entry) => (entry.refusal as SpendRefusal).providerLabel);
    parts.push(
      names.length === 1
        ? `would exceed the ${names[0]} budget`
        : `would exceed the ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} budgets`,
    );
  }
  if (hasCredits) parts.push('needs more credits than are available');

  // Never only the first. A run refused twice that names one reason sends a
  // user to raise one limit and be refused again by the other, which reads as
  // the product being broken rather than as a second guard doing its job.
  return `This run ${parts.join(', and ')}`;
}

// ── the wire ─────────────────────────────────────────────────────────────────

export const creditsResponseSchema = z.object({
  view: creditsViewSchema,
  /** Server clock at read time; clients render against it, never their own. */
  now: z.number().int(),
});
export type CreditsResponse = z.infer<typeof creditsResponseSchema>;

export const startTopUpRequestSchema = z
  .object({
    /** Must be one of `TOP_UP_OPTIONS`. Validated by `isTopUpAmount`. */
    cents: centsSchema.min(100).max(1_000_000),
  })
  .strict();
export type StartTopUpRequest = z.infer<typeof startTopUpRequestSchema>;

/**
 * Only the offered amounts. An arbitrary integer from a request body is a
 * price the UI never showed, and a checkout for it is a charge the user did not
 * agree to.
 */
export function isTopUpAmount(cents: Cents): boolean {
  return TOP_UP_OPTIONS.some((option) => option.cents === cents);
}

export const topUpHandoffSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** Where the browser or the app goes to pay. Never rendered as text. */
    checkoutUrl: z.string().max(2000),
    purchaseId: z.string().min(1).max(64),
  }),
  z.object({
    ok: z.literal(false),
    /** Stated. A top-up that cannot proceed says why, and charges nothing. */
    message: z.string().min(1).max(400),
  }),
]);
export type TopUpHandoff = z.infer<typeof topUpHandoffSchema>;

/**
 * The grant. **The only thing that raises a balance**, and it is reachable only
 * from a verified payment.
 *
 * Idempotent on `purchaseId`, because a payment webhook is retried on any
 * non-2xx and on a timeout: four deliveries of one payment grant once.
 */
export const grantCreditsRequestSchema = z
  .object({
    purchaseId: z.string().min(1).max(64),
    cents: centsSchema.min(1).max(1_000_000),
    at: z.number().int(),
  })
  .strict();
export type GrantCreditsRequest = z.infer<typeof grantCreditsRequestSchema>;
