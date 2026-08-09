import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  decideNoticeOutcome,
  liveActivityContentStateSchema,
  noticeDeathSeverity,
  type PushDelivery,
} from '@dossier/contract';
import {
  RUN_NOTICE_STORE,
  type NewRunNotice,
  type RunNotice,
  type RunNoticeStore,
} from '../runs/ports';
import {
  RUN_NOTICE_SENDER,
  type ActivityNoticeSend,
  type BudgetNoticeSend,
  type RunNoticeSend,
  type RunNoticeSender,
} from './ports';

/**
 * The outbox: record, then send, then mark. One of them, for all three
 * producers.
 *
 * `DOS-notice-durability` built this shape and could only hold one kind of
 * notice — two strings to a list of devices — so the two producers that also
 * lose a delivery when the process dies were left out and each filed the gap
 * (`DOS-notice-durability` §8.1, `DOS-apns-resilience` §8.1). A budget breach
 * and a Live Activity update got the transport's in-request retry, which
 * survives a blip and loses an outage, and nothing more.
 *
 * The brief's first requirement was structural: *one outbox, not three*. So the
 * mechanism moved out of `DurableRunNotifier` — which is now the thin
 * `RUN_NOTIFIER` adapter over it — and the row gained a channel. Three thin port
 * adapters, one store, one drain, one policy. A second mechanism would give
 * `decideNoticeOutcome` three callers that each decide separately what counts as
 * dead, which is the shape this feature exists to prevent.
 *
 * ## Nothing here can fail its caller
 *
 * `RunsService` voids its notify with a catch and `pushActivity` voids its
 * update; the budget notifier must still send an email when a push fails. So
 * this keeps the promise from its own end: a store that cannot append still lets
 * the send happen, a send that throws still leaves the row for the drain, and
 * neither propagates. Losing a report because a push did not go out would
 * invert what matters (`runs/ports.ts`).
 */
@Injectable()
export class NoticeOutbox {
  private readonly logger = new Logger(NoticeOutbox.name);

  constructor(
    @Inject(RUN_NOTICE_STORE) private readonly notices: RunNoticeStore,
    @Inject(RUN_NOTICE_SENDER) private readonly sender: RunNoticeSender,
  ) {}

  /**
   * Put a notice in the outbox and try it once, now.
   *
   * Returns the inline attempt's delivery, which the run and activity adapters
   * discard and the budget notifier reads — it has a second channel to merge
   * with, and `unaddressable` only survives when *both* reached nobody.
   */
  async enqueue(input: NewRunNotice): Promise<PushDelivery> {
    let notice: RunNotice;
    try {
      // Recorded FIRST. Everything after this point can die without losing the
      // notice, which is the whole of what this mechanism adds.
      notice = await this.notices.append(input);
    } catch (error: unknown) {
      // The outbox is unreachable. Send anyway rather than staying silent: a
      // best-effort notice is what this replaced, and it is still better than
      // none. What is lost is the retry, and the log says so.
      this.logger.warn(
        `could not record the ${input.channel} notice; sending without a retry: ${String(error)}`,
      );
      return this.dispatch(sendOf(input)).catch((sendError: unknown) => {
        this.logger.warn(`${input.channel} notice failed: ${String(sendError)}`);
        return TRANSPORT_THREW;
      });
    }

    return this.settle(notice, notice.createdAt);
  }

  /**
   * One attempt at one notice, and the verdict written down.
   *
   * Shared with `NoticeDrain` on purpose — the inline path and the drained path
   * must not be two implementations of "send and mark", because the way that
   * fails is a rule that holds on the path a test drives and not on the one
   * production takes.
   *
   * `notice.attempts` already counts the attempt about to be made: `append`
   * leases the row and `claimDue` increments it, so both callers arrive with a
   * claimed notice and `decideNoticeOutcome` never has to guess whose turn it is.
   */
  async settle(notice: RunNotice, nowMillis: number): Promise<PushDelivery> {
    let delivery: PushDelivery;
    let lastError: string | null = null;

    try {
      delivery = await this.dispatch(sendOf(notice));
    } catch (error: unknown) {
      lastError = String(error);
      // A throw is the transient case: the transport was reached for, and it
      // broke. Reported as `failed` rather than `unaddressable` — we did not
      // learn that nobody holds a token, we learned nothing at all, and
      // `unaddressable` is terminal.
      delivery = TRANSPORT_THREW;
    }

    const verdict = decideNoticeOutcome({
      delivery,
      attempts: notice.attempts,
      createdAt: notice.createdAt,
      nowMillis,
    });

    try {
      if (verdict.outcome === 'sent') {
        await this.notices.markSent(notice.id, nowMillis);
        return delivery;
      }

      if (verdict.outcome === 'retry') {
        await this.notices.reschedule(notice.id, verdict.nextAttemptAt, lastError);
        return delivery;
      }

      await this.notices.bury(notice.id, nowMillis, verdict.reason, lastError);
      this.report(notice, verdict.reason, lastError);
    } catch (error: unknown) {
      // The verdict could not be written. The notice keeps whatever state it
      // had, which for a claimed row means the lease lapses and it is tried
      // again — the safe direction: at worst a duplicate banner, never a lost
      // one, and never a caller that failed because of a notice.
      this.logger.warn(
        `could not settle the ${notice.channel} notice ${notice.id}: ${String(error)}`,
      );
    }
    return delivery;
  }

