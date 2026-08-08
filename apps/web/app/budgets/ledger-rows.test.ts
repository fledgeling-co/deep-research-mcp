import { describe, expect, it } from 'vitest';
import type { LedgerPage, LedgerPurchaseEntry, LedgerRunEntry } from '@dossier/contract';
import { LEDGER_BASIS_NOTE, purchaseLabel } from '@dossier/contract';
import { hasBareRow, toRow, toView } from './ledger-rows';

/**
 * The web ledger's presentation rules, asserted against values.
 *
 * The rule this screen exists to protect — **no row is ever a bare amount and a
 * timestamp** — is checked here rather than in a render, because a snapshot of
 * markup can contain the right words for the wrong reason and keeps passing
 * once someone deletes the element that carried them.
 */

const ZONE = 'Pacific/Auckland';

function entry(over: Partial<LedgerRunEntry> = {}): LedgerRunEntry {
  return {
    kind: 'run',
    runId: 'dr_8fe3a686',
    label: {
      title: 'Vector DB memory claims, vendor by vendor',
      summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
      provenance: 'generated',
    },
    amountCents: 410,
    state: 'settled',
    at: 1786154940000,
    engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
    panel: { kind: 'providers', count: 5 },
    charges: [{ provider: 'gemini', cents: 410 }],
    ...over,
  };
}

function purchase(over: Partial<LedgerPurchaseEntry> = {}): LedgerPurchaseEntry {
  return {
    kind: 'credit-purchase',
    purchaseId: 'cp_7a21',
    label: purchaseLabel(2_500),
    amountCents: 2_500,
    state: 'settled',
    at: 1786160000000,
    ...over,
  };
}

function page(over: Partial<LedgerPage> = {}): LedgerPage {
  return {
    entries: [entry()],
    summary: { periodLabel: 'Aug', longLabel: 'August 2026', totalCents: 5860, runCount: 11 },
    nextCursor: null,
    basisNote: LEDGER_BASIS_NOTE,
    zone: ZONE,
    now: 1786154940000,
    ...over,
  };
}

describe('the row', () => {
  it('carries a title, a summary and a mono meta line — the mock’s row exactly', () => {
    const row = toRow(entry(), ZONE);
    expect(row.title).toBe('Vector DB memory claims, vendor by vendor');
    expect(row.summary).toContain('Five vendors publish');
    expect(row.meta).toBe('8 Aug 14:09 · gemini max · panel of 5');
    expect(row.amount).toBe('$4.10');
    expect(row.amountStyle).toBe('normal');
  });

  it('shows a free-panel run at $0.00, faint, rather than hiding it', () => {
    const row = toRow(
      entry({ engine: { kind: 'free-panel' }, panel: { kind: 'clis', count: 4 }, amountCents: 0, charges: [] }),
      ZONE,
    );
    expect(row.amount).toBe('$0.00');
    expect(row.amountStyle).toBe('faint');
    expect(row.meta).toBe('8 Aug 14:09 · free panel · 4 CLIs');
  });

  it('keeps a cancelled run’s money and states the cancellation', () => {
    const row = toRow(
      entry({
        state: 'cancelled',
        amountCents: 90,
        charges: [{ provider: 'gemini', cents: 90 }],
        label: {
          title: 'Reddit sentiment on managed Postgres pricing',
          summary: 'Cancelled after 4 minutes — the estimate already committed is not refunded.',
          provenance: 'generated',
        },
      }),
      ZONE,
    );
    expect(row.amount).toBe('$0.90');
    // Full weight, never faint and never struck through: the money was spent.
    expect(row.amountStyle).toBe('normal');
    expect(row.meta).toBe('8 Aug 14:09 · cancelled');
  });

  it('states an in-flight row without borrowing the run surface’s language', () => {
    const row = toRow(entry({ state: 'committed' }), ZONE);
    expect(row.meta).toContain('committed');
    // No progress percentage anywhere near a ledger row.
    expect(row.meta).not.toMatch(/\d+%/u);
  });
});

