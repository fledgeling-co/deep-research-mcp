import { toView } from './ledger-rows';
import styles from './ledger.module.css';
import type { LedgerPage } from '@dossier/contract';

/**
 * The transaction list, beneath the budget board.
 *
 * Balances above, transactions below — the composition the iOS Spend tab
 * already uses and the one the web mock's Spend screen was drawn to. This is a
 * server component with no interactivity: paging is a link carrying a cursor,
 * so the whole surface works with JavaScript off and nothing here pulls a
 * client bundle in behind it (CP §3).
 *
 * **No red fill on this surface.** The design contract allows one filled
 * proof-red moment per viewport and this is a read surface with no primary
 * action to spend it on; the Spend page's is already spent by the budget
 * board. Nothing below sets a background on an accent.
 */
export function LedgerSection({ page }: { page: LedgerPage }): React.ReactElement {
  const view = toView(page);

  return (
    <section className={styles.ledger} aria-labelledby="ledger-heading">
      <div className={styles.periodBar}>
        <h2 className={styles.periodHeading} id="ledger-heading">
          {view.periodHeading}
        </h2>
        <span className={styles.periodTotal}>{view.periodTotal}</span>
      </div>

      {view.isEmpty ? (
        <div className={styles.empty}>
          <p className={styles.emptyTitle}>Nothing spent yet</p>
          <p className={styles.emptyCopy}>
            Runs appear here the moment they cost anything, each one labelled with its own title and
            summary. A run that costs nothing still appears, at $0.00.
          </p>
        </div>
      ) : (
        <ol className={styles.rows}>
          {view.rows.map((row) => (
            <li className={styles.row} key={row.runId}>
              <span className={styles.rowText}>
                <span className={styles.title}>{row.title}</span>
                {/* The summary is the whole point of the row. It truncates
                    visually rather than being dropped, because a row without
                    it is the bare debit this screen exists to abolish. */}
                <span className={styles.summary}>{row.summary}</span>
                <span className={styles.meta}>{row.meta}</span>
              </span>
              <span
                className={
                  row.amountStyle === 'faint'
                    ? `${styles.amount} ${styles.amountFaint}`
                    : styles.amount
                }
              >
                {row.amount}
              </span>
            </li>
          ))}
        </ol>
      )}

      {(view.nextCursor !== null || view.showing !== null) && (
        <div className={styles.pager}>
          {view.nextCursor !== null && (
            <a
              className={styles.btn}
              href={`/budgets?cursor=${encodeURIComponent(view.nextCursor)}`}
            >
              Load older
            </a>
          )}
          <span className={styles.spacer} />
          {view.showing !== null && <span className={styles.showing}>{view.showing}</span>}
        </div>
      )}

      {/*
        What these numbers ARE. Rendered on every surface that shows a total,
        from one constant in the contract, so a person checking two clients
        never reads two claims about where the figure came from.
      */}
      <p className={styles.basis}>{view.basisNote}</p>
    </section>
  );
}
