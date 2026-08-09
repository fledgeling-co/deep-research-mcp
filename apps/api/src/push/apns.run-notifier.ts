import { Injectable, Logger } from '@nestjs/common';
import { apnsCollapseId, type LiveActivityContentState, type PushDelivery } from '@dossier/contract';
import type { RunActivityNotifier, RunNotifier } from '../runs/ports';
import type { RunNoticeSend, RunNoticeSender } from './ports';
import { PushService } from './push.service';

/**
 * `RUN_NOTIFIER` and `RUN_ACTIVITY_NOTIFIER`, finally connected to something.
 *
 * `DOS-run-lifecycle` declared the first port with exactly the right shape and
 * bound it to `RecordingRunNotifier`, which appends to an array. Its own comment
 * named the reason — "`DOS-widgets` and `DOS-auth-billing` own the transports" —
 * and neither of them built one. This is the transport.
 *
 * Both ports on one class because they are one job — putting a run event on the
 * wire — differing only in which APNs push type carries it. Two classes would be
 * two copies of the same constructor and the same logging rule.
 *
 * Nothing here widens either port: this decides nothing about who should hear or
 * what should be said. It receives a fleet, a set of devices and either two
 * strings or a content state, and sends them.
 */
@Injectable()
export class ApnsRunNotifier implements RunNotifier, RunActivityNotifier, RunNoticeSender {
  private readonly logger = new Logger(ApnsRunNotifier.name);

  constructor(private readonly push: PushService) {}

  /**
   * The narrow port `RunsService` holds. Its result is deliberately `void`.
   *
   * Everything it does is `deliver` below; the split exists because the outbox
   * needs the delivery result to decide whether a failure can improve with time,
   * and `RunsService` needs the opposite — a call it can void and forget.
   */
  async notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void> {
    await this.deliver(input);
  }

  async deliver(input: RunNoticeSend): Promise<PushDelivery> {
    const delivery = await this.push.alertDevices({
      fleetId: input.fleetId,
      deviceIds: input.deviceIds,
      title: input.title,
      body: input.body,
      // Custom keys, which the client reads to open the right screen. APNs
      // requires them beside `aps`, never inside it.
      data: { runId: input.runId, kind: input.kind },
      // One notice per run per kind. A run that asks the same question twice
      // because its executor retried should replace the banner rather than
      // stack a second identical one — and the four kinds stay distinct,
      // because a person told their run landed has not been told the question
      // it asked first.
      //
      // Built rather than interpolated: a run id is `z.string().max(64)` and
      // `apns-collapse-id` caps at 64 bytes, so `${runId}:question` was a
      // 73-byte header APNs answered with `BadCollapseId` — on the one path a
      // person is actually blocked on.
      collapseId: apnsCollapseId(input.runId, input.kind),
    });

    // Logged rather than thrown. `RunsService` already voids this call with a
    // catch, and the port's own comment says why: losing a report because a push
    // did not go out would invert what matters. But a notice that reached nobody
    // is still worth a line — an unaddressable fleet is a real product state,
    // not a non-event.
    //
    // What happens NEXT to a notice that reached nobody is no longer nothing:
    // `DurableRunNotifier` reads the value returned below and either retries it
    // or buries it with a reason (`DOS-notice-durability`).
    if (delivery.unaddressable) {
      this.logger.log(
        `run ${input.runId} ${input.kind} notice: no device in fleet ${input.fleetId} has registered for push`,
      );
    } else if (delivery.sent === 0) {
      this.logger.warn(
        `run ${input.runId} ${input.kind} notice reached nobody: ` +
          `${delivery.failed} failed, ${delivery.rejected} rejected, ${delivery.dead} dead, ` +
          `${delivery.unconfigured} unconfigured`,
      );
    }

    return delivery;
  }

  /**
   * The Live Activity for one run, updated or ended.
   *
   * Addressed by run rather than by device: an Activity's push token belongs to
   * one Activity, which belongs to one run. `unaddressable` here is the ordinary
   * case rather than a problem — most fleets are Macs, and a Mac has no Live
   * Activity — so it is logged at debug, unlike an alert nobody received.
   */
  async update(input: {
    fleetId: string;
    runId: string;
    state: LiveActivityContentState;
    event: 'update' | 'end';
    staleAtMillis?: number | null;
    dismissAtMillis?: number | null;
  }): Promise<void> {
    const delivery = await this.push.updateLiveActivity({
      fleetId: input.fleetId,
      runId: input.runId,
      state: input.state,
      event: input.event,
      staleAtMillis: input.staleAtMillis,
      dismissAtMillis: input.dismissAtMillis,
    });

    if (delivery.unaddressable) {
      this.logger.debug(
        `run ${input.runId} has no Live Activity registered in fleet ${input.fleetId}`,
      );
    } else if (delivery.sent === 0) {
      this.logger.warn(
        `run ${input.runId} Live Activity ${input.event} reached nobody: ` +
          `${delivery.failed} failed, ${delivery.rejected} rejected, ${delivery.dead} dead, ` +
          `${delivery.unconfigured} unconfigured`,
      );
    }
  }
}
