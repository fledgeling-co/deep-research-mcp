import type { LiveActivityContentState, PushDelivery } from '@dossier/contract';

/**
 * The push layer's own port.
 *
 * `RunNotifier` (in `runs/ports.ts`) returns `Promise<void>`, deliberately:
 * `RunsService` decides what is said and to whom, and a run must never fail
 * because a push did not. That is the right shape for its caller and the wrong
 * one for an outbox, which cannot decide whether to retry without knowing
 * *how* the send failed — "nobody holds a token" and "the stream reset" are the
 * same `void`.
 *
 * So the transport exposes wider methods rather than the ports being widened
 * for everyone. `ApnsRunNotifier` implements all of them: `notify` is the narrow
 * one `RunsService` sees, and the three `deliver*` methods below are the same
 * sends with their results returned, which is what `NoticeOutbox` and the drain
 * read.
 *
 * ## Three methods, not one that takes a stored row
 *
 * `DOS-delivery-observability` put all three producers in one outbox, and the
 * obvious move was to hand the transport a `RunNotice` and let it work out what
 * to do. That was rejected: `ApnsRunNotifier`'s own comment is that it "decides
 * nothing about who should hear or what should be said", and a transport that
 * reads outbox rows knows about retries, burial and channels. The dispatch lives
 * in `NoticeOutbox`, which is the thing that owns the row; the transport stays a
 * transport and keeps taking the arguments a send actually needs.
 */
export const RUN_NOTICE_SENDER = Symbol('RunNoticeSender');

export type RunNoticeSend = {
  fleetId: string;
  deviceIds: string[];
  title: string;
  body: string;
  runId: string;
  kind: string;
};

/** A budget alert: fleet-wide, and collapsed per provider and kind. */
export type BudgetNoticeSend = {
  fleetId: string;
  title: string;
  body: string;
  provider: string;
  kind: string;
};

/** A Live Activity: addressed by run, carrying the whole content state. */
export type ActivityNoticeSend = {
  fleetId: string;
  runId: string;
  state: LiveActivityContentState;
  event: 'update' | 'end';
  staleAtMillis: number | null;
  dismissAtMillis: number | null;
};

export interface RunNoticeSender {
  /** The same send `notify` performs, with the delivery result an outbox needs. */
  deliver(input: RunNoticeSend): Promise<PushDelivery>;

  /**
   * The push half of a budget notice. The email half is `HttpBudgetNotifier`'s
   * and is deliberately not stored — a retried notice must not re-send an email
   * that already arrived (spec §5).
   */
  deliverBudget(input: BudgetNoticeSend): Promise<PushDelivery>;

  /** A Live Activity update or end, with its delivery result. */
  deliverActivity(input: ActivityNoticeSend): Promise<PushDelivery>;
}
