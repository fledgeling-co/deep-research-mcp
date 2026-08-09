import { Injectable, Logger } from '@nestjs/common';
import type { RunNotifier } from '../runs/ports';
import { PushService } from './push.service';

/**
 * `RUN_NOTIFIER`, finally connected to something.
 *
 * `DOS-run-lifecycle` declared this port with exactly the right shape and bound
 * it to `RecordingRunNotifier`, which appends to an array. Its own comment named
 * the reason — "`DOS-widgets` and `DOS-auth-billing` own the transports" — and
 * neither of them built one. This is the transport.
 *
 * The port stays narrow deliberately, and nothing here widens it: this class
 * decides nothing about who should hear or what should be said. It receives a
 * fleet, a set of devices and two strings, and puts them on the wire.
 */
@Injectable()
export class ApnsRunNotifier implements RunNotifier {
  private readonly logger = new Logger(ApnsRunNotifier.name);

  constructor(private readonly push: PushService) {}

  async notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void> {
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
      // stack a second identical one.
      collapseId: `${input.runId}:${input.kind}`,
    });

    // Logged rather than thrown. `RunsService` already voids this call with a
    // catch, and the port's own comment says why: losing a report because a push
    // did not go out would invert what matters. But a notice that reached nobody
    // is still worth a line — an unaddressable fleet is a real product state,
    // not a non-event.
    if (delivery.unaddressable) {
      this.logger.log(
        `run ${input.runId} ${input.kind} notice: no device in fleet ${input.fleetId} has registered for push`,
      );
    } else if (delivery.sent === 0) {
      this.logger.warn(
        `run ${input.runId} ${input.kind} notice reached nobody: ` +
          `${delivery.failed} failed, ${delivery.dead} dead, ${delivery.unconfigured} unconfigured`,
      );
    }
  }
}