describe('the view', () => {
  it('shows the whole period’s total above a partial page', () => {
    const view = toView(page());
    expect(view.periodHeading).toBe('August 2026');
    expect(view.periodTotal).toBe('$58.60 across 11 runs');
    expect(view.showing).toBe('Showing 1 of 11');
  });

  it('does not say "showing" when the page is the whole period', () => {
    const view = toView(page({ summary: { periodLabel: 'Aug', longLabel: 'August 2026', totalCents: 410, runCount: 1 } }));
    expect(view.showing).toBeNull();
  });

  it('carries the basis note, so no client invents its own sentence', () => {
    expect(toView(page()).basisNote).toBe(LEDGER_BASIS_NOTE);
  });

  it('is empty only when the period really is empty', () => {
    const empty = toView(
      page({
        entries: [],
        summary: { periodLabel: 'Aug', longLabel: 'August 2026', totalCents: 0, runCount: 0 },
      }),
    );
    expect(empty.isEmpty).toBe(true);
  });

  it('never renders a bare row', () => {
    // The acceptance criterion, as a property of the view rather than of a
    // render. Every state the ledger has, checked at once.
    const states = toView(
      page({
        entries: [
          entry({ state: 'committed' }),
          entry({ runId: 'b', state: 'settled' }),
          entry({ runId: 'c', state: 'cancelled' }),
          entry({ runId: 'd', engine: { kind: 'free-panel' }, amountCents: 0, charges: [] }),
          entry({
            runId: 'e',
            label: {
              title: 'Open-source licence obligations for bundled fonts',
              summary: 'The title for this run could not be generated.',
              provenance: 'unavailable',
            },
          }),
        ],
      }),
    );
    expect(states.rows).toHaveLength(5);
    expect(hasBareRow(states)).toBe(false);
    for (const row of states.rows) {
      expect(row.title.trim().length).toBeGreaterThan(0);
      expect(row.summary.trim().length).toBeGreaterThan(0);
    }
  });

  it('detects a bare row if one ever reaches it', () => {
    // The negative control. A checker that cannot report the defect it exists
    // to find is not a check — a lesson this repo has already paid for once.
    const bare = toView(
      page({ entries: [entry({ label: { title: 'x', summary: '  ', provenance: 'generated' } })] }),
    );
    expect(hasBareRow(bare)).toBe(true);
  });
});

describe('a credit purchase in the same list', () => {
  it('reads as a row, not as an exception to the row', () => {
    const [row] = toView(page({ entries: [purchase()] })).rows;
    expect(row?.kind).toBe('credit-purchase');
    expect(row?.title).toBe('Credit top-up');
    expect(row?.summary).toContain('$25.00 added');
    expect(row?.meta).toBe('8 Aug 15:33 · credit top-up');
    expect(row?.amount).toBe('+$25.00');
  });

  it('is never bare, so the ledger’s own rule covers it', () => {
    expect(hasBareRow(toView(page({ entries: [purchase(), entry()] })))).toBe(false);
  });

  it('keys every row uniquely across both kinds', () => {
    // Reaching for `entry.runId` on a purchase keys it `undefined`, which React
    // renders without complaint and then reuses across rows.
    const view = toView(page({ entries: [purchase(), entry(), purchase({ purchaseId: 'cp_2' })] }));
    const ids = view.rows.map((row) => row.id);
    expect(ids).toEqual(['cp_7a21', 'dr_8fe3a686', 'cp_2']);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => id.trim().length > 0)).toBe(true);
  });

  it('leaves the period total alone — the bar counts spend', () => {
    // `totalCents` comes from the server's own summary, over run rows only. The
    // view must not recompute it from the page, or a $25 top-up would appear in
    // a figure headed "across 11 runs".
    const view = toView(
      page({
        entries: [purchase({ amountCents: 10_000 }), entry()],
        summary: { periodLabel: 'Aug', longLabel: 'August 2026', totalCents: 5860, runCount: 11 },
      }),
    );
    expect(view.periodTotal).toBe('$58.60 across 11 runs');
  });
});
