import { describe, expect, it } from 'vitest';
import fixtures from './credits.fixtures.json';
import {
  APPLE_CUT_NOTE,
  APP_STORE_PLAN_MONTHLY_CENTS,
  CREDITS_GATE_REASON,
  CREDITS_SPEND_RULE,
  CREDITS_TERMS_NOTE,
  NOT_ENOUGH_FOR_A_RUN,
  PAYMENTS_NOT_CONNECTED,
  PLAN_PRICES,
  TIER_ESTIMATES,
  TOP_UP_OPTIONS,
  WEB_PLAN_MONTHLY_CENTS,
  creditPositionOf,
  creditsViewOf,
  creditsViewSchema,
  decideFunding,
  fundingFor,
  isKeyReachable,
  isKeyStranded,
  isTopUpAmount,
  isUnfundable,
  runsEstimate,
  startRefusalKind,
  startRefusalKindFor,
  startTopUpRequestSchema,
  topUpHandoffSchema,
  topUpOptionsSchema,
  type CreditLedger,
  type FundingDecision,
  type TopUpOption,
} from './credits';
import type { RunExecution } from './run-execution';
import { startRefusalSchema } from './lifecycle';
import { formatMoney, type KeyStorageState, type ProviderId, type ProviderStanding } from './budget';

// ── the arithmetic and the band ──────────────────────────────────────────────

describe('the balance, and what it buys', () => {
  it.each(fixtures.balances)('$name', (row) => {
    const position = creditPositionOf(row.ledger as CreditLedger);
    expect(position.balanceCents).toBe(row.balanceCents);
    expect(position.committedCents).toBe(row.committedCents);
    expect(position.availableCents).toBe(row.availableCents);
    expect(formatMoney(position.availableCents, 'exact')).toBe(row.balanceText);
    expect(runsEstimate(position.availableCents)).toBe(row.runsEstimate);
  });

  it('never reports a negative available balance', () => {
    // A commitment is refused before it is written, so a negative available
    // balance is unreachable. Representing one would only let a slip elsewhere
    // render as a debt the user does not owe.
    const position = creditPositionOf({ grantedCents: 0, settledCents: 900, committedCents: 900 });
    expect(position.balanceCents).toBe(0);
    expect(position.availableCents).toBe(0);
  });

  it('states a shortfall rather than printing a zero band', () => {
    expect(runsEstimate(0)).toBe(NOT_ENOUGH_FOR_A_RUN);
    expect(runsEstimate(99)).toBe(NOT_ENOUGH_FOR_A_RUN);
    expect(runsEstimate(2480)).not.toContain('0–');
  });

  it('derives the band from the same tier estimates the composer shows', () => {
    // Two copies of a money constant is how this screen and the composer's cost
    // card come to disagree for one account.
    expect(TIER_ESTIMATES.fast).toEqual({ lowUsd: 1, highUsd: 3 });
    expect(TIER_ESTIMATES.max).toEqual({ lowUsd: 3, highUsd: 7 });
  });
});

// ── the gate: stated, never a disabled control ───────────────────────────────

