import Link from 'next/link';
import styles from './console.module.css';

/**
 * The console's chrome.
 *
 * The wordmark is `dossier.` in lowercase sans 600 with the trailing full stop
 * in proof-red, as DESIGN.md §6 sets it. Red as TEXT is exempt from the accent
 * budget — only fills count — so this does not spend the viewport's one red
 * moment, which belongs to the page's primary action.
 *
 * The `ADMIN` badge is not decoration. This app looks like the web app by
 * design, and an operator who cannot tell at a glance which trust domain they
 * are in is one tab away from a mistake.
 */
export function ConsoleNav({ actor }: { actor: string }): React.ReactElement {
  return (
    <nav className={styles.nav}>
      <Link href="/" className={styles.wordmark}>
        dossier<span className={styles.wordmarkStop}>.</span>
      </Link>
      <span className={styles.navBadge}>admin</span>
      <div className={styles.navLinks}>
        <Link href="/" className={styles.navLink}>
          Look up
        </Link>
        <Link href="/audit" className={styles.navLink}>
          Audit
        </Link>
        <Link href="/deliveries" className={styles.navLink}>
          Deliveries
        </Link>
        <span className={styles.navActor}>{actor}</span>
      </div>
    </nav>
  );
}
