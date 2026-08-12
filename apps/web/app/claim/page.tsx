import type { Metadata } from 'next';
import Link from 'next/link';
import { formatPairedDate } from '@dossier/contract';
import { getSession } from '@/lib/auth-server';
import { readFleetLinkStanding } from '@/lib/billing-link';
import { resolveBrowserOwner } from '@/lib/devices';
import { listClaimableReports } from '@/lib/reports/store';
import { AppNav } from '../devices/app-nav';
import { ClaimClient } from './claim-client';
import { FleetLinkPanel } from './fleet-link-panel';
import styles from '../devices/devices.module.css';

export const metadata: Metadata = { title: 'Claim your reports · Dossier' };

/** The claimable set is live state; a cached render would offer reports already claimed. */
export const dynamic = 'force-dynamic';

/**
 * `/claim` — the web mock's third panel, at its own route.
 *
 * "An account is an upgrade, not a precondition" is the product's shape
 * (APPS-00 § Storage), and this page is where the upgrade actually happens: a
 * user who has been running anonymously moves the reports already stored
 * against their device id onto an account — and, since
 * `DOS-fleet-account-link`, attaches the machines themselves.
 *
 * Both halves need the same two proofs and this is the only surface in the app
 * that holds both: the session says which account, the device credential says
 * which fleet. They stay two controls because they are two writes with two
 * different failure modes — a fleet can be refused while the reports claim
 * perfectly well, since the reports belong to the device and the device
 * credential proves it.
 *
 * Three states, and none of them is an error page:
 *
 *   - **not signed in** — the account is the missing half; sign in, come back.
 *   - **no device paired** — the device is the missing half. A browser that
 *     has never paired has no reports to claim, which is a fact rather than a
 *     failure, so it says so and points at pairing.
 *   - **nothing to claim** — signed in and paired, but everything is already
 *     on the account. The mock has no frame for this and it is not optional:
 *     the second visit to a page whose whole purpose is a one-time action is
 *     the state most likely to be reached and least likely to be designed. It
 *     is also the state that most needs the link panel — a fleet with nothing
 *     to claim is exactly the fleet whose budget notices reported nobody.
 */
export default async function ClaimPage(): Promise<React.ReactElement> {
  const session = await getSession();
  if (!session) return <Missing half="account" />;

  const resolved = await resolveBrowserOwner();
  if (!resolved.ok) return <Missing half={resolved.status === 401 ? 'device' : 'upstream'} />;

  const [{ reports, total }, standing] = await Promise.all([
    listClaimableReports(resolved.owner, 3),
    // `null` when billing cannot answer — unconfigured, or upstream trouble. The
    // panel is then absent rather than an error, because a page about reports
    // must not become an error page about billing.
    readFleetLinkStanding(),
  ]);

  return (
    <div className={styles.page}>
      <AppNav current="reports" />
      <main className={styles.main}>
        <div className={styles.listHead}>
          <h1 className={styles.label}>Claim your reports</h1>
          <span className={styles.count}>{session.email}</span>
        </div>
        {total === 0 ? (
          <div className={styles.empty}>
            <p className={styles.emptyCopy}>
              Everything this device has published is already on your account. Reports on an
              account are kept — there is no retention clock on them.
            </p>
            <Link className={`${styles.btn} ${styles.btnGhost}`} href="/devices">
              Your machines
            </Link>
          </div>
        ) : (
          <ClaimClient
            total={total}
            preview={reports.map((r) => ({
              slug: r.slug,
              title: r.title,
              date: formatPairedDate(r.publishedAt.getTime()),
            }))}
          />
        )}
        {standing === null ? null : <FleetLinkPanel initial={standing} />}
      </main>
    </div>
  );
}

/**
 * Claiming needs an account AND a device, and which one is missing decides the
 * next action entirely. Collapsing them into "you cannot claim" would send a
 * paired user to a sign-in page and a signed-in user to a pairing page, one of
 * them wrongly.
 */
function Missing({ half }: { half: 'account' | 'device' | 'upstream' }): React.ReactElement {
  const copy = {
    account: {
      body:
        'Claiming moves the reports stored against this device onto an account. Sign in, or create one, and come back to this page.',
      href: '/login',
      action: 'Sign in',
    },
    device: {
      body:
        'This browser is not paired to a device yet, so there is nothing stored against it to claim. Pair a Mac or a phone first.',
      href: '/devices',
      action: 'Pair a device',
    },
    upstream: {
      body:
        'We could not check your device just now. Nothing has changed and nothing was lost — trying again in a moment usually resolves it.',
      href: '/claim',
      action: 'Try again',
    },
  }[half];

  return (
    <div className={styles.page}>
      <AppNav current="reports" />
      <main className={styles.main}>
        <div className={styles.listHead}>
          <h1 className={styles.label}>Claim your reports</h1>
        </div>
        <div className={styles.empty}>
          <p className={styles.emptyCopy}>{copy.body}</p>
          <Link className={`${styles.btn} ${styles.btnGhost}`} href={copy.href}>
            {copy.action}
          </Link>
        </div>
      </main>
    </div>
  );
}
