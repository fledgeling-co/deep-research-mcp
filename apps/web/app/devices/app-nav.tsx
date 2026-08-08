import Link from 'next/link';
import styles from './devices.module.css';

/**
 * The app nav from the web mock: wordmark with its proof-red full stop, five
 * items, and an entitlement chip on the right.
 *
 * The chip states the subscription honestly — "No subscription" is what the
 * mock's second frame shows, and it is the truthful answer until
 * `DOS-auth-billing` lands. It is a hairline chip, not a fill, so it does not
 * spend the viewport's one red moment.
 */
export function AppNav({
  subscribed,
  current = 'devices',
}: {
  subscribed: boolean;
  /** Which item is the current page. `aria-current` follows it, not the styling. */
  current?: 'research' | 'reports' | 'spend' | 'devices' | 'settings';
}): React.ReactElement {
  return (
    <nav className={styles.nav} aria-label="Main">
      <span className={styles.wordmark}>
        dossier<span className={styles.wordmarkStop}>.</span>
      </span>
      <Link className={styles.navLink} href="/">
        Research
      </Link>
      <Link className={styles.navLink} href="/">
        Reports
      </Link>
      <Link
        className={current === 'spend' ? `${styles.navLink} ${styles.navLinkOn}` : styles.navLink}
        href="/budgets"
        aria-current={current === 'spend' ? 'page' : undefined}
      >
        Spend
      </Link>
      <Link
        className={current === 'devices' ? `${styles.navLink} ${styles.navLinkOn}` : styles.navLink}
        href="/devices"
        aria-current={current === 'devices' ? 'page' : undefined}
      >
        Devices
      </Link>
      <Link className={styles.navLink} href="/">
        Settings
      </Link>
      <span className={styles.navSpacer} />
      <span className={subscribed ? `${styles.chip} ${styles.chipOk}` : styles.chip}>
        {subscribed ? 'Subscribed · monthly' : 'No subscription'}
      </span>
    </nav>
  );
}
