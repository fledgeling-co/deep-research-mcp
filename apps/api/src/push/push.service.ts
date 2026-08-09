import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ALERT_EXPIRY_SECONDS,
  EMPTY_DELIVERY,
  alertPayload,
  apnsCollapseId,
  liveActivityPayload,
  tallyDelivery,
  type LiveActivityContentState,
  type LiveActivityEvent,
  type PushDelivery,
  type PushOutcome,
  type PushTokenKind,
} from '@dossier/contract';
import { DEVICE_STORE, type DeviceStore } from '../pairing/ports';
import { ApnsClient } from './apns.client';

/**
 * Who a notice reaches, and what happens to a token that has died.
 *
 * `ApnsClient` knows how to send one push. This knows which tokens exist, sends
 * to each of them, and — the part with a consequence — prunes the ones APNs says
 * are gone. That is acceptance A1, and it is here rather than in the client
 * because pruning is a registry operation and the client has no registry.
 *
 * Every method returns a `PushDelivery` rather than void. `DOS-keys-budgets`
 * reported `unaddressable: true` rather than faking a delivery and was right to;
 * this preserves that honesty at a finer grain — a caller can tell "nobody to
 * send to" from "sent to three" from "the transport is not configured", and none
 * of those three is reported as another.
 */

/**
 * How long a progress update is worth trying to deliver.
 *
 * A progress update is worthless once it is superseded, so it expires quickly
 * and collapses on the run — otherwise a phone that was in a tunnel receives an
 * hour of stale run states in a burst.
 *
 * Its sibling, `ALERT_EXPIRY_SECONDS`, moved into `@dossier/contract` when
 * `DOS-notice-durability` gave the outbox an age horizon derived from it: two
 * readers of one number is exactly the drift `DOS-push-transport` recorded
 * catching one round earlier. This one still has a single reader and stays here.
 */
