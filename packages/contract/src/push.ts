/**
 * The push vocabulary.
 *
 * Three merged items each decided that a notice was owed and none of them could
 * send one: `DOS-widgets` started its Live Activity with `pushType: nil`,
 * `DOS-run-lifecycle` bound `RunNotifier` to a recorder, and `DOS-keys-budgets`
 * posted a notice to a registry keyed on an account most users do not have. This
 * module is the vocabulary those three share, and it exists here rather than in
 * `apps/api` for one reason that is load-bearing: **the phone's decoder and the
 * server's encoder must agree, and nothing type-checks one against the other.**
 *
 * See `push.fixtures.json`, which both languages read.
 */

import { z } from 'zod';

// ── tokens ───────────────────────────────────────────────────────────────────

/**
 * Three tokens, three lifetimes, and conflating them is the classic APNs bug.
 *
 * - `alert` — the device's own token from `registerForRemoteNotifications`. One
 *   per install, changes on restore or reinstall.
 * - `liveActivityStart` — ActivityKit's *push-to-start* token. One per app, and
 *   the only way to begin an Activity the phone did not start itself.
 * - `liveActivityUpdate` — one per Activity, and therefore one per RUN. It dies
 *   with the Activity, which is why it carries a `runId` and the other two do not.
 */
export const PUSH_TOKEN_KINDS = ['alert', 'liveActivityStart', 'liveActivityUpdate'] as const;
export type PushTokenKind = (typeof PUSH_TOKEN_KINDS)[number];

/**
 * Lowercase hex, bounded at both ends.
 *
 * Not a bare `.min()` string (CP §1). The token is interpolated into the APNs
 * request path `/3/device/${token}`, so an unvalidated one is a request-
 * splitting surface — a token containing a space or a newline would let a caller
 * write the rest of the HTTP/2 pseudo-header set. A device token is 64 hex
 * characters; ActivityKit's are longer and Apple does not commit to a length, so
 * the ceiling is generous and the ALPHABET is what does the work.
 */
export const pushTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{64,256}$/, 'A push token is 64–256 lowercase hex characters');

export const APNS_ENVIRONMENTS = ['sandbox', 'production'] as const;
export type ApnsEnvironment = (typeof APNS_ENVIRONMENTS)[number];

/**
 * A registered token, as stored against a device.
 *
 * `environment` rides along because a sandbox token sent to the production host
 * returns `BadDeviceToken` — indistinguishable, at the wire, from a token that
 * has genuinely died. Recording which host minted it is what stops a TestFlight
 * build's tokens being pruned as dead on every send.
 */
export const devicePushTokenSchema = z.object({
  kind: z.enum(PUSH_TOKEN_KINDS),
  token: pushTokenSchema,
  /** Set for `liveActivityUpdate` and null for the other two. */
  runId: z.string().max(64).nullable(),
  environment: z.enum(APNS_ENVIRONMENTS),
  registeredAt: z.number().int(),
});
export type DevicePushToken = z.infer<typeof devicePushTokenSchema>;

export const registerPushTokenSchema = devicePushTokenSchema
  .omit({ registeredAt: true })
  .strict();
export type RegisterPushToken = z.infer<typeof registerPushTokenSchema>;

export const revokePushTokenSchema = z.object({ token: pushTokenSchema }).strict();
export type RevokePushToken = z.infer<typeof revokePushTokenSchema>;

/**
 * How many tokens one device may hold.
 *
 * A device accumulates one `liveActivityUpdate` token per run, and an Activity's
 * token is dead the moment the Activity ends. Without a ceiling the device
 * document grows for ever on a write any paired client can make. Oldest is
 * evicted, so the live run's token is the last thing to go.
 */
export const MAX_TOKENS_PER_DEVICE = 32;

// ── APNs request shape ───────────────────────────────────────────────────────

export type ApnsPushType = 'alert' | 'liveactivity';

export function apnsPushTypeFor(kind: PushTokenKind): ApnsPushType {
  return kind === 'alert' ? 'alert' : 'liveactivity';
}

