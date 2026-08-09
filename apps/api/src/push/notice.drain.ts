import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { RUN_NOTICE_STORE, type RunNoticeStore } from '../runs/ports';
import { NoticeOutbox } from './notice.outbox';

/**
 * The drain a restart picks up.
 *
 * `DOS-run-persistence` wrote the outbox and left this: *"the notice outbox has
 * no drain. By construction: `DOS-push-transport` owns the wire, and this
 * feature deliberately does not invent per-device delivery state, retry or
 * backoff for it to inherit. Rows accumulate with `sentAt: null` until that item
 * lands."* The item landed and did not build one, because a durable retry queue
 * needs the persistence the other half owned. This is the join.
 *
 * In-process on a timer rather than a `CRON_SECRET` endpoint, per BP §16: a
 * persistent process runs its own cron, and `ScheduleModule.forRoot()` is
 * already in `AppModule` for exactly this.
 *
 * ## What it is NOT
 *
 * It holds no policy. Which notices are due is the store's atomic claim; what to
 * do with a delivery is `decideNoticeOutcome` in the contract; how to send one
 * and write the verdict is `NoticeOutbox.settle`, shared with the inline path so
 * the two cannot diverge. One drain therefore covers all three producers — run
 * alerts, budget alerts and Live Activity updates — because they are one queue
 * (`DOS-delivery-observability`). What is left here is a loop and a bound, and
 * that is the whole of it.
 *
 * ## Two instances, and why there is no lock
 *
 * The claim leases a notice in the same operation that increments its attempt
 * count, so two sweepers cannot take one row (CP §6.3, the shape
 * `PairingCodeStore.claim` uses). N instances therefore each sweep on their own
 * timer, correctly and slightly wastefully. A leader election would remove the
 * waste and add a lock to a feature that currently needs no Redis; filed rather
 * than built (spec §8.2).
 */

/**
 * How often to sweep.
 *
 * Well under the shortest retry gap (`NOTICE_RETRY_BASE_MS`, one minute), so a
 * notice that becomes due waits for the backoff rather than for the sweeper —
 * an interval longer than the gap would silently make every retry late.
 */
const NOTICE_DRAIN_INTERVAL_MS = 15_000;

/**
 * How many notices one sweep may take. Bounded per CP §6.14: an unbounded drain
 * over a backlog is one long transaction against the transport, and the next
 * sweep is fifteen seconds away.
 */
const NOTICE_DRAIN_BATCH = 50;

@Injectable()
export class NoticeDrain {
  private readonly logger = new Logger(NoticeDrain.name);

  constructor(
    @Inject(RUN_NOTICE_STORE) private readonly notices: RunNoticeStore,
    private readonly outbox: NoticeOutbox,
  ) {}

  @Interval(NOTICE_DRAIN_INTERVAL_MS)
  async sweep(): Promise<void> {
    // Never rejects — a timer callback that throws is an unhandled rejection,
    // and the process this drain protects should not die of protecting it.
    await this.drainOnce(Date.now()).catch((error: unknown) => {
      this.logger.warn(`the notice drain could not run: ${String(error)}`);
    });
  }

  /**
   * One sweep. Returns how many notices it attempted, which is what a test
   * asserts on rather than waiting on a timer.
   *
   * Serial rather than concurrent: the notices in one batch usually belong to
   * one fleet and go out over one HTTP/2 session, so a parallel fan-out here
   * would be fifty requests racing for the same connection to gain nothing.
   */
  async drainOnce(nowMillis: number): Promise<number> {
    const claimed = await this.notices.claimDue(nowMillis, NOTICE_DRAIN_BATCH);
    if (claimed.length === 0) return 0;

    this.logger.log(`draining ${claimed.length} owed notice(s)`);
    for (const notice of claimed) {
      // `settle` swallows its own failures — see its comment. One notice that
      // cannot be settled must not abandon the rest of the batch.
      await this.outbox.settle(notice, nowMillis);
    }
    return claimed.length;
  }
}
