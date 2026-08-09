import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import {
  NOTICE_DEATH_REASONS,
  noticeDeathSeverity,
  tallyDeathSeverity,
  type DeadNoticeTally,
  type NoticeChannel,
  type NoticeDeathReason,
} from '@dossier/contract';
import { getAdminSession } from '@/lib/auth-admin';
import { fetchDeliveryHealth } from '@/lib/api-admin';
import { absoluteTime, relativeTime } from '@/lib/present';
import { ConsoleNav } from '../console-nav';
import styles from '../console.module.css';

export const metadata: Metadata = { title: 'Deliveries · Dossier Admin' };
export const dynamic = 'force-dynamic';

/**
 * What the push outbox is doing, for the person who can act on it.
 *
 * `DOS-notice-durability` recorded `deadAt` and `deadReason` and filed §8.1 —
 * nobody is told — and `DOS-apns-resilience` filed the same thing again. This is
 * the telling. It is a console page rather than a metric because nothing scrapes
 * this deployment, and a counter no collector reads is the same defect one layer
 * up.
 *
 * ## Three design rules this page is where they get broken
 *
 * - **No filled red.** A day with two hundred rejected notices is still not a
 *   proof-red fill: the actionable total is a chip — wash, border, label —
 *   exactly as a breached budget is on the subject page. The accent budget is one
 *   FILLED moment per viewport and this page spends none, because it has no
 *   primary action.
 * - **No percentages.** Every number here is a count that is known exactly.
 *   Nothing is derived into a rate, because a rate over an outbox with no
 *   retention is a number that means something different every day
 *   (DESIGN.md §5).
 * - **`--info` for provenance only.** The footer says which clock these numbers
 *   were read against, which is what `--info` is scoped to. It is never a status.
 *
 * ## The one distinction the whole page is built on
 *
 * `unaddressable` is expected: the device revoked its token, which is
 * `DELETE /v1/devices/me/push-token` working. Everything else is a fact about
 * the deployment. So the expected count is stated plainly and left alone, and the
 * actionable ones are what the page leads with — which is also why nothing here
 * identifies a tenant. Not one actionable reason is diagnosed by knowing whose
 * notice it was.
 */
