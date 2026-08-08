import { describe, expect, it } from 'vitest';
import fixtures from './ledger.fixtures.json';
import {
  InvalidLedgerCursorError,
  LEDGER_BASIS_NOTE,
  LEDGER_STATES,
  decodeLedgerCursor,
  encodeLedgerCursor,
  formatLedgerAmount,
  formatLedgerSummary,
  formatLedgerWhen,
  ledgerAmountStyle,
  ledgerEntrySchema,
  ledgerMetaLine,
  ledgerMetaParts,
  type LedgerEntry,
} from './ledger';
import {
  DERIVED_TITLE_LIMIT,
  PROVISIONAL_SUMMARY,
  UNAVAILABLE_SUMMARY,
  UNTITLED_RUN_TITLE,
  labelFromQuestion,
  runLabelSchema,
  upgradeLabel,
} from './label';
import { commitRequestSchema } from './budget';

const ZONE = fixtures.zone;

/** A valid entry, for tests that vary one thing about it. */
function entry(over: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    runId: 'dr_8fe3a686',
    label: { title: 'Vector DB memory claims', summary: 'Five vendors publish figures.', provenance: 'generated' },
    amountCents: 410,
    state: 'settled',
    at: 1786154940000,
    engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
    panel: { kind: 'providers', count: 5 },
    charges: [{ provider: 'gemini', cents: 410 }],
    ...over,
  };
}

describe('the label is required, and is therefore always producible', () => {
  it.each(fixtures.labels)('$name', (row) => {
    const label = labelFromQuestion(row.question, row.provenance as 'provisional' | 'unavailable');
    expect(label.title).toBe(row.title);
    expect(label.summary).toBe(row.summary);
    expect(label.provenance).toBe(row.provenance);
  });

  it('never returns a blank title, for any input the wire allows', () => {
    // The property the whole feature rests on. If this can fail, a bare row is
    // reachable and every downstream guarantee is a promise rather than a type.
    const hostile = [
      '',
      ' ',
      '\n\n\n',
      '\t',
      '.',
      '?',
      '!',
      '...',
      '? ? ?',
      ' ',
      'a',
      'a'.repeat(5000),
      '𝔞'.repeat(500),
      '  .  leading punctuation  ',
    ];
    for (const question of hostile) {
      const label = labelFromQuestion(question);
      expect(label.title.trim().length).toBeGreaterThan(0);
      expect(runLabelSchema.safeParse(label).success).toBe(true);
    }
  });

  it('never exceeds the derived limit, counting code points', () => {
    const label = labelFromQuestion('word '.repeat(400));
    expect(Array.from(label.title).length).toBeLessThanOrEqual(DERIVED_TITLE_LIMIT + 1);
  });

  it('says "not yet" and "never" differently', () => {
    expect(labelFromQuestion('anything', 'provisional').summary).toBe(PROVISIONAL_SUMMARY);
    expect(labelFromQuestion('anything', 'unavailable').summary).toBe(UNAVAILABLE_SUMMARY);
  });

  it('falls all the way back rather than emitting an empty title', () => {
    expect(labelFromQuestion('   ').title).toBe(UNTITLED_RUN_TITLE);
  });

  it('rejects a blank title or summary at the schema, not only in the helper', () => {
    const base = { title: 'A title', summary: 'A summary', provenance: 'generated' as const };
    expect(runLabelSchema.safeParse(base).success).toBe(true);
    expect(runLabelSchema.safeParse({ ...base, title: '   ' }).success).toBe(false);
    expect(runLabelSchema.safeParse({ ...base, summary: '' }).success).toBe(false);
    expect(runLabelSchema.safeParse({ ...base, provenance: 'invented' }).success).toBe(false);
  });
});

describe('a generated label is never downgraded', () => {
  const generated = { title: 'Real title', summary: 'Real summary.', provenance: 'generated' as const };

  it('accepts the upgrade', () => {
    const provisional = labelFromQuestion('a question');
    expect(upgradeLabel(provisional, generated)).toEqual(generated);
  });

  it('refuses a late provisional arriving after the real one', () => {
    // Generation finishes after the charge, so these arrive out of order under
    // any retry. Putting the placeholder back on a row that already reads
    // properly is the regression this guards.
    const late = labelFromQuestion('a question');
    expect(upgradeLabel(generated, late)).toEqual(generated);
    expect(upgradeLabel(generated, labelFromQuestion('a question', 'unavailable'))).toEqual(generated);
  });
});

describe('a charge cannot be recorded without a label', () => {
  const body = {
    estimate: { lowUsd: 1, highUsd: 3 },
    requested: ['gemini'],
    runId: 'dr_8fe3a686',
  };

  it('refuses a commit with no label at all', () => {
    expect(commitRequestSchema.safeParse(body).success).toBe(false);
  });

  it('refuses a commit whose label is blank', () => {
    const blank = { ...body, label: { title: '  ', summary: '  ', provenance: 'generated' } };
    expect(commitRequestSchema.safeParse(blank).success).toBe(false);
  });

  it('accepts one built from the question with no model call', () => {
    const labelled = { ...body, label: labelFromQuestion('What does managed Postgres cost?') };
    expect(commitRequestSchema.safeParse(labelled).success).toBe(true);
  });
});

