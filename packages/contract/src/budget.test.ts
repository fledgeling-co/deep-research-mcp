import { describe, expect, it } from 'vitest';
import fixtures from './budget.fixtures.json';
import {
  BUDGET_PERIODS,
  DEFAULT_WARN_THRESHOLD,
  MASKED_KEY_WIDTH,
  MAX_LIMIT_CENTS,
  PROVIDERS,
  PROVIDER_IDS,
  SELECTABLE_BUDGET_PERIODS,
  UnsupportedPeriodError,
  applyNotices,
  budgetPeriodSchema,
  budgetPositionOf,
  budgetRowSchema,
  commitRequestSchema,
  decideNotices,
  decideSpend,
  formatMoney,
  formatPair,
  maskKey,
  noticeCopy,
  periodWindow,
  providerDescriptor,
  setBudgetRequestSchema,
  setProviderKeyRequestSchema,
  spendDecisionSchema,
  usdToCents,
  type Budget,
  type BudgetNotice,
  type ProviderStanding,
} from './budget';

const ZONE = 'Pacific/Auckland';

function standing(over: Partial<ProviderStanding> & Pick<ProviderStanding, 'provider'>): ProviderStanding {
  return {
    budget: null,
    settledCents: 0,
    committedCents: 0,
    periodEnd: 0,
    periodResetLabel: '1 Sep',
    ...over,
  };
}

function budget(over: Partial<Budget> = {}): Budget {
  return {
    provider: 'openai',
    limitCents: 2500,
    period: 'calendar-month',
    warnThreshold: DEFAULT_WARN_THRESHOLD,
    ...over,
  };
}

describe('money', () => {
  it.each(fixtures.money)('formats $cents in both forms', (row) => {
    expect(formatMoney(row.cents, 'exact')).toBe(row.exact);
    expect(formatMoney(row.cents, 'compact')).toBe(row.compact);
  });

  it('writes the pair the way each surface writes it', () => {
    // The macOS card pads; the popover, the iOS tab and the widget do not.
    expect(formatPair(4120, 6000, 'exact')).toBe('$41.20 / $60.00');
    expect(formatPair(4120, 6000, 'compact')).toBe('$41.20 / $60');
  });

  it('rounds a fractional cent towards refusing, never towards spending', () => {
    // $3.001 must reserve 301 cents, not 300: the safe direction at a ceiling.
    expect(usdToCents(3.001)).toBe(301);
    expect(usdToCents(3)).toBe(300);
    expect(usdToCents(0)).toBe(0);
  });

  it('treats a nonsense amount as zero rather than as Infinity', () => {
    // An Infinity here would produce an Infinity remainder and silently
    // disable every ceiling check downstream.
    expect(usdToCents(Number.POSITIVE_INFINITY)).toBe(0);
    expect(usdToCents(Number.NaN)).toBe(0);
    expect(usdToCents(-5)).toBe(0);
  });
});

describe('providers', () => {
  it.each(fixtures.providers)('matches the shared fixture for $id', (fixture) => {
    // The same table apps/macos AppCore and packages/dossier-kit read. AppCore
    // restates this list because it imports no other module by design; this is
    // what stops the restatement drifting into a second opinion about which
    // providers exist or where a stranger goes to get a key.
    const descriptor = providerDescriptor(fixture.id as never);
    expect(descriptor.label).toBe(fixture.label);
    expect(descriptor.consoleUrl).toBe(fixture.consoleUrl);
    expect(descriptor.keyPrefix).toBe(fixture.keyPrefix);
  });

  it('has exactly the providers the fixture names', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(fixtures.providers.map((p) => p.id));
  });

  it('has a descriptor for every id in the enum', () => {
    for (const id of PROVIDER_IDS) {
      expect(() => providerDescriptor(id)).not.toThrow();
    }
    expect(PROVIDERS).toHaveLength(PROVIDER_IDS.length);
  });

  it('gives every provider somewhere to get a key', () => {
    // DESIGN.md §7: a stranger with no key is the common case, so a row without
    // a console link is a dead-ended empty state.
    for (const p of PROVIDERS) {
      expect(p.consoleUrl.startsWith('https://')).toBe(true);
    }
  });
});

