import { Injectable, Logger } from '@nestjs/common';
import { apnsCollapseId, type PushDelivery } from '@dossier/contract';
import type { RunNotifier } from '../runs/ports';
import type {
  ActivityNoticeSend,
  BudgetNoticeSend,
  RunNoticeSend,
  RunNoticeSender,
} from './ports';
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
export class ApnsRunNotifier implements RunNotifier, RunNoticeSender {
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
   * The push half of a budget notice.
   *
   * Fleet-wide, so `deviceIds` is OMITTED rather than passed as an empty array:
   * `PushService.alertDevices` treats the two as opposites, and `[]` here would
   * send every breach to nobody. A budget belongs to the fleet rather than to
   * the machine that happened to configure it.
   */
  async deliverBudget(input: BudgetNoticeSend): Promise<PushDelivery> {
    return this.push.alertDevices({
      fleetId: input.fleetId,
      title: input.title,
      body: input.body,
      data: { kind: `budget:${input.kind}`, provider: input.provider },
      // One live notice per provider per kind: a warn that re-fires as spend
      // creeps up replaces its banner rather than stacking, and a warn never
      // replaces a breach. Bounded at the header's 64 bytes by the builder — a
      // provider name is not length-checked anywhere on the way here.
      collapseId: apnsCollapseId('budget', input.provider, input.kind),
    });
  }

  /**
   * The Live Activity for one run, updated or ended.
   *
   * Addressed by run rather than by device: an Activity's push token belongs to
   * one Activity, which belongs to one run. `unaddressable` here is the ordinary
   * case rather than a problem — most fleets are Macs, and a Mac has no Live
   * Activity — so it is logged at debug, unlike an alert nobody received.
   *
   * Returns the delivery rather than voiding it, which is the same split
   * `notify` and `deliver` already make: `DurableActivityNotifier` holds the
   * narrow `RunActivityNotifier` port `RunsService` calls, and the outbox needs
   * to know *how* a send failed before it can decide whether time will help.
   */
  async deliverActivity(input: ActivityNoticeSend): Promise<PushDelivery> {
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

    return delivery;
  }
}
