import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getAdminSession } from '@/lib/auth-admin';
import { fetchAuditFeed, type AuditFeed } from '@/lib/api-admin';
import { absoluteTime, relativeTime } from '@/lib/present';
import { ConsoleNav } from './console-nav';
import { SearchForm } from './search-form';
import styles from './console.module.css';

export const metadata: Metadata = { title: 'Look up · Dossier Admin' };

/** Support state is live by definition; a cached render would show a lifted hold as current. */
export const dynamic = 'force-dynamic';

/**
 * The console's landing page: one search, and the live holds beside it.
 *
 * The holds are on this page rather than only under Audit because they are the
 * one piece of state an operator needs without being asked for it — a
 * suspension somebody else placed an hour ago changes what this operator should
 * do next.
 */
export default async function AdminHome(): Promise<React.ReactElement> {
  // `proxy.ts` has already redirected an unauthenticated request, and this runs
  // anyway: CP §3 is explicit that a matcher change can silently remove proxy
  // coverage, so the page derives the session itself.
  const session = await getAdminSession();
  if (session === null) redirect('/login');

  let feed: AuditFeed | null = null;
  let failure: string | null = null;
  try {
    feed = await fetchAuditFeed({ actor: session.email, limit: 10 });
  } catch {
    // The search is what this page is for. A failed feed dims one card rather
    // than taking the page down, and it says so rather than rendering an empty
    // list that reads as "nothing is suspended".
    failure = 'Could not reach the API. The list of live holds is unavailable — this is not a claim that there are none.';
  }

  const now = feed?.readAt ?? 0;

  return (
    <div className={styles.page}>
      <ConsoleNav actor={session.email} />
      <main className={styles.main}>
        <h1 className={styles.h1}>Look up an account</h1>
        <p className={styles.standfirst}>
          Subscription state across both tills, the sandbox usage a subscription covers, and the
          hold to place when that usage is abuse. Every lookup is recorded against your address.
        </p>

        <section className={styles.card}>
          <SearchForm />
        </section>

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Live holds</h2>
            <Link href="/audit" className={styles.navLink}>
              Full audit log
            </Link>
          </div>

          {failure !== null ? (
            <p className={styles.error} role="alert">
              {failure}
            </p>
          ) : feed !== null && feed.suspensions.length > 0 ? (
            <ul className={styles.rows}>
              {feed.suspensions.map((hold) => (
                <li key={`${hold.subjectKind}:${hold.subjectId}`} className={styles.row}>
                  <div className={styles.rowMain}>
                    <Link
                      href={`/subject/${hold.subjectKind}/${encodeURIComponent(hold.subjectId)}`}
                      className={styles.rowLink}
                    >
                      {hold.subjectKind} · <span className={styles.num}>{hold.subjectId}</span>
                    </Link>
                    <p className={styles.rowSub}>{hold.reason}</p>
                  </div>
                  <div className={styles.rowRight}>
                    <span className={styles.chipAlert}>suspended</span>
                    <p className={styles.rowSub}>
                      <span className={styles.num}>{relativeTime(hold.suspendedAt, now)}</span> ·{' '}
                      {hold.actor}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>No account or fleet is currently suspended.</p>
          )}
        </section>

        {feed !== null && feed.entries.length > 0 && (
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.h2}>Recent admin activity</h2>
            </div>
            <ul className={styles.rows}>
              {feed.entries.map((entry) => (
                <li key={entry.id} className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.rowTitle}>{entry.action}</span>
                    <p className={styles.rowSub}>
                      {entry.subjectKind} · <span className={styles.num}>{entry.subjectId}</span>
                    </p>
                  </div>
                  <div className={styles.rowRight}>
                    <span className={styles.rowSub}>{entry.actor}</span>
                    <p className={`${styles.rowSub} ${styles.num}`}>{absoluteTime(entry.at)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
