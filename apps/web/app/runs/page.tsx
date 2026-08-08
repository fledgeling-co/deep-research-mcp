import type { Metadata } from 'next';
import Link from 'next/link';
import { readCredential } from '@/lib/fleet';
import { RunApiError, runsApi } from '@/lib/runs';
import { AppNav } from '../devices/app-nav';
import { orderRuns, toCard } from './run-cards';
import { RunCardView } from './run-card-view';
import styles from '../devices/devices.module.css';

export const metadata: Metadata = { title: 'Research · Dossier' };

/**
 * A run's progress is live state; a cached render would show a stalled run as
 * running. That is the failure this whole feature exists to prevent, and it
 * would be the UI telling the lie rather than the engine.
 */
export const dynamic = 'force-dynamic';

/**
 * `/runs` — the web mock's dashboard, minus the composer's runner picker.
 *
 * Carries the live run with its dark terminal block, the chip row, and the
 * recent list. The mock draws this beside the devices and budgets asides, which
 * `/devices` and `/budgets` already own; this route is the run half.
 */
export default async function RunsPage(): Promise<React.ReactElement> {
  const credential = await readCredential();
  if (credential === null) return <Empty />;

  let listed;
  try {
    listed = await runsApi.list(credential);
  } catch (error) {
    if (error instanceof RunApiError && error.status === 401) return <Empty />;
    throw error;
  }

  if (listed.runs.length === 0) return <Empty />;

  // The SERVER's clock, not this machine's. `RunListResponse.now` exists for
  // exactly this: elapsed is a difference between two server timestamps, and
  // computing it against a client clock makes a run look minutes long on a
  // laptop whose time is slightly off. Reading `Date.now()` here would also be
  // an impure call during render, which the React compiler rejects.
  const { runs, now } = listed;
  const ordered = orderRuns(runs);

  return (
    <div className={styles.page}>
      <AppNav subscribed={false} />
      <div className={styles.shell} style={{ gridTemplateColumns: '1fr' }}>
        <div className={styles.main}>
          <h1 className={styles.label}>Research</h1>
          <div style={{ display: 'grid', gap: '1rem' }}>
            {ordered.map((run) => (
              <RunCardView key={run.id} card={toCard(run, now)} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Empty(): React.ReactElement {
  return (
    <div className={styles.page}>
      <AppNav subscribed={false} />
      <div className={styles.shell} style={{ gridTemplateColumns: '1fr' }}>
        <div className={styles.main}>
          <div className={styles.empty}>
            <h1 className={styles.label}>No research yet</h1>
            <p className={styles.emptyCopy}>
              Your first run lands here with a title and a one-line summary, and stays readable
              offline. Pair a Mac and it does the work with your keys, free, for ever.
            </p>
            <Link className={`${styles.btn} ${styles.btnRed}`} href="/devices">
              Pair a device
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