/**
 * The `apns-topic` header.
 *
 * A Live Activity push uses the app's bundle id with `.push-type.liveactivity`
 * appended. Sending one to the bare bundle id is accepted by the connection and
 * rejected with `TopicDisallowed`, which reads like an entitlement problem and
 * is not.
 */
export function apnsTopicFor(bundleId: string, kind: PushTokenKind): string {
  return kind === 'alert' ? bundleId : `${bundleId}.push-type.liveactivity`;
}

export type LiveActivityEvent = 'start' | 'update' | 'end';

/**
 * `apns-priority`.
 *
 * 10 delivers immediately; 5 lets the system schedule it for power. A clarifying
 * question and an ending are worth waking a phone for — the question is blocking
 * a run and the ending is what stops a frozen Activity. Progress is not: a
 * 60-minute run reporting every few seconds at priority 10 is a phone that buzzes
 * for an hour, and Apple throttles a Live Activity's high-priority updates
 * anyway.
 */
export function apnsPriorityFor(kind: PushTokenKind, event?: LiveActivityEvent): 5 | 10 {
  if (kind === 'alert') return 10;
  return event === 'update' ? 5 : 10;
}

/**
 * Seconds between the Unix epoch and Apple's reference date, 2001-01-01.
 *
 * **This constant is the whole reason this module exists.** ActivityKit decodes
 * `aps.content-state` with a plain `JSONDecoder`, whose default date strategy is
 * `.deferredToDate` — a bare `Double` counted from 2001, not from 1970. A server
 * sending Unix seconds is 978,307,200 seconds out, APNs still answers 200, and
 * the Activity renders a run that started in 1970. Nothing fails.
 */
export const APPLE_REFERENCE_EPOCH_SECONDS = 978_307_200;

/** Epoch millis → the `Double` Swift's default `JSONDecoder` reads into a `Date`. */
export function toAppleReferenceSeconds(epochMillis: number): number {
  return epochMillis / 1000 - APPLE_REFERENCE_EPOCH_SECONDS;
}

/** The inverse, for reading a payload back. */
export function fromAppleReferenceSeconds(seconds: number): number {
  return Math.round((seconds + APPLE_REFERENCE_EPOCH_SECONDS) * 1000);
}

// ── the Live Activity content state ──────────────────────────────────────────

/**
 * Every field of `DossierKit.DossierActivityState`, in its own order and its own
 * names.
 *
 * Written as a schema rather than a type so the fixture can be *validated*
 * rather than only compared: a field that changes shape fails here, and a field
 * that changes name fails the Swift decode in `LiveActivityWireTests`.
 */
export const liveActivityContentStateSchema = z.object({
  runId: z.string(),
  title: z.string(),
  machine: z.string(),
  elapsed: z.number(),
  /** Apple-reference seconds. See `APPLE_REFERENCE_EPOCH_SECONDS`. */
  startedAt: z.number(),
  running: z.number().int(),
  done: z.number().int(),
  retrying: z.number().int(),
  costLine: z.string().nullable(),
  terminalNote: z.string().nullable(),
  isLive: z.boolean(),
});
export type LiveActivityContentState = z.infer<typeof liveActivityContentStateSchema>;

export function liveActivityContentState(input: {
  runId: string;
  title: string;
  machine: string;
  /** Seconds. */
  elapsed: number;
  /** Epoch millis; converted here so no call site has to remember. */
  startedAtMillis: number;
  running: number;
  done: number;
  retrying: number;
  /** `~$3–7 estimated · panel of 5`. A band, never a quote (DESIGN.md §7). */
  costLine?: string | null;
  /** Null while live; the reason it stopped once it has. */
  terminalNote?: string | null;
  isLive: boolean;
}): LiveActivityContentState {
  return {
    runId: input.runId,
    title: input.title,
    machine: input.machine,
    elapsed: input.elapsed,
    startedAt: toAppleReferenceSeconds(input.startedAtMillis),
    running: input.running,
    done: input.done,
    retrying: input.retrying,
    costLine: input.costLine ?? null,
    terminalNote: input.terminalNote ?? null,
    isLive: input.isLive,
  };
}