export default async function DeliveriesPage(): Promise<React.ReactElement> {
  const session = await getAdminSession();
  if (session === null) redirect('/login');

  let health: Awaited<ReturnType<typeof fetchDeliveryHealth>> | null = null;
  let failure: string | null = null;
  try {
    health = await fetchDeliveryHealth({ actor: session.email });
  } catch {
    failure =
      'Could not reach the API. Zeroes here would be a claim, not a fact — so none are shown.';
  }

  const totals = health === null ? { expected: 0, actionable: 0 } : tallyDeathSeverity(health.dead);

  return (
    <div className={styles.page}>
      <ConsoleNav actor={session.email} />
      <main className={styles.main}>
        <h1 className={styles.h1}>Deliveries</h1>
        <p className={styles.standfirst}>
          Push notices that were owed and never arrived, over the last 24 hours. A notice whose
          device revoked its token is expected and is counted separately — everything else here is
          a fact about this deployment rather than about one customer, which is why no fleet or run
          is named.
        </p>

        {failure !== null || health === null ? (
          <p className={styles.error} role="alert">
            {failure ?? 'No view available.'}
          </p>
        ) : (
          <>
            <section className={styles.card}>
              <div className={styles.stats}>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{totals.actionable}</p>
                  <p className={styles.statNote}>dead, worth attention</p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{totals.expected}</p>
                  <p className={styles.statNote}>dead, device signed out</p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{health.sent}</p>
                  <p className={styles.statNote}>delivered</p>
                </div>
                <div className={styles.stat}>
                  <p className={styles.statValue}>{health.pending}</p>
                  <p className={styles.statNote}>
                    still owed{health.overdue > 0 ? `, ${health.overdue} overdue` : ''}
                  </p>
                </div>
              </div>
              {health.overdue > 0 && (
                <p className={styles.statNote}>
                  An overdue notice is one the drain has not reached. A few mean a sweep is in
                  flight; a number that keeps climbing means the sweeper is not running, which the
                  burial counts cannot show — a notice never attempted is never buried either.
                </p>
              )}
            </section>

            <section className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.h2}>Why they died</h2>
              </div>
              {health.dead.length === 0 ? (
                <p className={styles.empty}>Nothing died in the last 24 hours.</p>
              ) : (
                <ul className={styles.rows}>
                  {[...health.dead]
                    .sort(byReasonThenChannel)
                    .map((tally) => (
                      <li key={`${tally.channel}-${tally.reason}`} className={styles.row}>
                        <div className={styles.rowMain}>
                          <span className={styles.rowTitle}>{REASON_LABEL[tally.reason]}</span>
                          <p className={styles.rowSub}>
                            {CHANNEL_LABEL[tally.channel]} · {REASON_DETAIL[tally.reason]}
                          </p>
                        </div>
                        <div className={styles.rowRight}>
                          <span className={`${styles.chip} ${toneClass(tally.reason)}`}>
                            {noticeDeathSeverity(tally.reason) === 'expected'
                              ? 'expected'
                              : 'actionable'}
                          </span>
                          <p className={`${styles.rowSub} ${styles.num}`}>{tally.count}</p>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </section>

            <section className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.h2}>The most recent worth chasing</h2>
              </div>
              {health.recent.length === 0 ? (
                <p className={styles.empty}>
                  Nothing actionable. A device that signed out is not listed here.
                </p>
              ) : (
                <ul className={styles.rows}>
                  {health.recent.map((sample) => (
                    <li key={`${sample.deadAt}-${sample.channel}-${sample.kind}`} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.rowTitle}>
                          {CHANNEL_LABEL[sample.channel]} · {sample.kind}
                        </span>
                        <p className={styles.rowSub}>
                          {REASON_LABEL[sample.reason]}
                          {sample.lastError !== null && <> — {sample.lastError}</>}
                        </p>
                      </div>
                      <div className={styles.rowRight}>
                        <p className={styles.rowSub}>
                          {sample.attempts} attempt{sample.attempts === 1 ? '' : 's'}
                        </p>
                        <p className={`${styles.rowSub} ${styles.num}`}>
                          {relativeTime(sample.deadAt, health.readAt)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <p className={styles.provenance}>
              Read from the API at {absoluteTime(health.readAt)}, over the preceding{' '}
              {Math.round(health.windowMillis / 3_600_000)} hours.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

/**
 * Actionable first, and inside that the order the contract declares.
 *
 * The store already returns channel-then-reason order, which is right for a
 * diff and wrong for a person: what an operator wants at the top is the thing
 * they can fix, not the alphabetically first channel.
 */
function byReasonThenChannel(a: DeadNoticeTally, b: DeadNoticeTally): number {
  const severity =
    Number(noticeDeathSeverity(a.reason) === 'expected') -
    Number(noticeDeathSeverity(b.reason) === 'expected');
  if (severity !== 0) return severity;
  return (
    NOTICE_DEATH_REASONS.indexOf(a.reason) - NOTICE_DEATH_REASONS.indexOf(b.reason) ||
    a.channel.localeCompare(b.channel)
  );
}

/**
 * `alert` for what somebody must look at, `neutral` for what is working.
 *
 * There is no `ok` case and no `info` case. A dead notice is never good news, so
 * green would be wrong; and DESIGN.md §2 re-scopes `--info` to provenance, so an
 * informational chip on a status is exactly the misuse the rule names.
 */
function toneClass(reason: NoticeDeathReason): string {
  return noticeDeathSeverity(reason) === 'expected' ? '' : (styles.chipAlert ?? '');
}

const CHANNEL_LABEL: Record<NoticeChannel, string> = {
  run: 'Run notice',
  budget: 'Budget notice',
  activity: 'Live Activity',
};

const REASON_LABEL: Record<NoticeDeathReason, string> = {
  unaddressable: 'Device signed out',
  unconfigured: 'No push transport configured',
  rejected: 'APNs refused the request',
  expired: 'Nothing landed within the hour',
  attempts: 'Failed every attempt',
};

/** One sentence each: what it means, and what a person would do about it. */
const REASON_DETAIL: Record<NoticeDeathReason, string> = {
  unaddressable: 'no device in the fleet holds a token. Expected after a sign-out.',
  unconfigured: 'this deployment has no APNs credentials, so every notice is dying.',
  rejected: 'a bad topic, an over-long collapse id or an over-large payload — a build problem.',
  expired: 'APNs kept it for an hour and gave up. Usually an outage.',
  attempts: 'five tries across fifteen minutes, all transient failures.',
};
