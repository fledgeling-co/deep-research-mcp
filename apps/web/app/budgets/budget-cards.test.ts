import { describe, expect, it } from 'vitest';
import type { BudgetRow } from '@dossier/contract';
import { tightestFirst, toCard, warnFootnote } from './budget-cards';

/**
 * The web surface's presentation decisions, tested as values rather than
 * through a render.
 *
 * The rule this screen exists to protect — a meter at or over its ceiling is
 * never a filled red bar — is asserted here against `card.meter`, so it cannot
 * be broken by a CSS class swap without failing, and it does not depend on a
 * snapshot of markup nobody reads.
 */

function row(over: Partial<BudgetRow> = {}): BudgetRow {
  return {
    provider: 'gemini',
    providerLabel: 'Google Gemini',
    consoleUrl: 'https://aistudio.google.com/apikey',
    optionalNote: null,
    keyState: 'held-locally',
    maskedKey: 'sk-••••••••••••••••3f9a',
    budget: { provider: 'gemini', limitCents: 6000, period: 'calendar-month', warnThreshold: 0.8 },
    settledCents: 4120,
    committedCents: 0,
    periodStart: 1,
    periodEnd: 2,
    periodLabel: 'Aug',
    periodResetLabel: '1 Sep',
    notice: { periodStart: 1, warnedAt: null, breachedAt: null },
    ...over,
  };
}

describe('toCard', () => {
  it('renders the mock\'s Gemini row', () => {
    const card = toCard(row());
    expect(card.tone).toBe('normal');
    expect(card.meter).toBe('ink-fill');
    expect(card.pairExact).toBe('$41.20 / $60.00');
    expect(card.pairCompact).toBe('$41.20 / $60');
    expect(card.usedChip).toBeNull();
    expect(card.statusLine).toBeNull();
  });

  it('renders the mock\'s warned Perplexity row at 87%', () => {
    const card = toCard(
      row({
        provider: 'perplexity',
        providerLabel: 'Perplexity',
        budget: { provider: 'perplexity', limitCents: 2000, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 1740,
        notice: { periodStart: 1, warnedAt: 500, breachedAt: null },
      }),
    );
    expect(card.tone).toBe('warning');
    expect(card.usedChip).toBe('87% used');
    expect(card.statusLine).toBe(
      'Warned by email and push. $2.60 left — a max run would be refused.',
    );
  });

  it('hatches a breached row and never fills it red', () => {
    const card = toCard(
      row({
        provider: 'openai',
        budget: { provider: 'openai', limitCents: 2500, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 2500,
      }),
    );
    expect(card.tone).toBe('breached');
    expect(card.meter).toBe('hatched');
    expect(card.statusLine).toContain('refused until 1 Sep');
  });

  it('offers no meter for a key with no ceiling', () => {
    const card = toCard(row({ budget: null }));
    expect(card.hasBudget).toBe(false);
    expect(card.statusLine).toBeNull();
    expect(warnFootnote(row({ budget: null }))).toBeNull();
  });

  it('states the threshold and both channels on the row itself', () => {
    // A threshold you cannot see is a threshold you cannot trust to have fired.
    expect(warnFootnote(row())).toBe('Warn at 80% · email + push');
  });

  it('never produces a red-filled meter at any spend', () => {
    for (let spent = 0; spent <= 20_000; spent += 311) {
      const card = toCard(row({ settledCents: spent }));
      expect(['ink-fill', 'hatched']).toContain(card.meter);
      expect(card.meterPercent).toBeLessThanOrEqual(100);
    }
  });

  it('clamps the BAR but not the number', () => {
    const card = toCard(row({ settledCents: 18_000 }));
    expect(card.meterPercent).toBe(100);
    // $180 spent against a $60 ceiling still reads as $180.
    expect(card.pairExact).toBe('$180.00 / $60.00');
  });
});

describe('tightestFirst', () => {
  it('puts the breach first, then the warning, then the rest', () => {
    // Ordering by name would bury the one about to refuse a run under two that
    // are fine, which is the opposite of what an aside is for.
    const rows = [
      row({ provider: 'gemini', settledCents: 100 }),
      row({
        provider: 'openai',
        budget: { provider: 'openai', limitCents: 2500, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 2500,
      }),
      row({
        provider: 'perplexity',
        budget: { provider: 'perplexity', limitCents: 2000, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 1740,
      }),
    ];
    expect(tightestFirst(rows).map((c) => c.row.provider)).toEqual([
      'openai',
      'perplexity',
      'gemini',
    ]);
  });

  it('omits keys with no ceiling — there is nothing to draw', () => {
    const rows = [row({ budget: null }), row({ provider: 'xai', budget: null })];
    expect(tightestFirst(rows)).toHaveLength(0);
  });

  it('shows at most three, matching the aside and the medium widget', () => {
    const rows = ['gemini', 'perplexity', 'openai', 'xai', 'vercel'].map((provider) =>
      row({ provider: provider as BudgetRow['provider'] }),
    );
    expect(tightestFirst(rows)).toHaveLength(3);
  });
});

/**
 * A period this build has never seen must draw a card, not break the board
 * (`spec-DOS-budget-period-picker` §6).
 *
 * The web is lenient for a reason that is easy to lose: `lib/budgets.ts` ends
 * `call<T>` with `(await response.json()) as T` — a **cast, not a parse** — so
 * no zod schema runs on the read path and `budgetPeriodSchema`'s enum never
 * rejects anything. Adding a `budgetsResponseSchema.parse()` there would look
 * like hardening and would turn one unrecognised period into a 500 on the whole
 * spend page, taking every other provider's budget with it.
 *
 * The reason it is safe to be lenient is that this screen never *interprets* the
 * period: `periodLabel` and `periodResetLabel` arrive already computed by the
 * server, which is the only place that knows how to label a window.
 */
describe('a period the web does not recognise', () => {
  const unknown = row({
    budget: { provider: 'gemini', limitCents: 6000, period: 'lunar-fortnight' as never, warnThreshold: 0.8 },
    periodLabel: 'Last 30 days',
    periodResetLabel: '11 Sep',
  });

  it('draws the card unchanged — the position never consults the period', () => {
    const card = toCard(unknown);
    expect(card.tone).toBe('normal');
    expect(card.meter).toBe('ink-fill');
    expect(card.pairExact).toBe('$41.20 / $60.00');
  });

  it('takes the reset wording off the wire rather than deriving it', () => {
    const breached = toCard({ ...unknown, settledCents: 6000 });
    expect(breached.meter).toBe('hatched');
    expect(breached.statusLine).toContain('11 Sep');
  });

  it('still sorts and still counts, so one odd row cannot empty the board', () => {
    const rows = [unknown, row({ provider: 'openai', settledCents: 5900 })];
    expect(tightestFirst(rows).map((c) => c.row.provider)).toEqual(['openai', 'gemini']);
  });

  /** The wire cap the labels have to live inside (`budget.ts:491`, `:805`). */
  it('keeps both wire labels inside the 20-character contract cap', () => {
    expect(unknown.periodLabel.length).toBeLessThanOrEqual(20);
    expect(unknown.periodResetLabel.length).toBeLessThanOrEqual(20);
  });
});
