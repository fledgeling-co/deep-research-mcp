import Link from 'next/link';
import type { Metadata } from 'next';
import { ApiError, fleetApi, readCredential } from '@/lib/fleet';
import { BudgetApiError, budgetsApi } from '@/lib/budgets';
import { BudgetsAside } from '../budgets/budgets-aside';
import { AppNav } from './app-nav';
import { DevicesClient } from './devices-client';
import { PairPanel, type IssuedCode } from './pair-panel';
import styles from './devices.module.css';

export const metadata: Metadata = { title: 'Your machines · Dossier' };

/** The fleet is live state; a cached render would show a sleeping Mac as awake. */
export const dynamic = 'force-dynamic';

/**
 * `/devices` — the web fleet page behind the Devices nav item.
 *
 * Two states, both from the mock: a populated fleet with the pairing panel
 * beside it, and `No machines paired yet` with the free path stated first.
 *
 * The empty state doubles as the not-paired-yet state, which is not a shortcut
 * — a browser with no fleet and a fleet with no machines are the same sentence
 * to the reader ("you have nothing paired") and the same next action.
 */
export default async function DevicesPage(): Promise<React.ReactElement> {
  const credential = await readCredential();

  if (credential === null) return <EmptyFleet subscribed={false} />;

  let fleet;
  try {
    fleet = await fleetApi.fleet(credential);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return <EmptyFleet subscribed={false} />;
    throw error;
  }

  // The browser itself is a paired client. Every OTHER member is a machine, and
  // `Your machines` is the heading — so a fleet holding only this browser is
  // the empty state, not a list of one.
  const machines = fleet.devices.filter((device) => !device.isSelf);
  if (machines.length === 0) return <EmptyFleet subscribed={fleet.cloud.available} />;

  // The web mock's dashboard carries devices and per-key budgets in one aside,
  // and the product requires the position on all three clients — so the
  // tightest budgets sit here, not only on /budgets. A failed read drops the
  // card rather than the page: the fleet list is what this route is for.
  let budgetRows: Awaited<ReturnType<typeof budgetsApi.list>>['rows'] = [];
  try {
    budgetRows = (await budgetsApi.list(credential)).rows;
  } catch (error) {
    if (!(error instanceof BudgetApiError)) throw error;
  }

  let issued: IssuedCode | null = null;
  try {
    issued = await fleetApi.issueCode(credential);
  } catch {
    // A panel with no code still renders, and `New code` still works. Failing
    // the whole page because the pairing panel could not get a code would take
    // the fleet list down with it.
    issued = null;
  }

  return (
    <div className={styles.page}>
      <AppNav subscribed={fleet.cloud.available} />
      <div className={styles.shell}>
        <div className={styles.main}>
          <DevicesClient fleet={{ ...fleet, devices: machines }} />
        </div>
        <div style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
          <PairPanel
            initial={issued}
            heading="Pair a device"
            footnote="Scan from the phone, or type it into the Mac app. Pairing your own machines is free and needs no account."
          />
          <BudgetsAside rows={budgetRows} />
        </div>
      </div>
    </div>
  );
}

function EmptyFleet({ subscribed }: { subscribed: boolean }): React.ReactElement {
  return (
    <div className={styles.page}>
      <AppNav subscribed={subscribed} />
      <div className={styles.shell} style={{ gridTemplateColumns: '1fr' }}>
        <div className={styles.main}>
          <div className={styles.empty}>
            <h1 className={styles.label}>No machines paired yet</h1>
            {/* The commercial shape is easiest to misread here, so the free
                path is stated first and the subscription is named as the
                narrower thing it is. */}
            <p className={styles.emptyCopy}>
              Pair a Mac and it does the work with your keys, free, for ever. A subscription only
              buys runs on our machines instead of yours.
            </p>
            <Link className={`${styles.btn} ${styles.btnRed}`} href="/devices/pair">
              Pair a device
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