describe('the row, as the mocks draw it', () => {
  it.each(fixtures.rows)('$name', (row) => {
    const built = entry({
      at: row.at,
      state: row.state as LedgerEntry['state'],
      engine: row.engine as LedgerEntry['engine'],
      panel: row.panel as LedgerEntry['panel'],
      amountCents: row.amountCents,
      charges:
        row.amountCents === 0 ? [] : [{ provider: 'gemini', cents: row.amountCents }],
    });

    expect(ledgerMetaParts(built, ZONE)).toEqual(row.metaParts);
    expect(ledgerMetaLine(built, ZONE)).toBe(row.metaLine);
    expect(formatLedgerAmount(built)).toBe(row.amount);
    expect(ledgerAmountStyle(built)).toBe(row.amountStyle);
  });

  it('renders the free-panel row rather than hiding it', () => {
    const free = entry({ engine: { kind: 'free-panel' }, amountCents: 0, charges: [] });
    expect(formatLedgerAmount(free)).toBe('$0.00');
    expect(ledgerAmountStyle(free)).toBe('faint');
  });

  it('keeps a cancelled run’s money at full weight', () => {
    // Striking it through or fading it would be a lie about the balance: the
    // committed estimate really was taken and really does refuse other runs.
    const cancelled = entry({ state: 'cancelled', amountCents: 90, charges: [{ provider: 'perplexity', cents: 90 }] });
    expect(formatLedgerAmount(cancelled)).toBe('$0.90');
    expect(ledgerAmountStyle(cancelled)).toBe('normal');
    expect(ledgerMetaParts(cancelled, ZONE)).toContain('cancelled');
  });

  it('states every non-settled state somewhere in the meta line', () => {
    for (const state of LEDGER_STATES) {
      const line = ledgerMetaLine(entry({ state }), ZONE);
      if (state === 'settled') continue;
      expect(line).toContain(state);
    }
  });
});

describe('the totals agree with their parts', () => {
  it('refuses an amount that is not the sum of its charges', () => {
    const wrong = { ...entry(), amountCents: 500, charges: [{ provider: 'gemini', cents: 410 }] };
    const result = ledgerEntrySchema.safeParse(wrong);
    expect(result.success).toBe(false);
  });

  it('refuses a free-panel run carrying a charge', () => {
    const wrong = {
      ...entry(),
      engine: { kind: 'free-panel' },
      amountCents: 410,
      charges: [{ provider: 'gemini', cents: 410 }],
    };
    expect(ledgerEntrySchema.safeParse(wrong).success).toBe(false);
  });

  it('accepts a multi-provider panel whose parts add up', () => {
    const panel = entry({
      amountCents: 680,
      charges: [
        { provider: 'gemini', cents: 400 },
        { provider: 'perplexity', cents: 180 },
        { provider: 'openai', cents: 100 },
      ],
    });
    expect(ledgerEntrySchema.safeParse(panel).success).toBe(true);
  });
});

describe('the period summary counts the period, not the page', () => {
  it.each(fixtures.summaries)('$name', (row) => {
    expect(
      formatLedgerSummary({
        periodLabel: 'Aug',
        longLabel: 'August 2026',
        totalCents: row.totalCents,
        runCount: row.runCount,
      }),
    ).toBe(row.text);
  });
});

describe('the instant is rendered in the account’s zone', () => {
  it('renders midnight as 00:00', () => {
    expect(formatLedgerWhen(1786190400000, ZONE)).toBe('9 Aug 00:00');
  });

  it('follows the zone across a DST change rather than a fixed offset', () => {
    // Auckland is UTC+12 in August and UTC+13 in January. One instant, two
    // offsets — a hard-coded offset renders the January row on the wrong day.
    expect(formatLedgerWhen(1768476600000, 'Pacific/Auckland')).toBe('16 Jan 00:30');
    expect(formatLedgerWhen(1768476600000, 'UTC')).toBe('15 Jan 11:30');
  });
});

describe('the cursor is untrusted input', () => {
  it('round-trips', () => {
    const cursor = { at: 1786154940000, runId: 'dr_8fe3a686' };
    expect(decodeLedgerCursor(encodeLedgerCursor(cursor))).toEqual(cursor);
  });

  it('rejects garbage with a typed error rather than throwing from JSON.parse', () => {
    for (const bad of ['', 'not-base64!!', 'eyJub3BlIjoxfQ', Buffer.from('{"at":"soon"}').toString('base64url')]) {
      expect(() => decodeLedgerCursor(bad)).toThrow(InvalidLedgerCursorError);
    }
  });

  it('rejects a cursor whose runId is over the cap', () => {
    const oversize = encodeLedgerCursor({ at: 1, runId: 'x'.repeat(65) } as never);
    expect(() => decodeLedgerCursor(oversize)).toThrow(InvalidLedgerCursorError);
  });
});

describe('the basis is stated once', () => {
  it('names our own figures and does not claim to reconcile a console', () => {
    expect(LEDGER_BASIS_NOTE).toContain("Dossier's own committed and settled figures");
    expect(LEDGER_BASIS_NOTE).toContain('may differ');
  });
});
