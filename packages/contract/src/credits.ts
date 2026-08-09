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
/**
 * Can the thing that will execute this run actually reach this key?
 *
 * **The question `fundingFor` used to ask was "is there a key", and for a cloud
 * run that is the wrong question.** Two of the four states record a key that
 * exists and that a Vercel Sandbox cannot obtain:
 *
 * - `held-locally` — it is in a Mac's Keychain. The sandbox is not that Mac.
 * - `synced` — it is sealed with a passphrase that never left that Mac, so the
 *   server holds a box it cannot open. `DOS-cloud-sync` built it that way on
 *   purpose and `sync-crypto.ts` says so.
 *
 * Only `held-in-cloud` is reachable from the cloud, which is the entire reason
 * that state exists and now has a producer (`vault.ts`).
 *
 * For a `local` run every non-`absent` state is reachable: the run executes on
 * the user's own Mac, which holds its own key whether or not this service was
 * ever told about it. `absent` is reachable there too, for the same reason —
 * the record is what we were told, not what exists — which is why the caller
 * still routes `absent` + `local` to `key`.
 */
export function isKeyReachable(state: KeyStorageState, execution: RunExecution): boolean {
  if (execution === 'local') return true;
  switch (state) {
    case 'held-in-cloud':
      return true;
    case 'held-locally':
    case 'synced':
    case 'absent':
      return false;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

/**
 * A cloud run naming a key that exists and cannot be reached from the cloud.
 *
 * Distinct from `isUnfundable`, which is about having no key at all. Here the
 * user HAS a key and reasonably believes it is what pays — it is simply
 * somewhere the sandbox cannot get to.
 *
 * **Refused rather than routed to credits, deliberately.** Credits exist
 * because we front the spend where the user has no key; drawing them here would
 * spend our money on behalf of somebody who thinks their own key is paying,
 * which is the same override `decideFunding` already refuses for a breached
 * budget. The honest answer names both ways out.
 */
export function isKeyStranded(
  keyState: KeyStorageState,
  execution: RunExecution,
): boolean {
  return execution === 'cloud' && keyState !== 'absent' && !isKeyReachable(keyState, execution);
}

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
 * A cloud run naming a key the cloud cannot reach.
 *
 * Two ways that happens and they need different sentences, so the reason is
 * carried rather than inferred:
 *
 * - `stranded` — the key exists somewhere the sandbox is not. A Keychain on a
 *   Mac, or a sealed box we cannot open.
 * - `revoked` — the key was in the vault and its ciphertext was destroyed.
 *
 * `keyState` travels with it because the sentence differs again between "on
 * this Mac" and "sealed in your account", and a client reconstructing that from
 * a code would be the second copy of a rule this package exists to hold once.
 */
export const keyUnreachableRefusalSchema = z.object({
  providers: z.array(providerSchema).min(1).max(16),
  reason: z.enum(['stranded', 'revoked']),
  message: z.string().max(400),
});
export type KeyUnreachableRefusal = z.infer<typeof keyUnreachableRefusalSchema>;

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
 *
 * The `key-unreachable` arm is its near neighbour and is not the same thing: a
 * key EXISTS and the cloud cannot get to it. Credits deliberately do not step
 * in, because the user has a key and believes it is paying (`isKeyStranded`).
 */
export const fundingRefusalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('budget'), refusal: z.custom<SpendRefusal>() }),
  z.object({ kind: z.literal('credits'), refusal: creditRefusalSchema }),
  z.object({ kind: z.literal('not-subscribed'), refusal: creditGateRefusalSchema }),
  z.object({ kind: z.literal('key-unreachable'), refusal: keyUnreachableRefusalSchema }),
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
    case 'key-unreachable':
      return refusal.refusal.message;
    default: {
      const _exhaustive: never = refusal;
      return _exhaustive;
    }
  }
}

/**
 * Which `StartRefusal.kind` a funding refusal becomes.
 *
 * The mapping lives here, once, because `RunsService.start` used to hardcode
 * `'budget'` for **every** funding refusal — so a run refused for having no key
 * and no subscription arrived at the client labelled as a spend refusal, and
 * `'no-keys'` was a case `run-cards.ts` rendered and nothing produced. That is
 * the same shape of defect as `held-in-cloud` having no producer, one layer up.
 *
 * `key-unreachable` maps to its own kind rather than to either neighbour: the
 * budget card would tell somebody to raise a limit nothing touched, and the
 * no-keys card's way out is buying credits, which is exactly what this refusal
 * declines to do on the user's behalf.
 */
export function startRefusalKind(
  refusal: FundingRefusal,
): 'budget' | 'no-keys' | 'key-unreachable' {
  switch (refusal.kind) {
    case 'budget':
    case 'credits':
      return 'budget';
    case 'not-subscribed':
      return 'no-keys';
    case 'key-unreachable':
      return 'key-unreachable';
    default: {
      const _exhaustive: never = refusal;
      return _exhaustive;
    }
  }
}

/**
 * The kind for a whole decision, when several refusals arrive together.
 *
 * The most specific one wins, so a run refused for both an unreachable key and
 * a breached budget is not shown a card telling it to raise a limit it cannot
 * reach anyway. A refusal that names one reason sends a user round twice, and
 * this picks which reason the CARD leads with — the message still names them
 * all (`headlineFor`).
 */