describe('the gate is a union arm, so it cannot be rendered without a reason', () => {
  const ledger: CreditLedger = { grantedCents: 5000, settledCents: 2520, committedCents: 0 };

  it('gives an entitled account a balance, a band, top-ups and the spend rule', () => {
    const view = creditsViewOf({ entitled: true, unavailableReason: null, ledger });
    expect(view.access).toBe('entitled');
    if (view.access !== 'entitled') throw new Error('unreachable');
    expect(view.balanceText).toBe('$24.80');
    expect(view.runsEstimate).toBe('≈ 8–24 fast runs, or 3–8 max runs');
    expect(view.spendRule).toBe(CREDITS_SPEND_RULE);
    expect(view.termsNote).toBe(CREDITS_TERMS_NOTE);
    expect(view.topUps).toHaveLength(3);
  });

  it('gives a non-subscriber the reason, both prices and one action — and no balance', () => {
    const view = creditsViewOf({ entitled: false, unavailableReason: null, ledger });
    expect(view.access).toBe('not-subscribed');
    if (view.access !== 'not-subscribed') throw new Error('unreachable');
    expect(view.reason).toBe(CREDITS_GATE_REASON);
    expect(view.plans.map((plan) => plan.surface)).toEqual(['web', 'app-store']);
    expect(view.appleNote).toBe(APPLE_CUT_NOTE);
    expect(view.action).toBe('See plans');
    // The whole of "not just a disabled control": there is no field here a
    // balance or a dead top-up button could be read from.
    expect('balance' in view).toBe(false);
    expect('topUps' in view).toBe(false);
  });

  it('carries the entitlement’s own reason when it has one', () => {
    const view = creditsViewOf({
      entitled: false,
      unavailableReason: 'Your subscription lapsed on 3 August.',
      ledger,
    });
    if (view.access !== 'not-subscribed') throw new Error('unreachable');
    expect(view.reason).toBe('Your subscription lapsed on 3 August.');
  });

  it('falls back when the entitlement’s reason is null or blank', () => {
    // `CloudEntitlement.unavailableReason` is nullable on the port DOS-pairing
    // declared. A null rendered into the card IS the unexplained gate.
    for (const reason of [null, '', '   ']) {
      const view = creditsViewOf({ entitled: false, unavailableReason: reason, ledger });
      if (view.access !== 'not-subscribed') throw new Error('unreachable');
      expect(view.reason).toBe(CREDITS_GATE_REASON);
      expect(view.reason.trim().length).toBeGreaterThan(0);
    }
  });

  it('refuses a gated view whose reason is blank', () => {
    const blank = {
      access: 'not-subscribed',
      reason: '',
      plans: [...PLAN_PRICES],
      appleNote: APPLE_CUT_NOTE,
      action: 'See plans',
    };
    expect(creditsViewSchema.safeParse(blank).success).toBe(false);
  });

  it('round-trips both arms through the wire schema', () => {
    for (const entitled of [true, false]) {
      const view = creditsViewOf({ entitled, unavailableReason: null, ledger });
      expect(creditsViewSchema.safeParse(view).success).toBe(true);
    }
  });
});

describe('the plan prices, disclosed on both surfaces', () => {
  it('applies APPS-00’s +15% App Store uplift', () => {
    expect(APP_STORE_PLAN_MONTHLY_CENTS).toBe(1380);
    expect(WEB_PLAN_MONTHLY_CENTS).toBe(1200);
  });

  it('writes them as the mock does', () => {
    expect(PLAN_PRICES.map((plan) => plan.price)).toEqual(['$12 / mo', '$13.80 / mo']);
  });
});

// ── the accent budget, made structural ───────────────────────────────────────

describe('the top-up options spend exactly one red fill', () => {
  it('accepts the shipped list', () => {
    expect(topUpOptionsSchema.safeParse([...TOP_UP_OPTIONS]).success).toBe(true);
    expect(TOP_UP_OPTIONS.filter((option) => option.emphasis === 'primary')).toHaveLength(1);
    expect(TOP_UP_OPTIONS[TOP_UP_OPTIONS.length - 1]?.label).toBe('+ $100');
  });

  it('refuses a list with two filled buttons', () => {
    const two: TopUpOption[] = TOP_UP_OPTIONS.map((option) => ({ ...option, emphasis: 'primary' }));
    expect(topUpOptionsSchema.safeParse(two).success).toBe(false);
  });

  it('refuses a list with none', () => {
    const none: TopUpOption[] = TOP_UP_OPTIONS.map((option) => ({ ...option, emphasis: 'ghost' }));
    expect(topUpOptionsSchema.safeParse(none).success).toBe(false);
  });
});

// ── routing ──────────────────────────────────────────────────────────────────

type FundingRow = (typeof fixtures.funding)[number];