describe('maskKey', () => {
  it.each(fixtures.masks)('masks $prefix keys to the mock string', (row) => {
    expect(maskKey(row.key, row.prefix)).toBe(row.masked);
  });

  it('renders a constant width whatever the key length', () => {
    const short = maskKey('abcd1234', 'sk-');
    const long = maskKey('a'.repeat(400) + '1234', 'sk-');
    expect(short).toBe(long);
    expect([...short].length).toBe(MASKED_KEY_WIDTH);
  });

  it('never contains the key material between the prefix and the last four', () => {
    const key = 'sk-SUPERSECRETMIDDLE9999';
    const masked = maskKey(key, 'sk-');
    expect(masked).not.toContain('SUPERSECRET');
    expect(masked.endsWith('9999')).toBe(true);
  });

  it('does not throw on a key shorter than four characters', () => {
    expect(() => maskKey('ab', 'sk-')).not.toThrow();
    expect(maskKey('ab', 'sk-')).not.toContain('ab•');
  });
});

describe('periodWindow', () => {
  it('is half-open, so a boundary spend belongs to exactly one period', () => {
    const august = periodWindow('calendar-month', Date.UTC(2026, 7, 15), ZONE);
    const september = periodWindow('calendar-month', august.end, ZONE);
    expect(september.start).toBe(august.end);
    expect(september.label).toBe('Sep');
  });

  it('labels the month the way each surface writes it', () => {
    const w = periodWindow('calendar-month', Date.UTC(2026, 7, 15), ZONE);
    expect(w.label).toBe('Aug');
    expect(w.longLabel).toBe('August');
    expect(w.resetLabel).toBe('1 Sep');
  });

  it('rolls the year over at December', () => {
    const w = periodWindow('calendar-month', Date.UTC(2026, 11, 20), ZONE);
    expect(w.label).toBe('Dec');
    expect(w.resetLabel).toBe('1 Jan');
    // Checked in the ACCOUNT's zone, not in UTC: 1 January in Auckland is
    // 31 December in UTC, and asserting the UTC year would assert the bug.
    const endInZone = new Intl.DateTimeFormat('en-GB', {
      timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(w.end));
    expect(endInZone).toBe('01/01/2027');
  });

  it('starts at local midnight in the account zone, not in UTC', () => {
    // Auckland is UTC+12; 1 August local is 31 July 12:00 UTC. A window that
    // started at UTC midnight would put twelve hours of July spend into August.
    const w = periodWindow('calendar-month', Date.UTC(2026, 7, 15), ZONE);
    const startInZone = new Intl.DateTimeFormat('en-GB', {
      timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
    }).format(new Date(w.start));
    expect(startInZone).toContain('01/08/2026');
    expect(w.start).not.toBe(Date.UTC(2026, 7, 1));
  });

  it('survives a month that begins inside a DST transition', () => {
    // Lord Howe shifts by 30 minutes; a single-pass offset lookup lands an hour
    // out and moves a day of spend into the wrong month.
    const w = periodWindow('calendar-month', Date.UTC(2026, 3, 15), 'Australia/Lord_Howe');
    const startInZone = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Australia/Lord_Howe', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(w.start));
    expect(startInZone).toContain('01/04/2026');
    expect(startInZone).toMatch(/00:00/);
  });

  it('handles February in a leap year', () => {
    const w = periodWindow('calendar-month', Date.UTC(2028, 1, 10), ZONE);
    expect(w.label).toBe('Feb');
    const days = (w.end - w.start) / 86_400_000;
    expect(days).toBe(29);
  });

  it('refuses a declared-but-unimplemented period loudly', () => {
    // Silently falling back to a month would make the gap invisible; the wire
    // shape is fixed now so adding the period later is not a breaking change.
    expect(() => periodWindow('rolling-30d', Date.now(), ZONE)).toThrow(UnsupportedPeriodError);
    expect(() => periodWindow('provider-cycle', Date.now(), ZONE)).toThrow(UnsupportedPeriodError);
  });
});

/**
 * The two sets that must never drift apart (`spec-DOS-budget-period-picker` §5).
 *
 * `UnsupportedPeriodError` is defended as correct on the grounds that the write
 * door makes it unreachable — but "unreachable" was an argument, not an
 * assertion, and it was wrong once already: `PUT /v1/budgets/:provider`
 * validated against the decode vocabulary, accepted `rolling-30d`, stored it,
 * and every subsequent read of the whole board answered 500 because `rowsFor`
 * calls `periodWindow` on every stored period.
 *
 * These tests are what turn that argument into a gate.
 */
describe('the selectable set and the labelable set', () => {
  it('never lets the write door admit a period the server cannot label', () => {
    // The whole safety property, in one loop. Adding a period to
    // SELECTABLE_BUDGET_PERIODS without implementing its window fails here
    // rather than in production on somebody's budgets board.
    for (const period of SELECTABLE_BUDGET_PERIODS) {
      expect(() => periodWindow(period, Date.UTC(2026, 7, 15), ZONE)).not.toThrow();
    }
  });

  it('keeps every selectable period inside the decode vocabulary', () => {
    // A selectable period the clients cannot decode is the inverse failure:
    // writable, stored, and then unreadable by every shipped app.
    for (const period of SELECTABLE_BUDGET_PERIODS) {
      expect(BUDGET_PERIODS).toContain(period);
      expect(budgetPeriodSchema.safeParse(period).success).toBe(true);
    }
  });

  it('holds the selectable set at one until the Mac stops hardcoding its window', () => {
    // NOT a taste test. `apps/macos` SpendLedger.standings and .budgets call
    // `BudgetPeriods.window(.calendarMonth, ...)` with the period LITERAL, and
    // ignore the period `BudgetLimitStore` faithfully persists. A second
    // selectable period would have the Mac enforce every budget over a calendar
    // month whatever the person chose — refusing runs against a window nobody
    // picked — and no other gate in this repo looks at that coupling.
    //
    // Spend is also uniquely keyed by `periodStart`
    // (`usageSchema.index({fleetId, provider, periodStart}, {unique:true})`), so
    // changing a period orphans recorded spend and open commitments: the board
    // reads $0 and a settle cannot find its reservation.
    //
    // Both are `DOS-budget-rolling-window` §4. When it lands, delete this test
    // in the same change that fixes SpendLedger and the usage key — never
    // before, and never on its own.
    expect(SELECTABLE_BUDGET_PERIODS).toEqual(['calendar-month']);
  });
});

describe('budgetPositionOf', () => {
  it.each(fixtures.positions)('$name', (row) => {
    const position = budgetPositionOf({
      limitCents: row.limitCents,
      settledCents: row.settledCents,
      committedCents: row.committedCents,
      warnThreshold: row.warnThreshold,
    });
    expect(position.tone).toBe(row.tone);
    expect(position.meter).toBe(row.meter);
    expect(position.meterFraction).toBeCloseTo(row.meterFraction, 5);
    expect(position.remainingCents).toBe(row.remainingCents);
    expect(formatPair(position.spentCents, position.limitCents, 'exact')).toBe(row.pairExact);
    expect(formatPair(position.spentCents, position.limitCents, 'compact')).toBe(row.pairCompact);
  });

  it('never returns a red-filled meter, at any spend', () => {
    // The rule DESIGN.md §7 calls the easiest thing on this screen to get
    // wrong. There is no value of the inputs that produces one, because the
    // type has no case for it — this asserts the type is actually exhaustive.
    for (let spent = 0; spent <= 10_000; spent += 137) {
      const meter = budgetPositionOf({ limitCents: 2500, settledCents: spent, committedCents: 0 }).meter;
      expect(['ink-fill', 'hatched']).toContain(meter);
    }
  });

  it('states a breach beyond the ceiling without clamping the fraction', () => {
    const position = budgetPositionOf({ limitCents: 1000, settledCents: 2500, committedCents: 0 });
    expect(position.fraction).toBeCloseTo(2.5, 5);
    // The BAR is clamped; the NUMBER is not. A card that says 100% when the
    // spend is 250% is hiding the size of the problem.
    expect(position.meterFraction).toBe(1);
  });
});

describe('decideSpend', () => {
  const estimate = { lowUsd: 3, highUsd: 7 };

  it('allows a run that fits and commits the HIGH end of the band', () => {
    const decision = decideSpend({
      standings: [standing({ provider: 'openai', budget: budget({ limitCents: 5000 }), settledCents: 1000 })],
      estimate,
      requested: ['openai'],
    });
    expect(decision.ok).toBe(true);
    // Reserving the low end and then overspending is the failure the whole
    // feature exists to prevent.
    if (decision.ok) expect(decision.commitments).toEqual([{ provider: 'openai', cents: 700 }]);
  });

  it('refuses a run that does not fit, charges nothing, and quotes the mock', () => {
    const decision = decideSpend({
      standings: [standing({ provider: 'openai', budget: budget({ limitCents: 2500 }), settledCents: 2500 })],
      estimate,
      requested: ['openai'],
    });
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.charged).toBe(false);
    expect(decision.message).toBe('This run would exceed the OpenAI budget');
    expect(decision.refusals[0]?.message).toBe(
      'Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.',
    );
  });

  it('carries the key, the estimate and the remainder on the refusal', () => {
    const decision = decideSpend({
      standings: [
        standing({
          provider: 'openai',
          budget: budget({ limitCents: 2500 }),
          settledCents: 2200,
          periodEnd: 42,
          periodResetLabel: '1 Sep',
        }),
      ],
      estimate,
      requested: ['openai'],
    });
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    const refusal = decision.refusals[0];
    expect(refusal).toMatchObject({
      provider: 'openai',
      providerLabel: 'OpenAI',
      estimateLowCents: 300,
      estimateHighCents: 700,
      remainingCents: 300,
      limitCents: 2500,
      periodEnd: 42,
      periodResetLabel: '1 Sep',
    });
  });

  it('reports every offending provider, not only the first', () => {
    // Raising one limit and being refused again by another reads as the
    // product being broken rather than as a second budget doing its job.
    const decision = decideSpend({
      standings: [
        standing({ provider: 'openai', budget: budget({ limitCents: 100 }) }),
        standing({ provider: 'gemini', budget: budget({ provider: 'gemini', limitCents: 100 }) }),
        standing({ provider: 'perplexity', budget: budget({ provider: 'perplexity', limitCents: 10_000 }) }),
      ],
      estimate,
      requested: ['openai', 'gemini', 'perplexity'],
    });
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.refusals.map((r) => r.provider)).toEqual(['openai', 'gemini']);
    expect(decision.message).toBe('This run would exceed the OpenAI and Google Gemini budgets');
  });

  it('does not block a provider with no budget — an absent ceiling is not a zero one', () => {
    const decision = decideSpend({
      standings: [standing({ provider: 'xai', budget: null, settledCents: 999_999 })],
      estimate,
      requested: ['xai'],
    });
    expect(decision.ok).toBe(true);
  });

  it('does not block a provider that has no standing row at all', () => {
    const decision = decideSpend({ standings: [], estimate, requested: ['vercel'] });
    expect(decision.ok).toBe(true);
  });

  it('counts a committed-but-unsettled estimate, so two runs cannot share one remainder', () => {
    const first = decideSpend({
      standings: [standing({ provider: 'openai', budget: budget({ limitCents: 1000 }), settledCents: 0 })],
      estimate,
      requested: ['openai'],
    });
    expect(first.ok).toBe(true);

    const second = decideSpend({
      standings: [
        standing({
          provider: 'openai',
          budget: budget({ limitCents: 1000 }),
          settledCents: 0,
          committedCents: 700,
        }),
      ],
      estimate,
      requested: ['openai'],
    });
    expect(second.ok).toBe(false);
  });

  it('allows a run that fits exactly to the last cent', () => {
    const decision = decideSpend({
      standings: [standing({ provider: 'openai', budget: budget({ limitCents: 700 }) })],
      estimate,
      requested: ['openai'],
    });
    expect(decision.ok).toBe(true);
  });

  it('produces a decision the wire schema accepts', () => {
    const decision = decideSpend({
      standings: [standing({ provider: 'openai', budget: budget({ limitCents: 1 }) })],
      estimate,
      requested: ['openai'],
    });
    expect(spendDecisionSchema.safeParse(decision).success).toBe(true);
  });
});

