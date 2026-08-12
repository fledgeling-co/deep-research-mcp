import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { clampNoticeRetentionMs } from '@dossier/contract';
import { RUN_NOTICE_STORE, type RunNoticeStore } from '../runs/ports';

/**
 * The outbox's reclaim path.
 *
 * `DOS-delivery-observability` §11.4: *"the outbox has no retention policy at
 * all — rows are never pruned"*. A durable outbox that never forgets is a table
 * that grows for the life of the product, and unlike the report blobs the cost
 * lands on the database the drain has to claim from.
 *
 * In-process on a timer rather than a `CRON_SECRET` endpoint, per BP §16 and
 * for the same reason `NoticeDrain` is: this is a persistent process and
 * `ScheduleModule.forRoot()` is already registered.
 *
 * ## This is a COST mechanism and holds no correctness
 *
 * Nothing reads a settled notice back except the operator view, which cannot see
 * further than `DELIVERY_HEALTH_WINDOW_MS` anyway. Deleting this file would
 * change no answer this API gives — it would only leave the rows in place. That
 * is the same relationship the report sweeper has to read-time expiry
 * (`spec-DOS-retention-sweepers` §1), and it is the whole reason both halves of
 * that item are one discipline.
 *
 * ## What it cannot reach
 *
 * `purgeSettled` sees only rows with a `sentAt` or a `deadAt`. An owed notice is
 * invisible to it at any age and under any operator setting, so this cannot lose
 * a delivery however badly it is configured — and it needs no lock against the
 * drain, whose claim filter is exactly the rows this one cannot see.
 */

/**
 * How often to sweep.
 *
 * An hour, against a window measured in days. Retention is not urgent — a row
 * that lives an extra fifty-nine minutes costs nothing — and a frequent sweep
 * over a table the drain is claiming from would be the more expensive mistake.
 */
const NOTICE_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How many rows one sweep may take, per CP §6.14.
 *
 * Larger than the drain's batch because a delete is cheaper than an APNs round
 * trip, and bounded for the same reason: the first sweep after this ships meets
 * however many rows have accumulated since the outbox was built, and it must not
 * meet them all in one operation.
 */
const NOTICE_RETENTION_BATCH = 500;

/** The default window, in days. Provisional and the owner's — see `DR-0003`. */
const DEFAULT_NOTICE_RETENTION_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The configured window, floored at the operator view's own.
 *
 * Read at call time rather than captured at construction, so the reversal cost
 * is a restart rather than a deploy — the property `DR-0001` records for the
 * report side, kept the same here.
 *
 * `clampNoticeRetentionMs` is what stops a short window blinding the admin view,
 * and it lives in the contract beside `DELIVERY_HEALTH_WINDOW_MS` so the floor
 * cannot drift from the window it exists to protect.
 */
export function noticeRetentionMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.NOTICE_RETENTION_DAYS;
  const days = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  const requested = Number.isFinite(days) && days > 0 ? days : DEFAULT_NOTICE_RETENTION_DAYS;
  return clampNoticeRetentionMs(requested * MS_PER_DAY);
}

@Injectable()
export class NoticeRetention {
  private readonly logger = new Logger(NoticeRetention.name);

  constructor(@Inject(RUN_NOTICE_STORE) private readonly notices: RunNoticeStore) {}

  @Interval(NOTICE_RETENTION_INTERVAL_MS)
  async sweep(): Promise<void> {
    // Never rejects, for the reason `NoticeDrain.sweep` gives: a timer callback
    // that throws is an unhandled rejection, and a process must not die of
    // reclaiming disk. Nothing here is on the path of a run, a notice or a
    // report read (`DOS-delivery-observability` A14) — but the swallow is what
    // keeps that true of the timer as well as of the call.
    await this.sweepOnce(Date.now()).catch((error: unknown) => {
      this.logger.warn(`the notice retention sweep could not run: ${String(error)}`);
    });
  }

  /**
   * One sweep. Returns how many rows went, which is what a test asserts on
   * rather than waiting on an hour-long timer.
   */
  async sweepOnce(nowMillis: number): Promise<number> {
    const purged = await this.notices.purgeSettled(
      nowMillis - noticeRetentionMs(),
      NOTICE_RETENTION_BATCH,
    );
    // Logged only when something happened: an hourly line saying "0" is how a
    // log stream stops being read, which is the failure `NoticeOutbox.report`
    // was rewritten to avoid.
    if (purged > 0) this.logger.log(`retention removed ${purged} settled notice(s)`);
    return purged;
  }
}
