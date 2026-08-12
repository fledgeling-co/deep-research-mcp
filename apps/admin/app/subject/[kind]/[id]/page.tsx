import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import {
  adminSubjectKindSchema,
  formatMoney,
  type AdminSubject,
  type AdminSubjectView,
} from '@dossier/contract';
import { getAdminSession } from '@/lib/auth-admin';
import { fetchSubjectView } from '@/lib/api-admin';
import {
  absoluteTime,
  entitlementTone,
  heldSince,
  meterPercent,
  presentDevice,
  providerLabel,
  providerTone,
  relativeTime,
  sourceLabel,
  unstampedNote,
  type ChipTone,
} from '@/lib/present';
import { ConsoleNav } from '../../../console-nav';
import { DetachForm } from './detach-form';
import { HoldForm } from './hold-form';
import styles from '../../../console.module.css';

export const metadata: Metadata = { title: 'Subject · Dossier Admin' };
export const dynamic = 'force-dynamic';

// CSS-module class names are `string | undefined` under
// `noUncheckedIndexedAccess`, and joining an undefined into a className would
// put the literal word "undefined" in the markup. Filtered rather than
// non-null-asserted: a renamed class should degrade to an unstyled chip, not to
// a class attribute that lies.
const toneClass: Record<ChipTone, string | undefined> = {
  ok: styles.chipOk,
  neutral: styles.chip,
  warn: styles.chipWarn,
  alert: styles.chipAlert,
};

function Chip({ tone, children }: { tone: ChipTone; children: React.ReactNode }) {
  const className = [styles.chip, toneClass[tone]].filter(Boolean).join(' ');
  return <span className={className}>{children}</span>;
}

/**
 * One subject, everything an admin may see about it.
 *
 * Six panels, in the order a support conversation actually goes: is it held,
 * what did they buy, what is it costing us, where is the money going, what are
 * they running it on, and who has touched this before me.
 *
 * Nothing on this page can be edited except the hold. A console that could
 * change budgets, keys or reports would be a second write path into five
 * features, each with its own rules about ordering, idempotency and money.
 */