function decideFromFixture(
  row: FundingRow,
  override: { execution?: RunExecution } = {},
): FundingDecision {
  const keyStates: Partial<Record<ProviderId, KeyStorageState>> = {};
  const standings: ProviderStanding[] = row.standings.map((standing) => {
    keyStates[standing.provider as ProviderId] = standing.keyState as KeyStorageState;
    return {
      provider: standing.provider as ProviderId,
      budget:
        standing.limitCents === null || standing.limitCents <= 0
          ? null
          : {
              provider: standing.provider as ProviderId,
              limitCents: standing.limitCents,
              period: 'calendar-month',
              warnThreshold: 0.8,
            },
      settledCents: standing.settledCents,
      committedCents: standing.committedCents,
      periodEnd: 1_790_000_000_000,
      periodResetLabel: '1 Sep',
    };
  });

  return decideFunding({
    standings,
    keyStates,
    revoked: 'revoked' in row ? (row.revoked as ProviderId[]) : undefined,
    credits: {
      entitled: row.entitled,
      unavailableReason: null,
      balance: {
        balanceCents: row.creditAvailableCents + row.creditCommittedCents,
        committedCents: row.creditCommittedCents,
        availableCents: row.creditAvailableCents,
        grantedCents: row.creditAvailableCents + row.creditCommittedCents,
      },
    },
    estimate: row.estimate,
    requested: row.requested as ProviderId[],
    execution: 'execution' in override ? override.execution : (row.execution as RunExecution),
  });
}

