// One decision function for "can this report be read right now", called by the
// page and by every download route. CP §4 A01 wants a resource's invariants in
// a single mandatory loader rather than re-checked per handler: without that,
// a withdrawn report ends up unreadable on the page and still downloadable, and
// nobody notices until it matters.

export type ReportAvailabilityState = 'published' | 'revoked' | 'expired';

export type ReportAvailability = {
  state: ReportAvailabilityState;
  /** The HTTP status this state answers with, on the page and on every download. */
  status: 200 | 410;
  readable: boolean;
};

export type AvailabilityInput = {
  status: 'published' | 'revoked';
  expiresAt?: Date | null;
};

/**
 * Revocation outranks expiry. A report its publisher withdrew is withdrawn
 * whatever the retention clock says, and telling a reader "this expired" when a
 * human actually pulled it would be the wrong sentence.
 *
 * Expiry is evaluated at read time rather than by a sweeper, so the rule holds
 * even if no retention job ever runs (spec A5).
 */
export function availabilityOf(report: AvailabilityInput, now: Date): ReportAvailability {
  if (report.status === 'revoked') return { state: 'revoked', status: 410, readable: false };
  if (report.expiresAt && report.expiresAt.getTime() <= now.getTime()) {
    return { state: 'expired', status: 410, readable: false };
  }
  return { state: 'published', status: 200, readable: true };
}

/**
 * Days an unclaimed, account-less report is held. Spec A4.
 *
 * **180 is a stated default, not a settled product call** — it is recorded as
 * such in `docs/decisions/DR-0001-anonymous-report-retention.md`, which is
 * Provisional pending APPS-00 open question 3. Changing it is one env var and no
 * deploy of new code; because expiry is evaluated at read time rather than
 * stamped at publication, a change applies to already-published reports in both
 * directions. Read the record before changing the number.
 */
export function anonymousRetentionDays(): number {
  const raw = process.env.REPORT_ANON_RETENTION_DAYS;
  if (!raw) return 180;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 180;
}

export function expiryFrom(publishedAt: Date, days: number): Date {
  return new Date(publishedAt.getTime() + days * 24 * 60 * 60 * 1000);
}
