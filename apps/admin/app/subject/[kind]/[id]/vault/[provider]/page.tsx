import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  PROVIDER_IDS,
  releasedKeyMaterial,
  vaultOutcomeDetail,
  type AdminSubjectKind,
  type ProviderId,
  type VaultReleaseOutcome,
} from '@dossier/contract';
import { getAdminSession } from '@/lib/auth-admin';
import { fetchVaultHistory } from '@/lib/api-admin';
import { absoluteTime, relativeTime } from '@/lib/present';
import { ConsoleNav } from '../../../../../console-nav';
import styles from '../../../../../console.module.css';

export const metadata: Metadata = { title: 'Key history · Dossier Admin' };
export const dynamic = 'force-dynamic';

/**
 * What has been reading one held provider key.
 *
 * `DOS-key-vault` gave the owner `lastReleasedAt` and `releaseCount`, which is
 * last-write-wins and therefore one row deep for ever. It answers *was this key
 * used, and when*. This page answers the three questions a compromise raises —
 * **what read it, when did it start, and is it still happening** — and it is
 * the only surface in the product that can.
 *
 * ## Nothing here names a customer, and that is the API's doing
 *
 * The response carries no fleet id and no run id; the client parses it against
 * a `.strict()` schema, so a version skew that started sending one is rejected
 * rather than rendered. This page therefore has no redaction logic of its own,
 * which is the point — the rule lives at the boundary that produces the data,
 * not at the template that happens to consume it today (`spec-DOS-admin` §4).
 *
 * ## Three design rules this page could break and does not
 *
 * - **No filled red.** A key refused fifty times is still not a proof-red fill:
 *   this page has no primary action, so it spends none of the one-filled-moment
 *   budget. A refusal is a chip — wash, border, label — exactly as a breached
 *   budget is on the subject page.
 * - **No percentages.** Every number is an exact count over a stated window.
 *   A rate over a log with no retention means something different every day.
 * - **`--info` for provenance only.** The footer says which service the rows
 *   came from and against which clock. It is never a status.
 *
 * The empty state is a sentence rather than a blank, because "this key has
 * never been read" is the answer to the question the page exists to ask — and
 * rendering it as "no data" would turn a finding into a shrug.
 */
export default async function VaultHistoryPage({
  params,
}: {
  params: Promise<{ kind: string; id: string; provider: string }>;
}): Promise<React.ReactElement> {
  const session = await getAdminSession();
  if (session === null) redirect('/login');

  const { kind, id, provider } = await params;
  if (kind !== 'account' && kind !== 'fleet') redirect('/');
  if (!isProvider(provider)) redirect(`/subject/${kind}/${encodeURIComponent(id)}`);

  const subject = { kind: kind as AdminSubjectKind, id };

  let history: Awaited<ReturnType<typeof fetchVaultHistory>> | null = null;
  let failure: string | null = null;
  try {
    history = await fetchVaultHistory({ subject, provider, actor: session.email });
  } catch {
    // Zeroes here would be a claim, not a fact — and on this page the claim
    // would be "nothing has read this key", which is the worst thing to say
    // wrongly.
    failure = 'Could not reach the API. No history is shown, because an empty one would be a claim.';
  }

  const backHref = `/subject/${kind}/${encodeURIComponent(id)}`;

  return (
    <div className={styles.page}>
      <ConsoleNav actor={session.email} />
      <main className={styles.main}>
        <h1 className={styles.h1}>{provider} key history</h1>
        <p className={styles.standfirst}>
          Every time something read — or tried to read — this held key. Refused attempts are
          recorded too: a run of refusals against a key nobody deposited is what probing looks
          like. No key material and no identifier for the run or the fleet appears here, by
          design. <Link className={styles.inlineLink} href={backHref}>Back to the subject</Link>.
        </p>

        {failure !== null || history === null ? (
          <p className={styles.error} role="alert">
            {failure ?? 'No history available.'}
          </p>
        ) : (
          <>
            <section className={styles.card}>
              <div className={styles.stats}>
                <div className={styles.stat}>
                  <p className={styles.statValue}>
                    {history.firstAt === null ? '—' : relativeTime(history.firstAt, history.readAt)}
                  </p>
                  <p className={styles.statNote}>
                    {history.truncated ? 'oldest shown — there are older' : 'first read'}
                  </p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>
                    {history.lastAt === null ? '—' : relativeTime(history.lastAt, history.readAt)}
                  </p>
                  <p className={styles.statNote}>last read</p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{history.released}</p>
                  <p className={styles.statNote}>times the key was handed over</p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{history.refused}</p>
                  <p className={styles.statNote}>times it was refused</p>
                </div>
              </div>
              {history.truncated && (
                <p className={styles.cardNote}>
                  This is the most recent {history.events.length} and there are older ones. The
                  first read shown is not necessarily the first that happened — which matters, because
                  “it started on Tuesday” and “it was already happening before this window” are
                  opposite conclusions.
                </p>
              )}
              {history.refused > 0 && (
                <p className={styles.cardNote}>
                  A refusal never reaches the key. It is listed because something asked, and a
                  pattern of asking is the part a counter could never show.
                </p>
              )}
            </section>

            <section className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.h2}>What read it</h2>
              </div>
              {history.events.length === 0 ? (
                <p className={styles.empty}>
                  This key has never been read. Nothing has asked for it, successfully or otherwise.
                </p>
              ) : (
                <ul className={styles.rows}>
                  {history.events.map((event) => (
                    <li key={event.id} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.rowTitle}>{event.executor}</span>
                        <p className={styles.rowSub}>{vaultOutcomeDetail(event.outcome)}</p>
                      </div>
                      <div className={styles.rowRight}>
                        <span className={`${styles.chip} ${toneClass(event.outcome)}`}>
                          {event.outcome}
                        </span>
                        <p className={`${styles.rowSub} ${styles.num}`}>
                          {relativeTime(event.at, history.readAt)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <p className={styles.provenance}>
              Read from the API at {absoluteTime(history.readAt)}. Release rows are kept
              indefinitely — nothing deletes one (DR-0004).
            </p>
          </>
        )}
      </main>
    </div>
  );
}

function isProvider(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/**
 * `alert` for a refusal, neutral for a release.
 *
 * There is no `ok` case. A key being handed over is not good news — it is the
 * normal operation of a disclosed capability — and a green chip on the row that
 * says "we read your key" would be the product congratulating itself for the
 * thing the user merely permitted. Neutral is the honest register.
 */
function toneClass(outcome: VaultReleaseOutcome): string {
  return releasedKeyMaterial(outcome) ? '' : (styles.chipAlert ?? '');
}
