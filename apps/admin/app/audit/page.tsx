import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getAdminSession } from '@/lib/auth-admin';
import { fetchAuditFeed } from '@/lib/api-admin';
import { absoluteTime } from '@/lib/present';
import { ConsoleNav } from '../console-nav';
import styles from '../console.module.css';

export const metadata: Metadata = { title: 'Audit · Dossier Admin' };
export const dynamic = 'force-dynamic';

/**
 * The global audit feed.
 *
 * Lookups appear here alongside suspensions, and that is the point. A support
 * console's real risk is not that somebody suspends the wrong account — that is
 * loud and reversible — it is that somebody browses accounts they have no
 * business in, and only an access log ever catches that.
 *
 * There is no primary action on this page, so it spends no proof-red fill. The
 * accent budget is a ceiling, not a quota.
 */
export default async function AuditPage(): Promise<React.ReactElement> {
  const session = await getAdminSession();
  if (session === null) redirect('/login');

  let entries: Awaited<ReturnType<typeof fetchAuditFeed>>['entries'] = [];
  let failure: string | null = null;
  try {
    entries = (await fetchAuditFeed({ actor: session.email, limit: 50 })).entries;
  } catch {
    failure = 'Could not reach the API. An empty log here would be a claim, not a fact — so none is shown.';
  }

  return (
    <div className={styles.page}>
      <ConsoleNav actor={session.email} />
      <main className={styles.main}>
        <h1 className={styles.h1}>Audit log</h1>
        <p className={styles.standfirst}>
          Every lookup, suspension and reinstatement, with the admin who performed it. Written by
          the API beside the operation itself, so this console cannot skip a row — it does not do
          the write.
        </p>

        {failure !== null ? (
          <p className={styles.error} role="alert">
            {failure}
          </p>
        ) : entries.length === 0 ? (
          <p className={styles.empty}>Nothing recorded yet.</p>
        ) : (
          <section className={styles.card}>
            <ul className={styles.rows}>
              {entries.map((entry) => (
                <li key={entry.id} className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.rowTitle}>{entry.action}</span>
                    <p className={styles.rowSub}>
                      <Link
                        href={`/subject/${entry.subjectKind}/${encodeURIComponent(entry.subjectId)}`}
                        className={styles.inlineLink}
                      >
                        {entry.subjectKind} · <span className={styles.num}>{entry.subjectId}</span>
                      </Link>
                      {entry.reason !== null && <> — {entry.reason}</>}
                    </p>
                  </div>
                  <div className={styles.rowRight}>
                    <span className={styles.rowSub}>{entry.actor}</span>
                    <p className={`${styles.rowSub} ${styles.num}`}>{absoluteTime(entry.at)}</p>
                    {entry.before !== null && entry.after !== null && (
                      <p className={styles.rowSub}>
                        {entry.before} → {entry.after}
                      </p>
                    )}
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
