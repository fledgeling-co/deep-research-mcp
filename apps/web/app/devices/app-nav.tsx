import Link from 'next/link';
import { statusChip, type Entitlement } from '@dossier/contract';
import styles from './devices.module.css';

/**
 * The app nav from the web mock: wordmark with its proof-red full stop, five
 * items, and an entitlement chip on the right.
 *
 * The chip's TEXT is no longer written here. It was `Subscribed · monthly` and
 * `No subscription` as literals, which was the honest answer while there was no
 * billing — but two copies of one sentence is how a user who checks two clients
 * reads two claims, so it now comes from the contract's `statusChip`, which the
 * Mac and the phone call too. It is a hairline chip, not a fill, so it does not
 * spend the viewport's one red moment.
 */
export function AppNav({
  entitlement = null,
  current = 'devices',
}: {
  /** Null when nothing entitles — which includes lapsed, not only never-bought. */
  entitlement?: Entitlement | null;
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
      <NavChip entitlement={entitlement} />
    </nav>
  );
}

function NavChip({ entitlement }: { entitlement: Entitlement | null }): React.ReactElement {
  const chip = statusChip(entitlement);
  // `tone` has only `ok` and `neutral` — there is no `info` case to reach for,
  // because DESIGN.md §2 reserves `--info` for provenance and never status.
  return (
    <span className={chip.tone === 'ok' ? `${styles.chip} ${styles.chipOk}` : styles.chip}>
      {chip.text}
    </span>
  );
}
