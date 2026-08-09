import { Inject, Injectable, Logger } from '@nestjs/common';
import { decideNoticeOutcome, type PushDelivery } from '@dossier/contract';
import { RUN_NOTICE_STORE, type RunNotice, type RunNoticeStore, type RunNotifier } from '../runs/ports';
import { RUN_NOTICE_SENDER, type RunNoticeSend, type RunNoticeSender } from './ports';

/**
 * `RUN_NOTIFIER`, composed: record, then send, then mark.
 *
 * Two merged features built the two halves of one thing.
 * `DOS-run-persistence` recorded a notice durably so a drain could find one that
 * was owed after a restart, and could not send. `DOS-push-transport` sent one,
 * and did not record. One token cannot have two providers, so the transport won
 * — correctly, since a notifier that records and never delivers is worse than
 * one that delivers and forgets — and a delivery that failed while the process
 * died was simply gone.
 *
 * ## Why this composes rather than teaching the transport to write rows
 *
 * `ApnsRunNotifier`'s own comment is the argument: it "decides nothing about who
 * should hear or what should be said", it receives and sends. Durability is a
 * second concern with a policy of its own — what retries, how often, what is
 * dead — and a transport that also owns a retry policy is two things wearing one
 * name. So the transport stays exactly what it was and this holds it.
 *
 * The composition also keeps the property `PushModule`'s warning exists for.
 * `RUN_NOTIFIER` and `RUN_ACTIVITY_NOTIFIER` still resolve to **one**
 * `ApnsRunNotifier`, and therefore one `PushService`, and therefore one HTTP/2
 * session to APNs: the sender injected here is `useExisting` on that same
 * instance. Two `useClass` bindings never appear.
 *
 * ## Nothing here can fail a run
 *
 * `RunsService` voids `notify` with a catch, and this keeps the promise from its
 * own end. A store that cannot append still lets the send happen; a send that
 * throws still leaves the row for the drain. The one thing it must never do is
 * propagate, because losing a report because a push did not go out would invert
 * what matters (`runs/ports.ts`).
 */
@Injectable()
export class DurableRunNotifier implements RunNotifier {
  private readonly logger = new Logger(DurableRunNotifier.name);

  constructor(
    @Inject(RUN_NOTICE_STORE) private readonly notices: RunNoticeStore,
    @Inject(RUN_NOTICE_SENDER) private readonly sender: RunNoticeSender,
  ) {}

  async notify(input: RunNoticeSend): Promise<void> {
    const now = Date.now();

    let notice: RunNotice;
    try {
      // Recorded FIRST. Everything after this point can die without losing the
      // notice, which is the whole of what this feature adds.
      notice = await this.notices.append({
        fleetId: input.fleetId,
        runId: input.runId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        deviceIds: [...input.deviceIds],
        createdAt: now,
      });
    } catch (error: unknown) {
      // The outbox is unreachable. Send anyway rather than staying silent: a
      // best-effort notice is what this feature replaced, and it is still
      // better than none. What is lost is the retry, and the log says so.
      this.logger.warn(
        `could not record the ${input.kind} notice for run ${input.runId}; sending without a retry: ${String(error)}`,
      );
      await this.sender.deliver(input).catch((sendError: unknown) => {
        this.logger.warn(`run ${input.runId} ${input.kind} notice failed: ${String(sendError)}`);
      });
      return;
    }

    await this.settle(notice, now);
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
  async settle(notice: RunNotice, nowMillis: number): Promise<void> {
    let delivery: PushDelivery;
    let lastError: string | null = null;

    try {
      delivery = await this.sender.deliver({
        fleetId: notice.fleetId,
        deviceIds: notice.deviceIds,
        title: notice.title,
        body: notice.body,
        runId: notice.runId,
        kind: notice.kind,
      });
    } catch (error: unknown) {
      lastError = String(error);
      // A throw is the transient case: the transport was reached for, and it
      // broke. Reported as `failed` rather than `unaddressable` — we did not
      // learn that nobody holds a token, we learned nothing at all, and
      // `unaddressable` is terminal.
      delivery = { sent: 0, dead: 0, rejected: 0, failed: 1, unconfigured: 0, unaddressable: false };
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
        return;
      }

      if (verdict.outcome === 'retry') {
        await this.notices.reschedule(notice.id, verdict.nextAttemptAt, lastError);
        return;
      }

      await this.notices.bury(notice.id, nowMillis, verdict.reason, lastError);
      // At `warn`, because a notice that will never arrive is a thing somebody
      // may want to know about — and nobody is told yet, which is filed
      // (spec §8.1) rather than quietly true.
      this.logger.warn(
        `run ${notice.runId} ${notice.kind} notice is dead (${verdict.reason}) after ` +
          `${notice.attempts} attempt(s)${lastError === null ? '' : `: ${lastError}`}`,
      );
    } catch (error: unknown) {
      // The verdict could not be written. The notice keeps whatever state it
      // had, which for a claimed row means the lease lapses and it is tried
      // again — the safe direction: at worst a duplicate banner, never a lost
      // one, and never a run that failed because of a notice.
      this.logger.warn(
        `could not settle the ${notice.kind} notice for run ${notice.runId}: ${String(error)}`,
      );
    }
  }
}