describe('which money pays, decided per provider before anything spends', () => {
  it.each(fixtures.funding)('$name', (row) => {
    const decision = decideFromFixture(row);
    expect(decision.ok).toBe(row.ok);

    if (decision.ok) {
      if (!('sources' in row)) throw new Error('fixture expected a refusal');
      const sources = Object.fromEntries(
        decision.allocations.map((allocation) => [allocation.provider, allocation.source]),
      );
      expect(sources).toEqual(row.sources);
      expect(decision.creditCents).toBe(row.creditCents);
      return;
    }

    expect(decision.charged).toBe(false);
    expect(decision.refusals.map((refusal) => refusal.kind)).toEqual(row.refusalKinds);
    expect(decision.message).toBe(row.message);
    if ('refusalMessage' in row && row.refusalMessage !== undefined) {
      const stated = decision.refusals.map((refusal) =>
        refusal.kind === 'budget' ? refusal.refusal.message : refusal.refusal.message,
      );
      expect(stated).toContain(row.refusalMessage);
    }
  });

  it('needs all three conditions: cloud, no key, and an entitlement', () => {
    expect(fundingFor('absent', 'cloud', true)).toBe('credits');
    expect(fundingFor('held-in-cloud', 'cloud', true)).toBe('key');

    // Each condition, removed one at a time, flips the answer back to `key`.
    // Asserted rather than reasoned about: this is the function that decides
    // whose money moves.
    expect(fundingFor('absent', 'local', true)).toBe('key');
    expect(fundingFor('absent', 'cloud', false)).toBe('key');
    expect(isUnfundable('absent', 'cloud', false)).toBe(true);
    expect(isUnfundable('absent', 'local', false)).toBe(false);
    expect(isUnfundable('held-in-cloud', 'cloud', false)).toBe(false);
  });

  describe('reachability — the question a cloud run actually asks', () => {
    it('lets a local run reach every state, including the ones it was never told about', () => {
      for (const state of ['absent', 'held-locally', 'synced', 'held-in-cloud'] as const) {
        expect(isKeyReachable(state, 'local')).toBe(true);
      }
    });

    it('lets a cloud run reach only the vaulted key', () => {
      expect(isKeyReachable('held-in-cloud', 'cloud')).toBe(true);
      // A Keychain on a Mac the sandbox is not.
      expect(isKeyReachable('held-locally', 'cloud')).toBe(false);
      // A box sealed with a passphrase the server does not have. `DOS-cloud-sync`
      // built it that way on purpose; this is what that decision costs.
      expect(isKeyReachable('synced', 'cloud')).toBe(false);
      expect(isKeyReachable('absent', 'cloud')).toBe(false);
    });

    it('calls a key stranded only when one exists and the cloud cannot get it', () => {
      expect(isKeyStranded('held-locally', 'cloud')).toBe(true);
      expect(isKeyStranded('synced', 'cloud')).toBe(true);
      // `absent` is not stranded — there is nothing to strand, and that case
      // belongs to credits or to the gate.
      expect(isKeyStranded('absent', 'cloud')).toBe(false);
      expect(isKeyStranded('held-in-cloud', 'cloud')).toBe(false);
      // A local run is never stranded, whatever the record says.
      for (const state of ['absent', 'held-locally', 'synced', 'held-in-cloud'] as const) {
        expect(isKeyStranded(state, 'local')).toBe(false);
      }
    });

    it('refuses a stranded key rather than quietly spending credits on it', () => {
      // The user HAS a key and believes it is paying. Drawing our credits would
      // override that, which is the same override a breached budget refuses.
      const decision = decideFromFixture(
        fixtures.funding.find((row) => row.name.startsWith('a cloud run whose key is only'))!,
      );
      expect(decision.ok).toBe(false);
      if (decision.ok) throw new Error('unreachable');
      expect(decision.refusals.map((r) => r.kind)).toEqual(['key-unreachable']);
      expect(decision.refusals.every((r) => r.kind !== 'credits')).toBe(true);
    });

    it('refuses a revoked key before credits step in', () => {
      const decision = decideFromFixture(
        fixtures.funding.find((row) => row.name.startsWith('a revoked key'))!,
      );
      expect(decision.ok).toBe(false);
      if (decision.ok) throw new Error('unreachable');
      const [refusal] = decision.refusals;
      expect(refusal?.kind).toBe('key-unreachable');
      if (refusal?.kind !== 'key-unreachable') throw new Error('unreachable');
      expect(refusal.refusal.reason).toBe('revoked');
    });

    it('does not apply revocation to a local run', () => {
      // The vault copy is gone; the Mac's own key is not, and a run on that Mac
      // spends it exactly as before. Revoking a cloud copy must not disable the
      // free tier.
      const row = fixtures.funding.find((r) => r.name.startsWith('a revoked key'))!;
      const decision = decideFromFixture(row, { execution: 'local' });
      expect(decision.ok).toBe(true);
    });
  });

  it('never draws credits for a run executing on the user’s own machine', () => {
    expect(fundingFor('absent', 'local', true)).toBe('key');
    expect(fundingFor('absent', 'local', false)).toBe('key');
    expect(fundingFor('held-locally', 'local', true)).toBe('key');
  });

  it('defaults to local when a caller does not say', () => {
    // The safe direction: a caller that omits it never silently spends ours.
    const row = fixtures.funding.find((entry) => entry.name.startsWith('an unkeyed provider'))!;
    const decision = decideFromFixture(row, { execution: undefined });
    expect(decision.ok).toBe(true);
    if (!decision.ok) throw new Error('unreachable');
    expect(decision.creditCents).toBe(0);
    expect(decision.allocations.every((allocation) => allocation.source === 'key')).toBe(true);
  });

  it('refuses a cloud run nobody can fund, naming both ways out', () => {
    const decision = decideFromFixture(
      fixtures.funding.find((row) => row.name.startsWith('a cloud run with no key'))!,
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) throw new Error('unreachable');
    expect(decision.refusals[0]?.kind).toBe('not-subscribed');
    expect(decision.message).toBe('This run needs a key or a subscription');
  });

  it('charges the estimate’s HIGH end against credits, never the low one', () => {
    // The same rule `decideSpend` uses. Reserving the low end and overspending
    // is the failure the whole budget feature exists to prevent, and a balance
    // is no different from a ceiling in that respect.
    const decision = decideFromFixture({
      ...fixtures.funding[1]!,
      estimate: { lowUsd: 3, highUsd: 7 },
    } as FundingRow);
    expect(decision.ok).toBe(true);
    if (!decision.ok) throw new Error('unreachable');
    expect(decision.creditCents).toBe(700);
  });

  it('never reserves credits for a run that is refused', () => {
    const decision = decideFromFixture(
      fixtures.funding.find((row) => row.name.startsWith('credits short'))!,
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) throw new Error('unreachable');
    expect(decision.charged).toBe(false);
    expect('allocations' in decision).toBe(false);
  });
});

