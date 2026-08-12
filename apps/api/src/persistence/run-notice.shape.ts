import {
  NOTICE_CHANNELS,
  NOTICE_DEATH_REASONS,
  type DeadNoticeTally,
  type NoticeChannel,
  type NoticeDeathReason,
} from '@dossier/contract';
import type { NewRunNotice, RunNotice } from '../runs/ports';

/**
 * The two pieces of outbox shape that BOTH adapters have to agree on.
 *
 * `run-notice.store.contract.ts` is one suite run against the memory store and
 * the Mongo store, and it passes only if the two are interchangeable. Two
 * copies of "what an appended row looks like" and "how burials are grouped" is
 * exactly the drift that suite exists to catch — and `DOS-apns-resilience`
 * already found one instance of it, where the store contract had hand-written
 * the death reasons the contract declares and stopped covering a fifth.
 *
 * So they are written once, here, and both adapters call them.
 */

/** The delivery state an append gives a row. Every field of it is the store's. */
export type NoticeClaim = {
  id: string;
  attempts: number;
  nextAttemptAt: number;
  sentAt: null;
  deadAt: null;
  deadReason: null;
  lastError: null;
};

/**
 * A new notice, plus its claim, as the row that gets stored.
 *
 * The `switch` is exhaustive over the channel union and ends in a `never`, so a
 * fourth producer added to the contract fails the build here rather than being
 * stored as whatever the last branch happened to produce.
 *
 * Each branch fills the fields its channel does not carry, and the two that
 * matter are stated rather than defaulted: a budget notice has **no run**, and
 * its `deviceIds` is `null` — the whole fleet — where `[]` would mean nobody
 * (`PushService.alertDevices`).
 */
export function buildStoredNotice(notice: NewRunNotice, claim: NoticeClaim): RunNotice {
  switch (notice.channel) {
    case 'run':
      return { ...notice, ...claim, payload: null };
    case 'budget':
      return { ...notice, ...claim, runId: null, deviceIds: null };
    case 'activity':
      return { ...notice, ...claim, title: '', body: '', deviceIds: null };
    default: {
      const exhaustive: never = notice;
      return exhaustive;
    }
  }
}

/**
 * The fields a notice's delivery state is allowed to change after it is written.
 *
 * Everything else — the channel, the run, the addressees, the payload — is
 * decided once, at append. Naming that as a type is what stops a patch widening
 * a row back out of its own channel.
 */
export type NoticeDeliveryPatch = Partial<
  Pick<RunNotice, 'attempts' | 'nextAttemptAt' | 'sentAt' | 'deadAt' | 'deadReason' | 'lastError'>
>;

/**
 * Burials grouped by channel and reason, in the order the contract declares
 * them rather than alphabetically.
 *
 * Takes counts rather than rows so both adapters can reach it from where their
 * data actually is: the memory store passes one per row, and the Mongo store
 * passes the buckets a `$group` already produced — which is what keeps the
 * aggregate bounded instead of loading a day of burials into memory to count
 * them (CP §6.14).
 *
 * Deterministic ordering is not cosmetic here: the store contract compares the
 * two adapters' output directly, and Mongo's `$group` returns buckets in no
 * defined order. Sorting by tuple index also means the view reads in the order
 * the reasons are documented in — `unaddressable` first, which is the expected
 * one, then the four that are somebody's problem.
 */
export function tallyDeaths(
  rows: readonly { channel: NoticeChannel; reason: NoticeDeathReason; count: number }[],
): DeadNoticeTally[] {
  const counts = new Map<string, DeadNoticeTally>();
  for (const row of rows) {
    // A space separates them because no channel and no reason contains one, so
    // the pair cannot collide. It was a NUL byte, which worked perfectly and
    // made this file BINARY to git — unreviewable in a diff and unmergeable.
    const key = `${row.channel} ${row.reason}`;
    const found = counts.get(key);
    if (found === undefined) {
      counts.set(key, { channel: row.channel, reason: row.reason, count: row.count });
    } else {
      found.count += row.count;
    }
  }
  return [...counts.values()].sort(
    (a, b) =>
      NOTICE_CHANNELS.indexOf(a.channel) - NOTICE_CHANNELS.indexOf(b.channel) ||
      NOTICE_DEATH_REASONS.indexOf(a.reason) - NOTICE_DEATH_REASONS.indexOf(b.reason),
  );
}

/**
 * When a notice finished, or `null` if it has not.
 *
 * The third thing both adapters must agree on, added by
 * `DOS-retention-sweepers`: which timestamp a retention sweep dates a row by,
 * and what counts as finished at all.
 *
 * A row is settled when it was sent or buried, and its age is measured from
 * that moment rather than from `createdAt` — a notice created in May and
 * delivered this morning is a delivery from this morning. `sentAt` is preferred
 * when both somehow exist, because a delivered notice is delivered whatever was
 * written afterwards.
 *
 * The Mongo leg expresses the same rule as an `$or` in a query rather than by
 * calling this, which is unavoidable — a `deleteMany` cannot run a predicate on
 * the client. That is precisely why `run-notice.store.contract.ts` runs the
 * purge cases against both adapters: the agreement is checked, not assumed.
 */
export function terminalAt(notice: Pick<RunNotice, 'sentAt' | 'deadAt'>): number | null {
  return notice.sentAt ?? notice.deadAt ?? null;
}