describe('decideNotices', () => {
  it.each(fixtures.notices)('$name', (row) => {
    const position = budgetPositionOf({
      limitCents: row.limitCents,
      settledCents: row.settledCents,
      committedCents: row.committedCents,
      warnThreshold: row.warnThreshold,
    });
    const kinds = decideNotices({
      position,
      notice: row.notice as BudgetNotice,
      periodStart: row.periodStart,
      warnThreshold: row.warnThreshold,
    });
    expect(kinds).toEqual(row.expect);
  });

  it('emits warn before breach when a single run crosses both', () => {
    // Two different facts — "you are close" and "runs are now refused" — and
    // the order is the order they became true.
    const position = budgetPositionOf({ limitCents: 1000, settledCents: 1200, committedCents: 0 });
    const kinds = decideNotices({
      position,
      notice: { periodStart: 1, warnedAt: null, breachedAt: null },
      periodStart: 1,
    });
    expect(kinds).toEqual(['warn', 'breach']);
  });

  it('does not re-notify when a raised limit is breached again in the same period', () => {
    const position = budgetPositionOf({ limitCents: 5000, settledCents: 6000, committedCents: 0 });
    const kinds = decideNotices({
      position,
      notice: { periodStart: 1, warnedAt: 10, breachedAt: 20 },
      periodStart: 1,
    });
    // A second identical email is what teaches people to filter the sender.
    expect(kinds).toEqual([]);
  });
});