  /**
   * A burial, at the level its reason deserves.
   *
   * Every burial used to log at `warn`, including `unaddressable` — which is the
   * revoke rule working, is the most common burial there is, and shares nothing
   * with a deployment that has no APNs credentials. A warn stream whose routine
   * case is its loudest case is a stream nobody reads, and that is precisely why
   * "recorded" never became "told" (spec §7).
   *
   * The level follows `noticeDeathSeverity` rather than being chosen here, so
   * the console's badge and this log line cannot disagree about which burials
   * matter.
   */
  private report(notice: RunNotice, reason: RunNotice['deadReason'], lastError: string | null): void {
    if (reason === null) return;
    const line =
      `${notice.channel} notice ${notice.kind} is dead (${reason}) after ` +
      `${notice.attempts} attempt(s)${lastError === null ? '' : `: ${lastError}`}`;
    if (noticeDeathSeverity(reason) === 'expected') {
      this.logger.log(line);
      return;
    }
    this.logger.warn(line);
  }

  /**
   * A stored notice, put back on the wire it came from.
   *
   * Exhaustive over the channel union and ending in a `never`, so a fourth
   * producer fails the build here rather than being silently dropped by a
   * default branch. The fleet ledger records the opposite mistake — "an
   * exhaustive refusal map missing a kind a sibling had added" — as a defect
   * that existed on no branch and passed on every one.
   */
  private async dispatch(send: NoticeSend): Promise<PushDelivery> {
    switch (send.channel) {
      case 'run':
        return this.sender.deliver(send.input);
      case 'budget':
        return this.sender.deliverBudget(send.input);
      case 'activity': {
        // The one payload whose shape can break a send, checked where a failure
        // has somewhere to go. The row is `Mixed` in Mongo (see
        // `run.schemas.ts`), so a state written by an older version of this code
        // is a real possibility — and a request that cannot be built will not
        // build in a minute either, so it is reported as a permanent rejection
        // and `decideNoticeOutcome` buries it now rather than in fifteen.
        const parsed = liveActivityContentStateSchema.safeParse(send.input.state);
        if (!parsed.success) {
          this.logger.warn(
            `run ${send.input.runId} has a Live Activity state this build cannot send`,
          );
          return { sent: 0, dead: 0, rejected: 1, failed: 0, unconfigured: 0, unaddressable: false };
        }
        return this.sender.deliverActivity({ ...send.input, state: parsed.data });
      }
      default: {
        const exhaustive: never = send;
        return exhaustive;
      }
    }
  }
}

/** What a transport that threw tells us: nothing, transiently. */
const TRANSPORT_THREW: PushDelivery = {
  sent: 0,
  dead: 0,
  rejected: 0,
  failed: 1,
  unconfigured: 0,
  unaddressable: false,
};

type NoticeSend =
  | { channel: 'run'; input: RunNoticeSend }
  | { channel: 'budget'; input: BudgetNoticeSend }
  | { channel: 'activity'; input: ActivityNoticeSend };

/**
 * The send a notice describes, from either end of its life.
 *
 * Takes the new notice OR the stored row, because the inline fallback — the
 * store is unreachable, send anyway — has no row to work from, and two copies of
 * "how a budget notice becomes a send" is how the fallback path quietly stops
 * matching the one every test drives.
 */
function sendOf(notice: NewRunNotice | RunNotice): NoticeSend {
  switch (notice.channel) {
    case 'run':
      return {
        channel: 'run',
        input: {
          fleetId: notice.fleetId,
          deviceIds: notice.deviceIds,
          title: notice.title,
          body: notice.body,
          runId: notice.runId,
          kind: notice.kind,
        },
      };
    case 'budget':
      return {
        channel: 'budget',
        input: {
          fleetId: notice.fleetId,
          title: notice.title,
          body: notice.body,
          provider: notice.payload.provider,
          kind: notice.kind,
        },
      };
    case 'activity':
      return {
        channel: 'activity',
        input: {
          fleetId: notice.fleetId,
          runId: notice.runId,
          state: notice.payload.state,
          event: notice.payload.event,
          staleAtMillis: notice.payload.staleAtMillis,
          dismissAtMillis: notice.payload.dismissAtMillis,
        },
      };
    default: {
      const exhaustive: never = notice;
      return exhaustive;
    }
  }
}
