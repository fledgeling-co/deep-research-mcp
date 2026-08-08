import type { BudgetRow, SpendRefusal } from '@dossier/contract';
import { formatMoney } from '@dossier/contract';
import { tightestFirst } from './budget-cards';
import styles from './budgets.module.css';

/**
 * The dashboard's budgets aside, and the refusal card.
 *
 * Both are server components with no state of their own — they render a
 * position someone else fetched. They live here rather than in the dashboard so
 * there is exactly one implementation of a budget meter on the web, which is
 * how "a breached budget is never a filled red bar" stays true on the second
 * surface that draws one.
 */

/**
 * The tightest budgets, breached first.
 *
 * Three by default, matching the mock's aside and the medium widget. Ordering
 * by provider name would bury the one about to refuse a run under two that are
 * fine, which is the opposite of what an aside is for.
 */
export function BudgetsAside({
  rows,
  limit = 3,
}: {
  rows: BudgetRow[];
  limit?: number;
}): React.ReactElement {
  const cards = tightestFirst(rows, limit);

  return (
    <aside className={styles.aside} aria-label="Budgets">
      <span className={styles.asideLabel}>Budgets</span>
      {cards.length === 0 ? (
        <p className={styles.disclosure}>
          No ceilings set. Runs are never refused for spend until one is.
        </p>
      ) : (
        <div className={styles.asideRows}>
          {cards.map((card) => (
            <div key={card.row.provider} className={styles.asideRow}>
              <div className={styles.asideTop}>
                <span className={styles.asideProvider}>{card.row.provider}</span>
                <span
                  className={
                    card.tone === 'breached'
                      ? styles.amountBreached
                      : card.tone === 'warning'
                        ? styles.amountWarning
                        : styles.meterLabel
                  }
                >
                  {card.pairCompact}
                </span>
              </div>
              <div
                className={styles.meter}
                role="meter"
                aria-valuenow={card.meterPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${card.row.providerLabel}, ${card.pairCompact}${
                  card.tone === 'breached' ? ', over budget' : ''
                }`}
              >
                <span
                  className={`${styles.meterFill} ${
                    card.meter === 'hatched' ? styles.meterFillHatched : ''
                  }`}
                  style={{ width: `${card.meterPercent}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      <p className={styles.disclosure}>
        Keys you supply for cloud runs are stored on our servers so the sandbox can use them. Cloud
        runs only.
      </p>
    </aside>
  );
}

/**
 * A run refused before spend.
 *
 * Names what happened, what it cost (nothing), and the routes out — the mock's
 * own three. **Not a filled red bar and not a filled red button**: the border
 * and the chip carry it, so a screen showing a refusal has still spent no red
 * fill and the eye is not asked to rank two reds.
 */
export function BudgetRefusal({
  message,
  refusals,
  onRaise,
}: {
  message: string;
  refusals: SpendRefusal[];
  /** Rendered as a link when absent, so this works in a server component. */
  onRaise?: string;
}): React.ReactElement {
  const first = refusals[0];

  return (
    <section className={styles.refusal} role="alert" aria-label="Run refused">
      <span className={`${styles.chip} ${styles.chipErr}`}>
        <span aria-hidden="true">✕</span> Refused
      </span>
      <h2 className={styles.refusalTitle}>{message}</h2>
      {refusals.map((refusal) => (
        <p key={refusal.provider} className={styles.refusalBody}>
          {refusal.message}
        </p>
      ))}
      <div className={styles.refusalActions}>
        <a className={styles.btn} href={onRaise ?? '/budgets'}>
          Raise the limit
        </a>
        {first !== undefined ? (
          <span className={styles.footnote}>
            {/* The third way out in the mock is "wait": the reset date is the
                actionable part of it, so it is stated rather than implied. */}
            Or wait until {first.periodResetLabel}, when{' '}
            {formatMoney(first.limitCents, 'compact')} becomes available again.
          </span>
        ) : null}
      </div>
    </section>
  );
}
