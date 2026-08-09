import { Injectable } from '@nestjs/common';
import type { LiveActivityContentState } from '@dossier/contract';
import type { RunActivityNotifier } from '../runs/ports';
import { NoticeOutbox } from './notice.outbox';

/**
 * `RUN_ACTIVITY_NOTIFIER`, over the same outbox the run notices use.
 *
 * `DOS-apns-resilience` §8.1 filed exactly this: a Live Activity update got the
 * transport's three attempts over seconds and none of the store-and-forward, so
 * an APNs outage lasting minutes lost it outright — and the update that matters
 * most is the `end`, because a Live Activity that never receives one sits on the
 * lock screen until iOS's own stale timer expires.
 *
 * ## Why durability alone would have made this worse
 *
 * A Live Activity payload is a **snapshot**, not an event. Replaying a
 * four-minute-old one paints stale progress on a widget, and if the run has
 * since finished it paints a live frame over an ended one. So the outbox
 * supersedes on this channel: appending an activity notice discards any unsent
 * one for the same run, which is the key `apnsCollapseId(runId)` already
 * collapses on over the wire — "any two updates for one run are redundant by
 * construction" (`PushService.updateLiveActivity`). A retry therefore always
 * carries the newest state, and an `end` replaces the `update` it superseded.
 *
 * The narrowness of the port is unchanged: this decides nothing about run
 * state. It receives a state that was already decided and puts it in the outbox.
 */
@Injectable()
export class DurableActivityNotifier implements RunActivityNotifier {
  constructor(private readonly outbox: NoticeOutbox) {}

  async update(input: {
    fleetId: string;
    runId: string;
    state: LiveActivityContentState;
    event: 'update' | 'end';
    staleAtMillis?: number | null;
    dismissAtMillis?: number | null;
  }): Promise<void> {
    await this.outbox.enqueue({
      channel: 'activity',
      fleetId: input.fleetId,
      runId: input.runId,
      // The event is what a person reading the operator view wants to see: an
      // `end` that never arrived is a stuck Activity, and an `update` that never
      // arrived is a stale one.
      kind: input.event,
      payload: {
        state: input.state,
        event: input.event,
        staleAtMillis: input.staleAtMillis ?? null,
        dismissAtMillis: input.dismissAtMillis ?? null,
      },
      createdAt: Date.now(),
    });
  }
}
