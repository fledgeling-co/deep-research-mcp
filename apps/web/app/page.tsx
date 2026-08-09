import type { Metadata } from 'next';
import Link from 'next/link';
import {
  COST_BANDS,
  COST_NOTE,
  FEATURES,
  FOOTER_LINE,
  FREE_LINE,
  HEADLINE,
  PRICING_FOOTNOTE,
  RUN_NOTE,
  RUN_STATUS,
  STANDFIRST,
  STEPS,
  heroCtas,
  paths,
  type Cta,
} from './landing-copy';
import styles from './landing.module.css';

export const metadata: Metadata = {
  title: 'Dossier — deep research that keeps running after you walk away',
  description:
    'A control plane for deep research across macOS, iPhone, iPad and the web. Your keys, ' +
    'your Macs, a budget per key, and a report at a shareable URL. Free on your own machines.',
};

/**
 * `/` — the marketing landing page, and the only route in the product whose
 * reader has never seen the product.
 *
 * Static by construction. It reads no session and calls nothing dynamic, so it
 * is the one route in this app that can be served from cache; `/pricing` is the
 * surface that needs live entitlement, and it is `force-dynamic` for that
 * reason. `purchaseOffer` decides what a given ACCOUNT may buy and needs a
 * session — this page and that page agree on price because both read the same
 * catalogue in `@dossier/contract`, not because this one asks.
 *
 * Every claim rendered here is carried from `OVERVIEW.md`,
 * `docs/MARKETING-FEATURES.md`, `design/DESIGN.md` or the web mock, and
 * `spec-DOS-web-landing.md` §3 is the table naming the source of each. The copy
 * itself lives in `landing-copy.ts` so that table stays checkable.
 *
 * The page spends its single filled proof-red moment (DESIGN.md §2) on the FREE
 * path's call to action, and the two-path band consequently carries none. The
 * run band's fill is the pulsing dot — the active-state arm of the same rule —
 * so no button competes with it there.
 */
export default function Home(): React.ReactElement {
  const hero = heroCtas();
  const twoPaths = paths();

  return (
    <main className={styles.page}>
      <nav className={styles.nav}>
        <span className={styles.wordmark}>
          dossier<span className={styles.stop}>.</span>
        </span>
        <Link className={styles.navLink} href="#how-it-works">
          How it works
        </Link>
        <Link className={styles.navLink} href="/pricing">
          Pricing
        </Link>
        <span className={styles.spacer} />
        <Link className={styles.navLink} href="/login">
          Sign in
        </Link>
      </nav>

      <section className={styles.hero}>
        <div>
          <h1 className={styles.headline}>{HEADLINE}</h1>
          <p className={styles.standfirst}>{STANDFIRST}</p>
          <div className={styles.actions}>
            {hero.map((cta) => (
              <Action key={cta.href + cta.label} cta={cta} />
            ))}
          </div>
          <p className={styles.freeLine}>{FREE_LINE}</p>
        </div>

        {/* The cost card leads with the band, because the band is the honest
            unit and the product refuses rather than overspending. */}
        <div className={`${styles.card} ${styles.costCard}`}>
          <p className={styles.label}>Before anything spends</p>
          {COST_BANDS.map((cost) => (
            <div className={styles.row} key={cost.tier}>
              <span className={`${styles.grow} ${styles.small}`}>{cost.tier}</span>
              <span className={`${styles.mono} ${styles.small}`}>{cost.band}</span>
            </div>
          ))}
          <p className={styles.note}>{COST_NOTE}</p>
        </div>
      </section>

      <section className={styles.section} id="how-it-works">
        <p className={styles.label}>How it works</p>
        <div className={styles.steps}>
          {STEPS.map((step) => (
            <div key={step.ordinal}>
              <p className={styles.label}>{step.ordinal}</p>
              <h2 className={styles.stepTitle}>{step.title}</h2>
              <p className={styles.body}>{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* The dark terminal block, once, depicting a run actually executing —
          the only thing DESIGN.md §1 licenses it for. Drawn as the run surface
          rather than as a dark band with marketing copy set inside it, which is
          the failure that section's own self-critique names. */}
      <section className={styles.section}>
        <div className={styles.runHeader}>
          <p className={styles.label}>A run in flight</p>
          <span className={styles.runState}>
            <span className={styles.dot} aria-hidden="true" />
            {RUN_STATUS}
          </span>
        </div>
        <div className={styles.terminal}>
          <div className={styles.termDim}>research_status · dr_8fe3a686 · studio mac</div>
          <div>
            <span className={styles.termDim}>14:09</span> gemini{'      '}
            <span className={styles.termOk}>running</span> 41 searches issued
          </div>
          <div>
            <span className={styles.termDim}>14:14</span> codex-cli{'   '}
            <span className={styles.termOk}>done</span> 18 findings · 14 domains
          </div>
          <div>
            <span className={styles.termDim}>14:19</span> grok-cli{'    '}
            <span className={styles.termWarn}>retrying</span> rate limited, attempt 2 of 30
          </div>
          <div className={styles.termBright}>▋</div>
        </div>
        <p className={`${styles.body} ${styles.footnote}`}>{RUN_NOTE}</p>
      </section>

      <section className={styles.section}>
        <p className={styles.label}>What you get</p>
        <div className={styles.features}>
          {FEATURES.map((feature) => (
            <div key={feature.title}>
              <h2 className={styles.featureTitle}>{feature.title}</h2>
              <p className={styles.body}>{feature.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Two paths, equal columns, and no proof-red at all: the accent was
          already spent on this same free path in the hero. Free is featured in
          ink instead, which keeps it the more prominent of the two. */}
      <section className={styles.section}>
        <p className={styles.label}>Two ways to run it</p>
        <div className={styles.paths}>
          {twoPaths.map((path, index) => (
            <div
              key={path.name}
              className={`${styles.card} ${styles.pathCard} ${
                index === 0 ? styles.pathFeatured : ''
              }`}
            >
              <div className={styles.pathHead}>
                <b>{path.name}</b>
                <span className={styles.chip}>{path.chip}</span>
              </div>
              <div className={styles.price}>{path.price}</div>
              <p className={styles.unit}>{path.unit}</p>
              <p className={styles.pathBody}>{path.body}</p>
              <span className={styles.pathSpacer} />
              <Action cta={path.cta} full />
            </div>
          ))}
        </div>
        <p className={styles.footnote}>{PRICING_FOOTNOTE}</p>
      </section>

      <footer className={styles.footer}>
        <span className={styles.wordmark}>
          dossier<span className={styles.stop}>.</span>
        </span>
        <Link className={styles.footLink} href="/pricing">
          Pricing
        </Link>
        <Link className={styles.footLink} href="/privacy">
          Privacy
        </Link>
        <Link className={styles.footLink} href="/terms">
          Terms
        </Link>
        <span className={styles.spacer} />
        <span className={styles.footerLine}>{FOOTER_LINE}</span>
      </footer>
    </main>
  );
}

/**
 * A call to action. Every one is a link, because every one navigates — there is
 * nothing on this page a button would be honest about.
 */
function Action({ cta, full = false }: { cta: Cta; full?: boolean }): React.ReactElement {
  const emphasis =
    cta.emphasis === 'accent'
      ? styles.btnAccent
      : cta.emphasis === 'ink'
        ? styles.btnInk
        : styles.btnGhost;

  return (
    <Link
      className={`${styles.btn} ${emphasis} ${full ? styles.btnFull : ''}`}
      href={cta.href}
      data-emphasis={cta.emphasis}
    >
      {cta.label}
    </Link>
  );
}
