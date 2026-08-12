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
import { formatCostBand, type CostBand } from './device';
import { isLiveRunState, type Run, type RunState } from './lifecycle';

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

// ── the collapse id ──────────────────────────────────────────────────────────

/**
 * `apns-collapse-id` is capped at 64 bytes, and over it APNs answers
 * `400 BadCollapseId` and drops the push.
 *
 * That cap was being exceeded by construction. `ApnsRunNotifier` built
 * `` `${runId}:${kind}` `` from a run id declared `z.string().max(64)`, so a
 * long run id produced a 73-byte header on the `question` notice — the one path
 * a person is actually blocked on. The push never left, and the rejection came
 * back classified as a plain failure, so the outbox retried it five times over
 * fifteen minutes before burying it.
 */
export const APNS_COLLAPSE_ID_MAX_BYTES = 64;

/** Hex characters of hash appended to a shortened id. */
const COLLAPSE_ID_HASH_CHARS = 8;

/** What survives the shortening: 64 − 8 hash − 1 separator. */
const COLLAPSE_ID_KEPT_BYTES = APNS_COLLAPSE_ID_MAX_BYTES - COLLAPSE_ID_HASH_CHARS - 1;

/**
 * The one place a collapse id is built, bounded at the wire limit.
 *
 * Parts are joined with `:` — they are ids and enum members, neither of which
 * contains one, so the join is unambiguous for every caller that exists.
 *
 * **Over the limit it truncates AND hashes.** Truncation alone would map two run
 * ids sharing a 55-byte prefix onto one collapse id, and APNs would then show
 * the user one notification for two different runs — the exact failure the rule
 * "never collapse two distinct events into one" forbids, arrived at from the
 * other direction. The hash is of the whole input, so distinctness survives the
 * shortening.
 *
 * No `node:crypto`: FNV-1a is eight lines and importing a Node builtin here
 * would make the phone's own vocabulary module Node-only for eight characters.
 */