// ── the wire ─────────────────────────────────────────────────────────────────

describe('the top-up request', () => {
  it('accepts only an amount the UI actually offered', () => {
    expect(isTopUpAmount(2500)).toBe(true);
    expect(isTopUpAmount(10000)).toBe(true);
    // An arbitrary integer from a request body is a price no screen showed, and
    // a checkout for it is a charge the user did not agree to.
    expect(isTopUpAmount(2501)).toBe(false);
    expect(isTopUpAmount(999999)).toBe(false);
  });

  it('rejects a body carrying anything else', () => {
    expect(startTopUpRequestSchema.safeParse({ cents: 2500, grant: true }).success).toBe(false);
    expect(startTopUpRequestSchema.safeParse({ cents: -1 }).success).toBe(false);
  });

  it('states a refusal rather than pretending a purchase happened', () => {
    const refused = topUpHandoffSchema.safeParse({ ok: false, message: PAYMENTS_NOT_CONNECTED });
    expect(refused.success).toBe(true);
    expect(PAYMENTS_NOT_CONNECTED).toContain('Nothing has been charged.');
    // The refusal arm has no checkout URL and no purchase id, so a caller
    // cannot read a grant out of a refusal.
    const smuggled = topUpHandoffSchema.safeParse({
      ok: false,
      message: PAYMENTS_NOT_CONNECTED,
      purchaseId: 'cp_1',
    });
    if (smuggled.success) expect('purchaseId' in smuggled.data).toBe(false);
  });
});

describe('which card a funding refusal becomes', () => {
  const budget = { kind: 'budget' as const, refusal: {} as never };
  const credits = { kind: 'credits' as const, refusal: {} as never };
  const gate = { kind: 'not-subscribed' as const, refusal: {} as never };
  const stranded = {
    kind: 'key-unreachable' as const,
    refusal: { providers: ['gemini' as const], reason: 'stranded' as const, message: 'x' },
  };

  it('stops labelling every funding refusal a budget refusal', () => {
    // `RunsService.start` hardcoded `'budget'` for all of them, so a run refused
    // for having no key and no subscription reached the client as a spend
    // refusal — and `'no-keys'` was a card `run-cards.ts` rendered and nothing
    // produced. The same shape of defect as `held-in-cloud`, one layer up.
    expect(startRefusalKind(budget)).toBe('budget');
    expect(startRefusalKind(credits)).toBe('budget');
    expect(startRefusalKind(gate)).toBe('no-keys');
    expect(startRefusalKind(stranded)).toBe('key-unreachable');
  });

  it('is a kind the wire actually carries', () => {
    // A mapping to a value `startRefusalSchema` does not accept would fail at
    // the boundary rather than here, which is the wrong place to find it.
    const kinds = startRefusalSchema.shape.kind.options as readonly string[];
    for (const refusal of [budget, credits, gate, stranded]) {
      expect(kinds).toContain(startRefusalKind(refusal));
    }
  });

  it('leads with the most specific reason when a run is refused twice', () => {
    // A card telling somebody to raise a limit they cannot reach anyway sends
    // them round twice. The message still names both (`headlineFor`); this
    // decides only what the card leads with.
    expect(startRefusalKindFor([budget, stranded])).toBe('key-unreachable');
    expect(startRefusalKindFor([budget, gate])).toBe('no-keys');
    expect(startRefusalKindFor([budget, credits])).toBe('budget');
    // Never a refusal with nothing in it — but if one arrived, `budget` is the
    // card that promises the least.
    expect(startRefusalKindFor([])).toBe('budget');
  });
});