export default async function SubjectPage({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}): Promise<React.ReactElement> {
  const session = await getAdminSession();
  if (session === null) redirect('/login');

  const { kind, id } = await params;
  // The path segment is untrusted input. `adminSubjectKindSchema` is the
  // authoritative allowlist and it is parsed, not cast (CP §1) — a bad segment
  // is a 404, not a request forwarded to the API to reject.
  const parsedKind = adminSubjectKindSchema.safeParse(kind);
  if (!parsedKind.success || id.length === 0 || id.length > 128) notFound();

  const subject: AdminSubject = { kind: parsedKind.data, id: decodeURIComponent(id) };

  let view: AdminSubjectView;
  try {
    view = await fetchSubjectView({ subject, email: null, actor: session.email });
  } catch {
    return (
      <div className={styles.page}>
        <ConsoleNav actor={session.email} />
        <main className={`${styles.main} ${styles.mainNarrow}`}>
          <h1 className={styles.h1}>Could not read this subject</h1>
          <p className={styles.error} role="alert">
            The API did not answer. Nothing has been changed, and this is not a statement about
            whether the subject exists.
          </p>
        </main>
      </div>
    );
  }

  const now = view.readAt;
  const [thisPeriod, lastPeriod] = view.usage;

  return (
    <div className={styles.page}>
      <ConsoleNav actor={session.email} />
      <main className={styles.main}>
        <p className={styles.label}>{subject.kind}</p>
        <h1 className={`${styles.h1} ${styles.num}`}>{subject.id}</h1>
        <p className={styles.standfirst}>
          {view.email ?? 'No email on record — this subject was reached by id.'}
          {view.fleetIds.length > 0 && (
            <>
              {' · '}
              {view.fleetIds.length} {view.fleetIds.length === 1 ? 'fleet' : 'fleets'}
            </>
          )}
        </p>

        {/* ── the hold ───────────────────────────────────────────────── */}

        {view.suspension !== null && (
          <div className={styles.held}>
            <p className={styles.heldTitle}>Cloud runs are suspended</p>
            <p className={styles.heldDetail}>
              {view.suspension.reason} — {view.suspension.actor},{' '}
              <span className={styles.num}>{absoluteTime(view.suspension.suspendedAt)}</span>
            </p>
          </div>
        )}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Cloud execution</h2>
            <Chip tone={view.cloudAvailable ? 'ok' : 'alert'}>
              {view.cloudAvailable ? 'available' : 'unavailable'}
            </Chip>
          </div>
          <p className={styles.empty}>
            {view.cloudReason ?? 'Cloud can take work for this subject right now.'}
          </p>
          <HoldForm subject={subject} suspension={view.suspension} />
        </section>

        {/* ── who holds these machines ───────────────────────────────── */}

        {subject.kind === 'fleet' && (
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.h2}>Attached to</h2>
              {view.heldBy !== null && <Chip tone="ok">held now</Chip>}
            </div>
            {view.heldBy === null ? (
              <p className={styles.empty}>
                Not attached to any account. Whoever holds these machines can attach them from
                the web app — there is nothing here to detach.
              </p>
            ) : (
              <>
                <p className={styles.empty}>
                  Held by{' '}
                  <Link
                    href={`/subject/account/${encodeURIComponent(view.heldBy.accountId)}`}
                    className={styles.inlineLink}
                  >
                    <span className={styles.num}>{view.heldBy.accountId}</span>
                  </Link>
                  . Cloud runs on these machines read that account&rsquo;s subscription.
                </p>
                {/* An OPEN interval. `heldSince` has no parameter an end date
                    could arrive through, so this panel cannot render the
                    `X → Y` form the ended tenancies below use — which is what
                    keeps a live row from reading like a closed one. */}
                <p className={`${styles.rowSub} ${styles.num}`}>{heldSince(view.heldBy)}</p>
                {unstampedNote(view.unstampedRecords) !== null && (
                  <p className={styles.hint}>{unstampedNote(view.unstampedRecords)}</p>
                )}
                <DetachForm fleetId={subject.id} heldBy={view.heldBy.accountId} />
              </>
            )}
          </section>
        )}

        {/* ── subscription, both tills ───────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Subscription</h2>
            {view.payingTwice && <Chip tone="warn">paying at both tills</Chip>}
          </div>
          {view.entitlements.length === 0 ? (
            <p className={styles.empty}>
              No subscription record at either till. Running on their own Macs is free, so this is
              not by itself a problem.
            </p>
          ) : (
            <ul className={styles.rows}>
              {view.entitlements.map((row) => (
                <li key={`${row.source}:${row.sourceKey}`} className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.rowTitle}>
                      {sourceLabel(row.source)} · {row.planId}
                    </span>
                    <p className={`${styles.rowSub} ${styles.num}`}>{row.sourceKey}</p>
                  </div>
                  <div className={styles.rowRight}>
                    <Chip tone={entitlementTone(row)}>{row.status}</Chip>
                    <p className={styles.rowSub}>
                      {row.revokedAt !== null ? (
                        <>revoked {absoluteTime(row.revokedAt)}</>
                      ) : (
                        <>
                          {row.cancelAtPeriodEnd ? 'ends' : 'renews'}{' '}
                          <span className={styles.num}>{absoluteTime(row.currentPeriodEnd)}</span>
                        </>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── sandbox usage ──────────────────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Sandbox usage</h2>
          </div>
          {thisPeriod === undefined ? (
            <p className={styles.empty}>No fleet, so nothing has run.</p>
          ) : (
            <div className={styles.stats}>
              <div className={styles.stat}>
                <div className={styles.statValue}>{formatMoney(thisPeriod.totalCents, 'exact')}</div>
                <p className={styles.statNote}>
                  {thisPeriod.label} · {thisPeriod.runCount}{' '}
                  {thisPeriod.runCount === 1 ? 'run' : 'runs'}
                </p>
              </div>
              {lastPeriod !== undefined && (
                <div className={styles.stat}>
                  <div className={`${styles.statValue} ${styles.muted}`}>
                    {formatMoney(lastPeriod.totalCents, 'exact')}
                  </div>
                  <p className={styles.statNote}>
                    {lastPeriod.label} · {lastPeriod.runCount}{' '}
                    {lastPeriod.runCount === 1 ? 'run' : 'runs'}
                  </p>
                </div>
              )}
              {view.credits !== null && (
                <div className={styles.stat}>
                  <div className={styles.statValue}>
                    {formatMoney(
                      Math.max(
                        0,
                        view.credits.grantedCents -
                          view.credits.settledCents -
                          view.credits.committedCents,
                      ),
                      'exact',
                    )}
                  </div>
                  <p className={styles.statNote}>
                    credits left of {formatMoney(view.credits.grantedCents, 'exact')} bought
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* ── provider keys and budgets ──────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Provider budgets</h2>
            <span className={styles.hint}>Key state only. No key is ever shown here.</span>
          </div>
          {view.providers.length === 0 ? (
            <p className={styles.empty}>No provider key configured.</p>
          ) : (
            <ul className={styles.rows}>
              {view.providers.map((row) => {
                const percent = meterPercent(row);
                return (
                  <li key={`${row.provider}:${row.periodStart}`} className={styles.row}>
                    <div className={styles.rowMain}>
                      <span className={styles.rowTitle}>{row.provider}</span>
                      <p className={`${styles.rowSub} ${styles.num}`}>{providerLabel(row)}</p>
                      {percent !== null && (
                        <div className={styles.meter} aria-hidden="true">
                          {/* An INK fill at every position, including over the
                              ceiling. A breach carries its role by chip and
                              wash, never by turning this bar red (DESIGN.md §7). */}
                          <div className={styles.meterFill} style={{ width: `${percent}%` }} />
                        </div>
                      )}
                    </div>
                    <div className={styles.rowRight}>
                      {/* The release history is reachable for every provider,
                          not only one currently held for cloud runs — a key's
                          history matters most AFTER it has been revoked, and a
                          log you can only open while the key is live is exactly
                          backwards. The page states "never read" honestly. */}
                      <Link
                        className={styles.rowLink}
                        href={`/subject/${kind}/${encodeURIComponent(id)}/vault/${row.provider}`}
                      >
                        key history
                      </Link>
                      <Chip tone={providerTone(row)}>
                        {row.breached ? 'over budget' : row.keyState}
                      </Chip>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── the ledger ─────────────────────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Recent charges</h2>
          </div>
          {view.ledger.length === 0 ? (
            <p className={styles.empty}>Nothing charged this period.</p>
          ) : (
            <ul className={styles.rows}>
              {view.ledger.map((row) => (
                <li key={row.entryId} className={styles.row}>
                  <div className={styles.rowMain}>
                    {/* A bare amount and a timestamp is not an acceptable row
                        (DESIGN.md §7), and that does not relax for an admin. */}
                    <span className={styles.rowTitle}>{row.label.title}</span>
                    <p className={styles.rowSub}>{row.label.summary}</p>
                  </div>
                  <div className={styles.rowRight}>
                    <span className={styles.num}>{formatMoney(row.amountCents, 'exact')}</span>
                    <p className={styles.rowSub}>
                      {row.state} · <span className={styles.num}>{relativeTime(row.at, now)}</span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── machines ───────────────────────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Machines</h2>
          </div>
          {view.devices.length === 0 ? (
            <p className={styles.empty}>No machine paired.</p>
          ) : (
            <ul className={styles.rows}>
              {view.devices.map((device) => {
                const presented = presentDevice(device, now);
                return (
                  <li
                    key={device.id}
                    className={presented.stale ? `${styles.row} ${styles.rowStale}` : styles.row}
                  >
                    <div className={styles.rowMain}>
                      <span className={styles.rowTitle}>{device.name}</span>
                      <p className={styles.rowSub}>
                        {presented.detail} · {device.keyCount}{' '}
                        {device.keyCount === 1 ? 'key' : 'keys'}
                      </p>
                    </div>
                    <div className={styles.rowRight}>
                      <p className={`${styles.rowSub} ${styles.num}`}>{device.id}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── who held this before ───────────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>
              {subject.kind === 'fleet' ? 'Previously attached to' : 'Fleets this account released'}
            </h2>
            <span className={styles.hint}>Tenancies that ended. Never who holds it now.</span>
          </div>
          {view.tenancies.length === 0 ? (
            <p className={styles.empty}>
              {subject.kind === 'fleet'
                ? 'No account has ever released or been detached from these machines.'
                : 'This account has not released a fleet.'}
            </p>
          ) : (
            <ul className={styles.rows}>
              {view.tenancies.map((tenancy) => (
                <li
                  key={`${tenancy.accountId}:${tenancy.fleetId}:${tenancy.releasedAt}`}
                  className={styles.row}
                >
                  <div className={styles.rowMain}>
                    <span className={`${styles.rowTitle} ${styles.num}`}>
                      {subject.kind === 'fleet' ? tenancy.accountId : tenancy.fleetId}
                    </span>
                    <p className={styles.rowSub}>
                      {/* Whether somebody chose to leave or was removed leads to
                          opposite support conversations, so the row says which. */}
                      {tenancy.endedBy === 'admin'
                        ? `detached by ${tenancy.actor ?? 'an admin'}`
                        : 'released by the account holder'}
                    </p>
                  </div>
                  <div className={styles.rowRight}>
                    <span className={`${styles.rowSub} ${styles.num}`}>
                      {absoluteTime(tenancy.linkedAt)} → {absoluteTime(tenancy.releasedAt)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── who has been here ──────────────────────────────────────── */}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.h2}>Admin activity on this subject</h2>
          </div>
          {view.audit.length === 0 ? (
            <p className={styles.empty}>Nobody has looked at this subject before.</p>
          ) : (
            <ul className={styles.rows}>
              {view.audit.map((entry) => (
                <li key={entry.id} className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.rowTitle}>{entry.action}</span>
                    {entry.reason !== null && <p className={styles.rowSub}>{entry.reason}</p>}
                  </div>
                  <div className={styles.rowRight}>
                    <span className={styles.rowSub}>{entry.actor}</span>
                    <p className={`${styles.rowSub} ${styles.num}`}>{absoluteTime(entry.at)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* `--info` marks PROVENANCE and nothing else (DESIGN.md §2). */}
        <p className={styles.provenance}>
          Read from {view.readFrom.join(', ')} at {absoluteTime(view.readAt)}. This lookup is in the
          audit log against {session.email}.
        </p>
      </main>
    </div>
  );
}
