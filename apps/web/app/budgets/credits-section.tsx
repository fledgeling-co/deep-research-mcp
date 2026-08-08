import { toPanel } from './credits-panel';
import styles from './credits.module.css';
import type { CreditsView } from '@dossier/contract';

/**
 * The Credits panel, above the per-key budget board.
 *
 * Above it because credits answer "can I run at all", which is prior to "how
 * much is left on the Gemini key" — the order the web mock's Spend screen was
 * redrawn to.
 *
 * A server component with no interactivity. The top-up buttons submit to a
 * route handler rather than calling the API from the browser (BP §24: the
 * browser never talks to the backend directly), so the whole surface works with
 * JavaScript off and nothing here pulls a client bundle in behind it.
 *
 * **Which arm renders is the server's decision, taken once.** This component
 * cannot show a balance to somebody who has none, because the response it is
 * given does not carry one — the gate is a union arm rather than a `disabled`
 * attribute, and there is no prop here that could grey a control out and
 * explain nothing.
 */
export function CreditsPanel({ view }: { view: CreditsView }): React.ReactElement {
  const panel = toPanel(view);

  if (panel.access === 'not-subscribed') {
    return (
      <section
        className={`${styles.panel} ${styles.panelGated}`}
        aria-labelledby="credits-heading"
      >
        <h2 className={styles.head} id="credits-heading">
          Credits
        </h2>
        <div className={styles.split}>
          <div>
            <p className={styles.gateTitle}>Not subscribed</p>
            {/* The whole of "stated, not disabled". `reason` is `.min(1)` on the
                wire, so this paragraph can never be empty. */}
            <p className={styles.reason}>{panel.reason}</p>
            <dl className={styles.plans}>
              {panel.plans.map((plan) => (
                <div className={styles.plan} key={plan.label}>
                  <dt>{plan.label}</dt>
                  <dd className={styles.planPrice}>{plan.price}</dd>
                </div>
              ))}
            </dl>
            {/* APPS-00 requires the App Store's higher price to be disclosed on
                the web rather than hidden from web buyers. */}
            <p className={styles.appleNote}>{panel.appleNote}</p>
          </div>
          <a className={styles.seePlans} href="/pricing">
            {panel.action}
          </a>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.panel} aria-labelledby="credits-heading">
      <h2 className={styles.head} id="credits-heading">
        Credits
      </h2>
      <div className={styles.split}>
        <div>
          {/* Exact, because a balance is a fact. */}
          <p className={styles.balance}>{panel.balance}</p>
          {/* A band, because what it buys is a forecast. */}
          <p className={styles.runs}>{panel.runs}</p>
          <p className={styles.rule}>{panel.spendRule}</p>
          <p className={styles.terms}>{panel.termsNote}</p>
        </div>
        <form className={styles.topUps} method="post" action="/api/credits/top-up">
          {panel.topUps.map((option) => (
            <button
              className={
                option.emphasis === 'primary'
                  ? `${styles.topUp} ${styles.topUpPrimary}`
                  : styles.topUp
              }
              key={option.cents}
              name="cents"
              type="submit"
              value={option.cents}
            >
              {option.label}
            </button>
          ))}
        </form>
      </div>
    </section>
  );
}