describe('applyNotices', () => {
  it('sets the latch it was told about and leaves the other alone', () => {
    const next = applyNotices({ periodStart: 5, warnedAt: null, breachedAt: null }, ['warn'], 5, 99);
    expect(next).toEqual({ periodStart: 5, warnedAt: 99, breachedAt: null });
  });

  it('clears a stale latch when the period has rolled over', () => {
    const next = applyNotices({ periodStart: 5, warnedAt: 1, breachedAt: 2 }, [], 9, 99);
    expect(next).toEqual({ periodStart: 9, warnedAt: null, breachedAt: null });
  });

  it('is idempotent for a kind already latched in this period', () => {
    const first = applyNotices({ periodStart: 5, warnedAt: null, breachedAt: null }, ['warn'], 5, 99);
    const again = applyNotices(first, [], 5, 200);
    expect(again.warnedAt).toBe(99);
  });
});

describe('noticeCopy', () => {
  it('writes the warning the iOS push writes', () => {
    const position = budgetPositionOf({ limitCents: 2000, settledCents: 1740, committedCents: 0 });
    const copy = noticeCopy({
      provider: 'perplexity', kind: 'warn', position, periodResetLabel: '1 Sep',
    });
    expect(copy.title).toBe('Perplexity budget at 87%');
    expect(copy.body).toBe('$2.60 left of $20 this month. A max run would be refused.');
  });

  it('writes the breach the macOS card writes', () => {
    const position = budgetPositionOf({ limitCents: 2500, settledCents: 2500, committedCents: 0 });
    const copy = noticeCopy({ provider: 'openai', kind: 'breach', position, periodResetLabel: '1 Sep' });
    expect(copy.title).toBe('OpenAI budget reached');
    expect(copy.body).toContain('refused until 1 Sep, or raise the limit.');
  });

  it('gives both channels the same numbers', () => {
    // A user who gets the email and the push must not read two figures.
    const position = budgetPositionOf({ limitCents: 2000, settledCents: 1740, committedCents: 0 });
    const a = noticeCopy({ provider: 'perplexity', kind: 'warn', position, periodResetLabel: '1 Sep' });
    const b = noticeCopy({ provider: 'perplexity', kind: 'warn', position, periodResetLabel: '1 Sep' });
    expect(a).toEqual(b);
  });
});

