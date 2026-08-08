import {
  budgetPositionOf,
  formatMoney,
  formatPair,
  type BudgetRow,
  type BudgetTone,
  type MeterStyle,
} from '@dossier/contract';

/**
 * Everything the budgets surfaces need to decide, without a component in sight.
 *
 * Kept out of the `.tsx` so it can be unit-tested directly rather than through
 * a render, and so the one rule this screen exists to protect — a breached
 * meter is hatched, never a filled red bar — is asserted against a value rather
 * than against a snapshot of markup.
 */

export type BudgetCard = {
  row: BudgetRow;
  tone: BudgetTone;
  meter: MeterStyle;
  /** 0…100, for the bar's inline width. */
  meterPercent: number;
  /** `$41.20 / $60.00` — the card's exact pair. */
  pairExact: string;
  /** `$41.20 / $60` — the aside's and the widget's compact pair. */
  pairCompact: string;
  /** `87% used` for the warned chip; null when there is nothing to say. */
  usedChip: string | null;
  /** The mono line under the meter. Null on a normal row. */
  statusLine: string | null;
  hasKey: boolean;
  hasBudget: boolean;
};

export function toCard(row: BudgetRow): BudgetCard {
  const position = budgetPositionOf({
    limitCents: row.budget?.limitCents ?? 0,
    settledCents: row.settledCents,
    committedCents: row.committedCents,
    warnThreshold: row.budget?.warnThreshold,
  });

  const hasBudget = row.budget !== null && row.budget.limitCents > 0;
  const percentUsed = Math.floor(position.fraction * 100);

  return {
    row,
    tone: position.tone,
    meter: position.meter,
    meterPercent: Math.round(position.meterFraction * 100),
    pairExact: formatPair(position.spentCents, position.limitCents, 'exact'),
    pairCompact: formatPair(position.spentCents, position.limitCents, 'compact'),
    usedChip: hasBudget && position.tone === 'warning' ? `${percentUsed}% used` : null,
    statusLine: statusLineFor(row, position.tone, position.remainingCents),
    hasKey: row.keyState !== 'absent',
    hasBudget,
  };
}

/**
 * The mono line the mock writes under a warned or breached meter.
 *
 * A warned row says what is left and what that means for the next run; a
 * breached row says when the ceiling was reached and when it lifts. Both are
 * actionable sentences rather than a status word, which is the difference
 * between a person raising a limit and a person filing a bug.
 */
function statusLineFor(
  row: BudgetRow,
  tone: BudgetTone,
  remainingCents: number,
): string | null {
  if (row.budget === null) return null;
  if (tone === 'breached') {
    return `Ceiling reached. Runs using this key are refused until ${row.periodResetLabel}, or raise the limit.`;
  }
  if (tone === 'warning') {
    const warnedOn = row.notice.warnedAt === null ? null : 'Warned by email and push. ';
    return `${warnedOn ?? ''}${formatMoney(remainingCents, 'compact')} left — a max run would be refused.`;
  }
  return null;
}

/**
 * The footnote under a configured budget: what the threshold is and where the
 * warning goes.
 *
 * The mock states this on the row itself (`Warn at 80% · email + push`) rather
 * than in a settings page, because a threshold you cannot see is a threshold
 * you cannot trust to have fired.
 */
export function warnFootnote(row: BudgetRow): string | null {
  if (row.budget === null) return null;
  return `Warn at ${Math.round(row.budget.warnThreshold * 100)}% · email + push`;
}

/**
 * The three tightest budgets, for the dashboard aside and the widget.
 *
 * Breached first, then warned, then by how much of the ceiling is gone. A list
 * ordered by provider name would bury the one that is about to refuse a run
 * under two that are fine.
 */
export function tightestFirst(rows: BudgetRow[], limit = 3): BudgetCard[] {
  const rank: Record<BudgetTone, number> = { breached: 0, warning: 1, normal: 2 };
  return rows
    .filter((row) => row.budget !== null && row.budget.limitCents > 0)
    .map(toCard)
    .sort((a, b) => {
      const byTone = rank[a.tone] - rank[b.tone];
      if (byTone !== 0) return byTone;
      return b.meterPercent - a.meterPercent;
    })
    .slice(0, limit);
}
