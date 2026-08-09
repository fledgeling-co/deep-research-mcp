import { Injectable } from '@nestjs/common';
import type { RunNotifier } from '../runs/ports';
import { NoticeOutbox } from './notice.outbox';

/**
 * `RUN_NOTIFIER`, over the outbox.
 *
 * Two merged features built the two halves of one thing.
 * `DOS-run-persistence` recorded a notice durably so a drain could find one that
 * was owed after a restart, and could not send. `DOS-push-transport` sent one,
 * and did not record. One token cannot have two providers, so the transport won
 * — correctly, since a notifier that records and never delivers is worse than
 * one that delivers and forgets — and a delivery that failed while the process
 * died was simply gone.
 *
 * `DOS-notice-durability` composed them here, and the composition is now one
 * layer down: the record-send-mark mechanism is `NoticeOutbox`, shared with the
 * budget and Live Activity producers that were losing deliveries the same way
 * (`DOS-delivery-observability`). What is left in this class is the adapter — a
 * `RunNotifier` on one side, a channel on the other — and that is the whole of
 * it.
 *
 * **The binding is unchanged.** `RUN_NOTIFIER` still resolves to this class, and
 * `test/app.module.spec.ts` still pins it; that assertion is the guard
 * `DOS-push-transport` added against a restored placeholder binding and it was
 * not worth disturbing to move a mechanism.
 *
 * ## Nothing here can fail a run
 *
 * `RunsService` voids `notify` with a catch, and the outbox keeps the promise
 * from its own end — a store that cannot append still sends, a send that throws
 * still leaves the row for the drain. Losing a report because a push did not go
 * out would invert what matters (`runs/ports.ts`).
 */
@Injectable()
export class DurableRunNotifier implements RunNotifier {
  constructor(private readonly outbox: NoticeOutbox) {}

  async notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void> {
    await this.outbox.enqueue({
      channel: 'run',
      fleetId: input.fleetId,
      runId: input.runId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      // Copied, so the caller's array cannot change under a row that is about to
      // be retried against it.
      deviceIds: [...input.deviceIds],
      createdAt: Date.now(),
    });
  }
}