export function apnsCollapseId(...parts: readonly string[]): string {
  const joined = parts.join(':');
  if (utf8Length(joined) <= APNS_COLLAPSE_ID_MAX_BYTES) return joined;
  const hash = fnv1a32(joined).toString(16).padStart(COLLAPSE_ID_HASH_CHARS, '0');
  return `${truncateToBytes(joined, COLLAPSE_ID_KEPT_BYTES)}:${hash}`;
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Truncate by BYTES without splitting a character.
 *
 * Iterated by code point (`for…of`), so a surrogate pair is never cut in half —
 * slicing the encoded bytes directly would produce a lone surrogate, which is an
 * invalid UTF-8 sequence in a header.
 */
function truncateToBytes(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let out = '';
  let used = 0;
  for (const character of value) {
    const size = encoder.encode(character).length;
    if (used + size > maxBytes) break;
    out += character;
    used += size;
  }
  return out;
}

function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    // `Math.imul` keeps the multiply in 32 bits; `*` would lose precision.
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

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

// ── a run, as a Live Activity ────────────────────────────────────────────────

/**
 * How long an ended Activity stays on screen.
 *
 * Mirrors `DossierKit.ActivityLifecycle.settledLinger`, and it has to: the phone
 * decides this for an Activity it ends itself, and the server decides it for an
 * Activity it ends remotely. Two numbers for one behaviour is a run that lingers
 * fifteen minutes on one path and four hours — ActivityKit's own default, which
 * is the stuck-Activity failure with system approval — on the other. Pinned
 * across the two languages by `push.fixtures.json`.
 */
export const ACTIVITY_SETTLED_LINGER_SECONDS = 15 * 60;

/**
 * How long a live Activity may go without an update before iOS dims it.
 *
 * `ActivityLifecycle.stallDeadline`, for the same reason. It is the phone's own
 * watchdog against a writer that has died, and setting it on every update is
 * what makes the Activity degrade honestly when this server stops sending.
 */
export const ACTIVITY_STALL_DEADLINE_SECONDS = 5 * 60;

/**
 * The final line an ended Activity carries, keyed on the state that ended it.
 *
 * These strings are **read** by the phone, not merely shown by it:
 * `DossierActivityState.dot` branches on `terminalNote == "Report ready"` to
 * pick the ok dot over the warn one. So the wording is a wire value that must
 * equal `ActivityLifecycle.Settlement.headline`, and it is pinned in the fixture
 * both languages read rather than matched by eye.
 *
 * A run state that is not terminal has no note — `null`, never an empty string,
 * because the Swift side treats nil as "still going".
 */
export const TERMINAL_ACTIVITY_NOTES = {
  done: 'Report ready',
  failed: 'Run failed',
  cancelled: 'Stopped',
  stalled: 'Stopped',
} as const;

export function terminalNoteFor(state: RunState): string | null {
  return state in TERMINAL_ACTIVITY_NOTES
    ? TERMINAL_ACTIVITY_NOTES[state as keyof typeof TERMINAL_ACTIVITY_NOTES]
    : null;
}

/**
 * When an ended Activity leaves the screen.
 *
 * Only a cancel dismisses at once, because the user is the one who pressed stop
 * and does not need to be told what they just did. Every other ending lingers,
 * because the mock draws each of them as a card read afterwards — "Stalled after
 * 4m 12s — $0.90 committed is not refunded" is the whole point of the ending
 * being visible. `ActivityLifecycle.dismissal(for:)` makes the same split.
 */
export function activityDismissAtMillis(state: RunState, nowMillis: number): number {
  return state === 'cancelled' ? nowMillis : nowMillis + ACTIVITY_SETTLED_LINGER_SECONDS * 1000;
}

/**
 * `~$3–7 estimated · panel of 5`.
 *
 * A BAND with the panel it buys, never a quote (DESIGN.md §7). Same sentence
 * `WidgetEntries.costBand` builds on the phone, so a run rendered from a local
 * snapshot and the same run rendered from a push do not print two different
 * cost lines for one number.
 */
export function activityCostLine(estimate: CostBand, panelSize: number): string {
  const band = formatCostBand(estimate);
  return panelSize > 0 ? `${band} estimated · panel of ${panelSize}` : `${band} estimated`;
}

/**
 * A run, as the phone's Live Activity sees it.
 *
 * The derivation lives here rather than in `apps/api` for the reason the whole
 * module exists: this is the shape the phone decodes, and a server that invents
 * its own view of a run is a server whose Activity disagrees with the run list
 * beside it.
 *
 * `awaitingAnswer` is deliberately **not** live. `DossierKit` makes the same
 * call — a run blocked on a person will not progress on its own, so it is not
 * something to watch, it is something to answer — and a spinning Activity for a
 * run that is waiting on you is the exact opposite of the prompt.
 */
export function liveActivityStateForRun(run: Run, nowMillis: number): LiveActivityContentState {
  const live = isLiveRunState(run.state);
  // A settled run's elapsed time stops at the moment it settled. Measuring it
  // against `now` would make a finished run's Activity keep counting up.
  const measuredAt = run.finishedAt ?? nowMillis;
  return liveActivityContentState({
    runId: run.id,
    title: run.title,
    machine: run.targetName,
    elapsed: Math.max(0, Math.round((measuredAt - run.startedAt) / 1000)),
    startedAtMillis: run.startedAt,
    running: run.members.filter((m) => m.state === 'running').length,
    done: run.members.filter((m) => m.state === 'done').length,
    retrying: run.members.filter((m) => m.state === 'retrying').length,
    costLine: activityCostLine(run.estimate, run.members.length),
    terminalNote: terminalNoteFor(run.state),
    isLive: live,
  });
}

// ── what a delivery attempt actually did ─────────────────────────────────────

/**
 * Five outcomes, and two of them have a consequence.
 *
 * - `dead` — APNs says this TOKEN will never work again. Prune it.
 * - `rejected` — APNs refused the REQUEST and will refuse an identical one
 *   identically: a bad topic, an over-long collapse id, a payload too large.
 *   The token is fine and must not be pruned; the notice cannot be saved and
 *   must not be retried.
 * - `failed` — this attempt did not land and another one might. Transient.
 *
 * `rejected` was carved out of `failed` by `DOS-apns-resilience`, and the two
 * are **disjoint**: `sent + dead + rejected + failed + unconfigured` equals how
 * many tokens were tried. One bucket holding both a 503 and a `PayloadTooLarge`
 * is what made `decideNoticeOutcome` retry a notice that could never arrive —
 * the brief's "a `BadDeviceToken` retried with backoff is a bug that looks like
 * resilience", one layer up.
 */
export const PUSH_OUTCOMES = ['sent', 'dead', 'rejected', 'failed', 'unconfigured'] as const;
export type PushOutcome = (typeof PUSH_OUTCOMES)[number];

export const pushDeliverySchema = z.object({
  sent: z.number().int().min(0),
  dead: z.number().int().min(0),
  /** Permanently refused by APNs. Disjoint from `failed`; see `PUSH_OUTCOMES`. */
  rejected: z.number().int().min(0),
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
  rejected: 0,
  failed: 0,
  unconfigured: 0,
  unaddressable: true,
};

export function tallyDelivery(outcomes: readonly PushOutcome[]): PushDelivery {
  if (outcomes.length === 0) return { ...EMPTY_DELIVERY };
  return {
    sent: outcomes.filter((o) => o === 'sent').length,
    dead: outcomes.filter((o) => o === 'dead').length,
    rejected: outcomes.filter((o) => o === 'rejected').length,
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
    rejected: a.rejected + b.rejected,
    failed: a.failed + b.failed,
    unconfigured: a.unconfigured + b.unconfigured,
    unaddressable: a.unaddressable && b.unaddressable,
  };
}

// ── the notice outbox policy (DOS-notice-durability) ─────────────────────────

/**
 * How long APNs should keep trying to deliver an alert.
 *
 * Here rather than in `PushService`, which is where it was, because a second
 * reader appeared: the outbox's age horizon below is this same hour, and
 * `DOS-push-transport` recorded "two numbers were about to become four" as the
 * defect it caught one round earlier. One number, one behaviour.
 */
export const ALERT_EXPIRY_SECONDS = 60 * 60;

/**
 * The store-and-forward policy for a run notice.
 *
 * `DOS-run-persistence` recorded a notice durably and could not send it;
 * `DOS-push-transport` sent one and did not record it. Composing them needs a
 * stated answer to "what is retried, how often, and what makes a notice dead",
 * because — the brief's own words — *a notice retried forever is a different
 * bug*.
 *
 * The decision is a pure function of a `PushDelivery` rather than a method on
 * the notifier, and it lives here beside `tallyDelivery` for the same reason
 * that does: a rule asserted through a service is a rule tested at one remove
 * from itself.
 */

/** Five attempts, then buried. The bound that holds independently of the clock. */
export const NOTICE_MAX_ATTEMPTS = 5;

/**
 * The first retry gap. Doubles per attempt: 1m, 2m, 4m, 8m — four retries, all
 * of them inside the hour below, so the attempt bound and the age bound do not
 * fight over which one ends a notice.
 */
export const NOTICE_RETRY_BASE_MS = 60_000;

/**
 * How long a claimed notice is held before another sweeper may take it.
 *
 * Equal to the first retry gap on purpose: a claim IS a retry interval spent
 * optimistically. If the process holding it dies mid-send, the lease lapses and
 * the next sweep picks the notice up — which is the whole property this feature
 * exists to provide, applied to the drain itself.
 */
export const NOTICE_CLAIM_LEASE_MS = NOTICE_RETRY_BASE_MS;

/**
 * The age at which a notice is dead however many attempts are left.
 *
 * Derived, not chosen: it is the same hour the alert's own `apns-expiration`
 * header carries. Past it APNs discards the push rather than delivering it, so a
 * retry after that point is retrying something that cannot arrive.
 */
export const NOTICE_MAX_AGE_MS = ALERT_EXPIRY_SECONDS * 1000;

/**
 * Why a notice will never be sent. All five are recorded; none is a silent drop.
 *
 * - `unaddressable` — nobody in the fleet holds a matching token. **This is the
 *   revocation case:** `DELETE /v1/devices/me/push-token` removes the token, the
 *   next attempt finds no registration, and waiting changes nothing, because the
 *   only thing that would is a fresh registration — and a device that
 *   re-registers gets fresh notices rather than an hour of stale ones.
 * - `unconfigured` — there is no transport at all. Not transient: a deployment
 *   fact that cannot change while the process lives. Retrying against it is a
 *   slower way of pretending it might work, which is what A7 of
 *   `DOS-push-transport` refuses.
 * - `rejected` — every token was refused permanently or is dead. APNs has
 *   answered, and it will answer the same way in a minute
 *   (`DOS-apns-resilience`).
 * - `expired` — older than `NOTICE_MAX_AGE_MS`.
 * - `attempts` — `NOTICE_MAX_ATTEMPTS` reached.
 */
export const NOTICE_DEATH_REASONS = [
  'unaddressable',
  'unconfigured',
  'rejected',
  'expired',
  'attempts',
] as const;
export type NoticeDeathReason = (typeof NOTICE_DEATH_REASONS)[number];

export type NoticeVerdict =
  | { outcome: 'sent' }
  | { outcome: 'retry'; nextAttemptAt: number }
  | { outcome: 'dead'; reason: NoticeDeathReason };

/**
 * What to do with a notice whose send has just returned.
 *
 * `attempts` counts the attempt that produced `delivery` — a caller increments
 * before sending, so the first call arrives with `attempts: 1`.
 *
 * The order matters and is the order of the table in the spec. `sent` first,
 * because one arrival is a delivery: the fan-out is per token and a notice is
 * addressed to people, not to tokens. Then the two that can never improve, then
 * the two bounds, then the only genuinely transient case.
 */
export function decideNoticeOutcome(input: {
  delivery: PushDelivery;
  attempts: number;
  createdAt: number;
  nowMillis: number;
}): NoticeVerdict {
  const { delivery, attempts, createdAt, nowMillis } = input;

  if (delivery.sent > 0) return { outcome: 'sent' };
  if (delivery.unaddressable) return { outcome: 'dead', reason: 'unaddressable' };
  if (delivery.unconfigured > 0) return { outcome: 'dead', reason: 'unconfigured' };

  /**
   * Nothing arrived, somebody was addressed, and the transport is configured —
   * so every token tried came back `dead` or `rejected` unless one came back
   * `failed`. With no transient failure left there is nothing time can change,
   * and the notice is dead NOW rather than five attempts and fifteen minutes
   * from now.
   *
   * This is the half `DOS-notice-durability` could not build: it saw one
   * `failed` bucket holding both a 503 and a `PayloadTooLarge`, and the brief's
   * line for that is exact — *a `BadDeviceToken` retried with backoff is a bug
   * that looks like resilience*. Placed after the two terminal checks and before
   * the two bounds because it is terminal knowledge, not a bound.
   *
   * Something must actually have been refused. A delivery that counted nothing
   * at all while claiming to be addressable is a state no tally produces, and if
   * one ever arrives it falls through to the bounds and retries — the safe
   * direction, and the one this subsystem already picks everywhere else: at
   * worst a duplicate banner, never a lost one.
   */
  if (delivery.dead + delivery.rejected > 0 && delivery.failed === 0) {
    return { outcome: 'dead', reason: 'rejected' };
  }

  if (nowMillis - createdAt >= NOTICE_MAX_AGE_MS) return { outcome: 'dead', reason: 'expired' };
  if (attempts >= NOTICE_MAX_ATTEMPTS) return { outcome: 'dead', reason: 'attempts' };

  return {
    outcome: 'retry',
    // `Math.max(attempts, 1)` so a caller that has not yet incremented cannot
    // produce a gap of half the base through a negative exponent.
    nextAttemptAt: nowMillis + NOTICE_RETRY_BASE_MS * 2 ** (Math.max(attempts, 1) - 1),
  };
}

// ── who a notice is for, and what a dead one is worth (DOS-delivery-observability)

/**
 * Which producer a stored notice came from.
 *
 * The outbox `DOS-notice-durability` built could describe exactly one kind of
 * send — two strings to a list of devices — so the two producers that also lose
 * a delivery when the process dies had nothing to be stored as. This is what
 * lets one outbox hold all three rather than each growing its own, which is the
 * shape `DOS-apns-resilience` §8.1 filed and this feature's brief forbids in as
 * many words: *one outbox, not three*.
 *
 * - `run` — an alert about a run: it landed, it asked, it failed.
 * - `budget` — a spend warning or breach. Fleet-wide, and paired with an email
 *   leg that is deliberately NOT stored (spec §5).
 * - `activity` — a Live Activity content state. The one channel that supersedes
 *   rather than stacks, because it is a snapshot and a stale one is worse than
 *   none (spec §4).
 */
export const NOTICE_CHANNELS = ['run', 'budget', 'activity'] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

/**
 * Is a burial routine, or is it somebody's problem?
 *
 * The brief asks for exactly this distinction: *dead because the device revoked
 * its token* against *dead because APNs kept failing*. Both were recorded at
 * `warn`, which is why "recorded" never became "told" — the most common burial
 * there is shared a log level with a missing deployment credential, and a warn
 * stream whose routine case is its loudest case is a stream nobody reads.
 *
 * Only `unaddressable` is expected, and it is expected because it IS the revoke
 * rule working: `DELETE /v1/devices/me/push-token` removes the token, the next
 * attempt finds no registration, and the notice is buried instead of retried for
 * an hour. Nothing is wrong; a phone signed out.
 *
 * The other four are all facts about the DEPLOYMENT rather than about a
 * particular user — no transport configured, a request APNs will always refuse,
 * an hour of unreachability, five failed attempts. That is why the operator view
 * built on this needs no tenant identifier to be actionable (spec §6).
 */
export const NOTICE_DEATH_SEVERITIES = ['expected', 'actionable'] as const;
export type NoticeDeathSeverity = (typeof NOTICE_DEATH_SEVERITIES)[number];

export function noticeDeathSeverity(reason: NoticeDeathReason): NoticeDeathSeverity {
  return reason === 'unaddressable' ? 'expected' : 'actionable';
}

/** The window the operator view reports over. A day: long enough to hold an outage. */
export const DELIVERY_HEALTH_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The shortest outbox retention any deployment can have.
 *
 * Defined **as** the view's window rather than as a number that happens to be
 * larger, because the constraint is a relationship: a retention window that
 * erases yesterday makes the operator view answer a narrower question than it
 * does today (`DOS-delivery-observability` §11.4). Two independent constants
 * would satisfy that on the day they were written and drift the first time
 * either moved. This way widening the view widens the floor in the same edit.
 */
export const NOTICE_RETENTION_FLOOR_MS = DELIVERY_HEALTH_WINDOW_MS;

/**
 * The operator's retention window, held to the floor above.
 *
 * A clamp rather than a validation error: the number arrives from an
 * environment variable at boot, and a process that refuses to start because
 * someone typed `1` has turned a cost setting into an outage. Anything that is
 * not a positive finite number is also the floor — the same direction
 * `anonymousRetentionDays` chose, and for the same reason. A typo must never be
 * able to delete more than the default would.
 */
export function clampNoticeRetentionMs(requestedMs: number): number {
  if (!Number.isFinite(requestedMs) || requestedMs <= 0) return NOTICE_RETENTION_FLOOR_MS;
  return Math.max(requestedMs, NOTICE_RETENTION_FLOOR_MS);
}

/** Bounded, per CP §6.14. The view is a summary; the tail is not the record. */
export const MAX_DEAD_NOTICES_RETURNED = 20;

/**
 * How long a `lastError` may be when it leaves the API.
 *
 * Capped rather than passed through: it is a transport error message, and an
 * unbounded string from a dependency is the one field on this view that nothing
 * else constrains.
 */
export const MAX_NOTICE_ERROR_CHARS = 200;

/**
 * Applied in the STORE rather than at the edge, so both adapters cap identically
 * — `run-notice.store.contract.ts` compares their output, and a cap applied on
 * one side of that comparison would read as the two stores disagreeing.
 */
export function capNoticeError(error: string | null): string | null {
  if (error === null) return null;
  return error.length <= MAX_NOTICE_ERROR_CHARS ? error : `${error.slice(0, MAX_NOTICE_ERROR_CHARS)}…`;
}

export const deadNoticeTallySchema = z.object({
  channel: z.enum(NOTICE_CHANNELS),
  reason: z.enum(NOTICE_DEATH_REASONS),
  count: z.number().int().min(0),
});
export type DeadNoticeTally = z.infer<typeof deadNoticeTallySchema>;

/**
 * One buried notice, named by what makes it diagnosable and by nothing else.
 *
 * No `fleetId`, no `runId`, no address. Every actionable reason is a deployment
 * fact, so none of them is diagnosed by knowing whose notice died — and the one
 * reason that is tenant-level is the expected one nobody chases (spec §6).
 */
export const deadNoticeSampleSchema = z.object({
  channel: z.enum(NOTICE_CHANNELS),
  kind: z.string(),
  reason: z.enum(NOTICE_DEATH_REASONS),
  attempts: z.number().int().min(0),
  deadAt: z.number().int(),
  lastError: z.string().nullable(),
});
export type DeadNoticeSample = z.infer<typeof deadNoticeSampleSchema>;

/**
 * What the outbox is doing, for somebody who can act on it.
 *
 * `overdue` is the one number that is about the DRAIN rather than about APNs: a
 * notice that is unsent, unburied and already past `nextAttemptAt` is one the
 * sweeper has not reached. A handful is a sweep in flight; a rising count means
 * the drain is not running, which is a failure the burial counts cannot show
 * because a notice that is never attempted is never buried either.
 */
export const deliveryHealthSchema = z.object({
  readAt: z.number().int(),
  windowMillis: z.number().int().min(0),
  /** Unsent and unburied, at any age. */
  pending: z.number().int().min(0),
  /** Pending AND already due. The drain's own backlog. */
  overdue: z.number().int().min(0),
  /** Delivered inside the window. */
  sent: z.number().int().min(0),
  /** Buried inside the window, by channel and reason. */
  dead: z.array(deadNoticeTallySchema),
  /** The newest actionable burials, newest first. */
  recent: z.array(deadNoticeSampleSchema),
});
export type DeliveryHealth = z.infer<typeof deliveryHealthSchema>;

/**
 * The two totals, derived rather than carried.
 *
 * Not fields on the wire: a count that can disagree with the tallies it came
 * from is a second opinion, and the console and the API's own tests should be
 * reading the same arithmetic (CP §6.3).
 */
export function tallyDeathSeverity(tallies: readonly DeadNoticeTally[]): {
  expected: number;
  actionable: number;
} {
  let expected = 0;
  let actionable = 0;
  for (const tally of tallies) {
    if (noticeDeathSeverity(tally.reason) === 'expected') expected += tally.count;
    else actionable += tally.count;
  }
  return { expected, actionable };
}