const ACTIVITY_UPDATE_EXPIRY_SECONDS = 5 * 60;

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly apns: ApnsClient,
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
  ) {}

  get configured(): boolean {
    return this.apns.configured;
  }

  /**
   * An alert to named devices — a clarifying question, a budget warning, a run
   * that landed.
   *
   * **`deviceIds` omitted means the whole fleet; `deviceIds: []` means nobody,
   * and the two must never collapse into each other.** A budget notice is about
   * the fleet and omits it. A clarifying question passes the list `routeQuestion`
   * produced, and that list is empty when routing decided nobody should be
   * disturbed — treating empty as "everyone" would turn a deliberate silence
   * into a fleet-wide banner, which is the loudest possible way to get this
   * wrong.
   */
  async alertDevices(input: {
    fleetId: string;
    /** Omit for the whole fleet. An empty array addresses nobody. */
    deviceIds?: string[];
    title: string;
    body: string;
    data?: Record<string, string>;
    collapseId?: string;
  }): Promise<PushDelivery> {
    return this.fanOut({
      fleetId: input.fleetId,
      deviceIds: input.deviceIds,
      kinds: ['alert'],
      build: () => ({
        payload: alertPayload({ title: input.title, body: input.body, data: input.data }),
        collapseId: input.collapseId,
        expirationSeconds: Math.floor(Date.now() / 1000) + ALERT_EXPIRY_SECONDS,
      }),
    });
  }

  /**
   * Update — or end — the Live Activity for one run.
   *
   * The reason this exists at all, in `DOS-widgets`' own words: the common case
   * is a run dispatched from the phone to a Mac, so the phone is not the writer.
   * A Live Activity is updated by someone sending it an update, and if the phone
   * is not doing the work, that someone is this.
   *
   * Addressed by RUN, not by device: an Activity's push token belongs to one
   * Activity, which belongs to one run, and a caller that had to know which
   * device started it would be keeping a second copy of that fact.
   */
  async updateLiveActivity(input: {
    fleetId: string;
    runId: string;
    state: LiveActivityContentState;
    event: Extract<LiveActivityEvent, 'update' | 'end'>;
    /** Epoch millis; the reader's own watchdog, so the phone dims it if we die. */
    staleAtMillis?: number | null;
    /** Epoch millis; only read on an end. */
    dismissAtMillis?: number | null;
    /** An ending may also raise a banner. An update never should. */
    alert?: { title: string; body: string } | null;
    nowMillis?: number;
  }): Promise<PushDelivery> {
    const now = input.nowMillis ?? Date.now();
    return this.fanOut({
      fleetId: input.fleetId,
      kinds: ['liveActivityUpdate'],
      runId: input.runId,
      build: () => ({
        payload: liveActivityPayload({
          state: input.state,
          event: input.event,
          nowMillis: now,
          staleAtMillis: input.staleAtMillis,
          dismissAtMillis: input.dismissAtMillis,
          alert: input.alert,
        }),
        event: input.event,
        // One collapse id per RUN, not per phase — the product judgement
        // `DOS-push-transport` §9.4 left open, settled in
        // `spec-DOS-apns-resilience` §4. A Live Activity is one surface showing
        // one run's current state, and every update replaces that surface
        // wholesale, so any two updates for one run are redundant by
        // construction. The `end` sharing the id is the same argument rather
        // than an exception: APNs keeps the newest, the end is last, and the
        // progress it replaces is worthless.
        collapseId: apnsCollapseId(input.runId),
        expirationSeconds:
          Math.floor(now / 1000) +
          (input.event === 'end' ? ALERT_EXPIRY_SECONDS : ACTIVITY_UPDATE_EXPIRY_SECONDS),
      }),
    });
  }

  // ── the fan-out ────────────────────────────────────────────────────────────

  private async fanOut(input: {
    fleetId: string;
    deviceIds?: string[];
    kinds: PushTokenKind[];
    runId?: string;
    build: () => {
      payload: Record<string, unknown>;
      event?: LiveActivityEvent;
      collapseId?: string;
      expirationSeconds?: number;
    };
  }): Promise<PushDelivery> {
    const registrations = await this.devices.listPushTokens(input.fleetId, {
      deviceIds: input.deviceIds,
      kinds: input.kinds,
      runId: input.runId,
    });

    // Nobody to send to. Reported as unaddressable rather than as a success or a
    // failure, because it is neither and the difference is actionable: it means
    // no device has registered, not that the transport is broken.
    if (registrations.length === 0) return { ...EMPTY_DELIVERY };

    // Unconfigured is answered once rather than once per token, so a fleet of
    // four devices does not produce four identical warnings.
    if (!this.apns.configured) {
      return {
        sent: 0,
        dead: 0,
        rejected: 0,
        failed: 0,
        unconfigured: registrations.length,
        unaddressable: false,
      };
    }

    const request = input.build();
    const outcomes: PushOutcome[] = [];

    for (const registration of registrations) {
      const result = await this.apns.send({
        token: registration.token.token,
        kind: registration.token.kind,
        payload: request.payload,
        event: request.event,
        collapseId: request.collapseId,
        expirationSeconds: request.expirationSeconds,
      });
      outcomes.push(result.outcome);

      if (result.outcome === 'dead') {
        // A1: pruned rather than retried for ever.
        await this.devices.pruneDeadPushToken(registration.token.token);
        this.logger.log(
          `pruned a dead push token for device ${registration.deviceId}: ${result.reason ?? 'no reason given'}`,
        );
      } else if (result.outcome === 'rejected') {
        // NOT pruned. A rejection is about the request — an over-long collapse
        // id, a payload too large, a bad topic — and the token is fine. Pruning
        // one here would unsubscribe a working device because we sent it
        // something malformed, which is A1 inverted.
        this.logger.warn(
          `push to device ${registration.deviceId} was rejected by APNs and will not be retried: ` +
            `${result.reason ?? 'no reason given'}`,
        );
      } else if (result.outcome === 'failed') {
        this.logger.warn(
          `push to device ${registration.deviceId} failed: ${result.reason ?? 'no reason given'}`,
        );
      }
    }

    return tallyDelivery(outcomes);
  }
}