describe('the wire', () => {
  it('has no field key material could arrive in', () => {
    // The endpoint records that a key exists and what it looks like. Adding a
    // `key` field here is the change that would put a secret on the wire.
    const parsed = setProviderKeyRequestSchema.safeParse({
      maskedKey: 'sk-••••••••••••••••3f9a',
      keyState: 'held-locally',
      key: 'sk-realsecret',
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a limit beyond the cap', () => {
    expect(setBudgetRequestSchema.safeParse({ limitCents: MAX_LIMIT_CENTS + 1 }).success).toBe(false);
  });

  it('refuses a warn threshold that is not a warning', () => {
    // At 1 it is the breach; below a half it is noise.
    expect(setBudgetRequestSchema.safeParse({ limitCents: 100, warnThreshold: 1 }).success).toBe(false);
    expect(setBudgetRequestSchema.safeParse({ limitCents: 100, warnThreshold: 0.2 }).success).toBe(false);
    expect(setBudgetRequestSchema.safeParse({ limitCents: 100, warnThreshold: 0.9 }).success).toBe(true);
  });

  it('defaults the period and the threshold so a client may omit both', () => {
    const parsed = setBudgetRequestSchema.parse({ limitCents: 6000 });
    expect(parsed.period).toBe('calendar-month');
    expect(parsed.warnThreshold).toBe(DEFAULT_WARN_THRESHOLD);
  });

  it('refuses a period it could not then render, rather than storing a row that 500s every read', () => {
    // The bug this closes: these two validated, were stored, and then every
    // later `rowsFor()` called `periodWindow` on them and threw — one
    // schema-valid request bricked a fleet's whole budgets board.
    expect(setBudgetRequestSchema.safeParse({ limitCents: 6000, period: 'rolling-30d' }).success).toBe(false);
    expect(setBudgetRequestSchema.safeParse({ limitCents: 6000, period: 'provider-cycle' }).success).toBe(false);
    expect(setBudgetRequestSchema.safeParse({ limitCents: 6000, period: 'calendar-month' }).success).toBe(true);
  });

  it('keeps all three periods on the DECODE vocabulary, which is a different set', () => {
    // Narrowing this would make a shipped Swift client fail to decode the whole
    // budgets response the day a second period ships, not just that one row.
    expect([...BUDGET_PERIODS]).toEqual(['calendar-month', 'rolling-30d', 'provider-cycle']);
    expect(budgetPeriodSchema.safeParse('rolling-30d').success).toBe(true);
    expect([...SELECTABLE_BUDGET_PERIODS]).toEqual(['calendar-month']);
  });

  it('requires a run id on a commit, so a retry cannot double-reserve', () => {
    // The label is supplied so this isolates the run id. DOS-ledger made the
    // label required too, and without it here the assertion would pass for the
    // wrong reason — and would keep passing if `runId` ever became optional.
    const label = { title: 'A run', summary: 'A summary.', provenance: 'generated' as const };
    expect(commitRequestSchema.safeParse({
      estimate: { lowUsd: 1, highUsd: 3 }, requested: ['gemini'], label,
    }).success).toBe(false);
    expect(commitRequestSchema.safeParse({
      estimate: { lowUsd: 1, highUsd: 3 }, requested: ['gemini'], label, runId: 'dr_1',
    }).success).toBe(true);
  });

  it('accepts a fully-formed budget row', () => {
    const row = {
      provider: 'gemini' as const,
      providerLabel: 'Google Gemini',
      consoleUrl: 'https://aistudio.google.com/apikey',
      optionalNote: null,
      keyState: 'held-locally' as const,
      maskedKey: 'sk-••••••••••••••••3f9a',
      budget: budget({ provider: 'gemini', limitCents: 6000 }),
      settledCents: 4120,
      committedCents: 0,
      periodStart: 1,
      periodEnd: 2,
      periodLabel: 'Aug',
      periodResetLabel: '1 Sep',
      notice: { periodStart: 1, warnedAt: null, breachedAt: null },
    };
    expect(budgetRowSchema.safeParse(row).success).toBe(true);
  });
});
