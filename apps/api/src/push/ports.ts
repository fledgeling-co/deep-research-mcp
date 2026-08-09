import type { PushDelivery } from '@dossier/contract';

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
 * So the transport exposes a second, wider method rather than the port being
 * widened for everyone. `ApnsRunNotifier` implements both: `notify` is the
 * narrow one `RunsService` sees, and `deliver` is the same send with its result
 * returned, which is what `DurableRunNotifier` and the drain read.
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

export interface RunNoticeSender {
  /** The same send `notify` performs, with the delivery result an outbox needs. */
  deliver(input: RunNoticeSend): Promise<PushDelivery>;
}