export function startRefusalKindFor(
  refusals: FundingRefusal[],
): 'budget' | 'no-keys' | 'key-unreachable' {
  const kinds = refusals.map(startRefusalKind);
  if (kinds.includes('key-unreachable')) return 'key-unreachable';
  if (kinds.includes('no-keys')) return 'no-keys';
  return 'budget';
}

/** Which providers a refusal is about. Same reasoning as the message. */
export function fundingRefusalProviders(refusal: FundingRefusal): ProviderId[] {
  switch (refusal.kind) {
    case 'budget':
      return [refusal.refusal.provider];
    case 'credits':
      return refusal.refusal.providers;
    case 'not-subscribed':
    case 'key-unreachable':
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
  /**
   * Providers whose vaulted key was revoked.
   *
   * A vault fact rather than a storage-location one, which is why it arrives
   * beside `keyStates` instead of as a fifth `KeyStorageState`. Collapsing it
   * into the enum would make "where is this key" and "was it withdrawn" the
   * same question, and they are not — a revoked key can still be on a Mac.
   */
  revoked?: ProviderId[];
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
  const revoked = new Set(input.revoked ?? []);
  const keyed: ProviderId[] = [];
  const credited: ProviderId[] = [];
  const unfundable: ProviderId[] = [];
  const stranded: ProviderId[] = [];
  const withdrawn: ProviderId[] = [];
  for (const provider of unique) {
    const state = input.keyStates[provider] ?? 'absent';
    // Revocation is checked before anything else, because it is the one fact
    // that outranks the record: a provider whose vaulted key was destroyed may
    // still read `held-locally` from a Mac, and a cloud run must not be told
    // that Mac's key will pay.
    if (execution === 'cloud' && revoked.has(provider)) {
      withdrawn.push(provider);
      continue;
    }
    if (isKeyStranded(state, execution)) {
      stranded.push(provider);
      continue;
    }
    if (isUnfundable(state, execution, input.credits.entitled)) {
      unfundable.push(provider);
      continue;
    }
    (fundingFor(state, execution, input.credits.entitled) === 'key' ? keyed : credited).push(
      provider,
    );
  }

  const refusals: FundingRefusal[] = [];

  if (stranded.length > 0) {
    refusals.push({
      kind: 'key-unreachable',
      refusal: {
        providers: stranded,
        reason: 'stranded',
        message: strandedMessage(stranded, input.keyStates),
      },
    });
  }

  if (withdrawn.length > 0) {
    refusals.push({
      kind: 'key-unreachable',
      refusal: {
        providers: withdrawn,
        reason: 'revoked',
        message: `${namesOf(withdrawn)} ${withdrawn.length === 1 ? 'was' : 'were'} revoked, so a cloud run cannot use ${withdrawn.length === 1 ? 'it' : 'them'}. Deposit again, or remove ${withdrawn.length === 1 ? 'it' : 'them'} from your account to use credits instead.`,
      },
    });
  }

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

/**
 * The sentence for a key the cloud cannot reach.
 *
 * Where the key actually is decides the wording, because the two cases have
 * different ways out. A Keychain key can be run against on that Mac; a sealed
 * key cannot be opened by anyone but the person with the passphrase, so
 * suggesting a Mac would be the wrong advice for someone whose only copy is the
 * box. Both may deposit.
 */
function strandedMessage(
  providers: ProviderId[],
  keyStates: Partial<Record<ProviderId, KeyStorageState>>,
): string {
  const names = namesOf(providers);
  const one = providers.length === 1;
  const allSealed = providers.every((provider) => keyStates[provider] === 'synced');
  const where = allSealed
    ? `${one ? 'is' : 'are'} sealed in your account, and we cannot open ${one ? 'it' : 'them'}`
    : `${one ? 'is' : 'are'} on a Mac, and a cloud run cannot reach ${one ? 'it' : 'them'}`;
  const out = allSealed
    ? `Hold ${one ? 'it' : 'them'} for cloud runs, or run this on a Mac that has unlocked ${one ? 'it' : 'them'}.`
    : `Hold ${one ? 'it' : 'them'} for cloud runs, or run this on the Mac that has ${one ? 'it' : 'them'}.`;
  return `Your ${names} ${one ? 'key' : 'keys'} ${where}. ${out}`;
}

function headlineFor(refusals: FundingRefusal[]): string {
  const budget = refusals.filter((refusal) => refusal.kind === 'budget');
  const hasCredits = refusals.some((refusal) => refusal.kind === 'credits');
  const hasGate = refusals.some((refusal) => refusal.kind === 'not-subscribed');
  const stranded = refusals.some(
    (refusal) => refusal.kind === 'key-unreachable' && refusal.refusal.reason === 'stranded',
  );
  const revoked = refusals.some(
    (refusal) => refusal.kind === 'key-unreachable' && refusal.refusal.reason === 'revoked',
  );

  const parts: string[] = [];
  // Before the gate, because it is the more specific fact: a user with a key
  // the cloud cannot reach who is told "needs a key or a subscription" would
  // reasonably reply that they have a key.
  if (stranded) parts.push('needs a key the cloud can reach');
  if (revoked) parts.push('names a key you revoked');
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