/**
 * The full APNs body for a Live Activity push.
 *
 * Note that `timestamp` and `stale-date` are **Unix** seconds while
 * `content-state.startedAt` is Apple-reference seconds. That is not an
 * inconsistency to tidy up: the outer fields are read by APNs and iOS, which use
 * Unix seconds, and the inner one is read by `JSONDecoder`, which does not. Both
 * are produced here precisely so no call site has to hold that difference in its
 * head.
 */
export function liveActivityPayload(input: {
  state: LiveActivityContentState;
  event: LiveActivityEvent;
  /** Epoch millis of the push itself. APNs discards an out-of-order update by it. */
  nowMillis: number;
  /** Epoch millis after which iOS may dim the Activity as stale. */
  staleAtMillis?: number | null;
  /** Epoch millis at which an ENDED Activity leaves the screen. */
  dismissAtMillis?: number | null;
  /** The alert an `end` may also raise. Omitted for a silent update. */
  alert?: { title: string; body: string } | null;
}): Record<string, unknown> {
  const aps: Record<string, unknown> = {
    timestamp: Math.floor(input.nowMillis / 1000),
    event: input.event,
    'content-state': input.state,
  };
  if (input.staleAtMillis !== undefined && input.staleAtMillis !== null) {
    aps['stale-date'] = Math.floor(input.staleAtMillis / 1000);
  }
  if (input.event === 'end' && input.dismissAtMillis !== undefined && input.dismissAtMillis !== null) {
    aps['dismissal-date'] = Math.floor(input.dismissAtMillis / 1000);
  }
  if (input.alert) {
    aps.alert = { title: input.alert.title, body: input.alert.body };
  }
  return { aps };
}

/** The APNs body for a plain alert. */
export function alertPayload(input: {
  title: string;
  body: string;
  /** Custom keys, which APNs requires to sit BESIDE `aps`, never inside it. */
  data?: Record<string, string>;
}): Record<string, unknown> {
  return {
    aps: { alert: { title: input.title, body: input.body }, sound: 'default' },
    ...(input.data ?? {}),
  };
}

// ── what a delivery attempt actually did ─────────────────────────────────────

/**
 * Four outcomes, and `dead` is the one with a consequence.
 *
 * `dead` means APNs says this token will never work again — prune it. `failed`
 * means this attempt did not land and the token may still be good.
 */
export const PUSH_OUTCOMES = ['sent', 'dead', 'failed', 'unconfigured'] as const;
export type PushOutcome = (typeof PUSH_OUTCOMES)[number];

export const pushDeliverySchema = z.object({
  sent: z.number().int().min(0),
  dead: z.number().int().min(0),
  failed: z.number().int().min(0),
  unconfigured: z.number().int().min(0),
  /**
   * Nobody could be addressed at all — no tokens, not a transport failure.
   *
   * Kept distinct from `failed: n` on purpose. `DOS-keys-budgets` reported this
   * rather than faking a delivery and was right to; the value of the honesty
   * survives only if the field keeps meaning exactly "there was nobody to send
   * to" rather than absorbing "we tried and it did not work".
   */
  unaddressable: z.boolean(),
});
export type PushDelivery = z.infer<typeof pushDeliverySchema>;

export const EMPTY_DELIVERY: PushDelivery = {
  sent: 0,
  dead: 0,
  failed: 0,
  unconfigured: 0,
  unaddressable: true,
};

export function tallyDelivery(outcomes: readonly PushOutcome[]): PushDelivery {
  if (outcomes.length === 0) return { ...EMPTY_DELIVERY };
  return {
    sent: outcomes.filter((o) => o === 'sent').length,
    dead: outcomes.filter((o) => o === 'dead').length,
    failed: outcomes.filter((o) => o === 'failed').length,
    unconfigured: outcomes.filter((o) => o === 'unconfigured').length,
    unaddressable: false,
  };
}

/** Two channels' results, combined. Addressable if EITHER reached somebody. */
export function mergeDelivery(a: PushDelivery, b: PushDelivery): PushDelivery {
  return {
    sent: a.sent + b.sent,
    dead: a.dead + b.dead,
    failed: a.failed + b.failed,
    unconfigured: a.unconfigured + b.unconfigured,
    unaddressable: a.unaddressable && b.unaddressable,
  };
}
