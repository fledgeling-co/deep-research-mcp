import { Schema } from 'mongoose';
import {
  FAILURE_CLASSES,
  MEMBER_STATES,
  NOTICE_CHANNELS,
  NOTICE_DEATH_REASONS,
  RUN_STATES,
  RUN_TIERS,
} from '@dossier/contract';

/**
 * The run, question and notice collections — the three `apps/api` stores that
 * had no durable adapter until now.
 *
 * ## Why this file is the one that stops money going missing
 *
 * `usage.openRuns[]`, the `ledger` row and the credit reservation are all
 * durable already and all keyed by a run id. That id is minted by
 * `POST /v1/runs` and spent against by `POST /v1/budgets/commit`. While the run
 * itself lived only in memory, a restart between those two calls left a
 * reservation keyed to a run that existed nowhere: `settle` takes its
 * "found no open commitment" branch and does nothing, so the reservation sits
 * on the usage row for the rest of the period and quietly shrinks a budget for
 * a run that never happened. The asymmetry was the defect, not the forgetting.
 *
 * ## `id`, and why both schemas set `{ id: false }`
 *
 * CP §6.3 names `id` among Mongoose's reserved pathnames. `RunDoc.id` and
 * `QuestionDoc.id` are the run and question ids and cannot be renamed without
 * changing a port that three services are written against, so the collision is
 * resolved the other way: `{ id: false }` in the schema options suppresses
 * Mongoose's default `id` virtual, leaving the declared path unambiguous.
 * `deviceSchema` declares an `id` path without this and gets away with it;
 * that is recorded in the spec rather than changed here.
 *
 * ## The indexes, and what each one is for
 *
 * - `{ fleetId, id }` unique on runs and questions. Unique because the upsert's
 *   filter is the identity of the document — two racing upserts of one run must
 *   resolve to one row, enforced by the database rather than by every caller
 *   happening to use the same filter (CP §6.3). Compound and fleet-first
 *   because every read is scoped by the credential's fleet (CP §4 A01), so the
 *   index matches the filter the access-control rule requires rather than one a
 *   later handler might drift to.
 * - `{ fleetId, startedAt: -1 }` on runs — `listByFleet`'s sort, exactly. Its
 *   direction matches `MemoryRunStore`'s comparator; two stores ordering
 *   differently would pass every unit test and reorder a user's run list in
 *   production only.
 * - `{ fleetId, runId, answeredAt, askedAt }` on questions — `open`'s filter
 *   and then its tiebreak. `open` returns the OLDEST unanswered question, which
 *   is the opposite direction from the run list, and an index stopping at
 *   `runId` would leave that sort to be done in memory.
 * - `{ sentAt, deadAt, nextAttemptAt }` on notices — the drain's claim filter and
 *   then its sort. It does NOT lead with `fleetId`, unlike every other index
 *   here, because the drain is a process-wide sweeper rather than a request; see
 *   `runNoticeSchema` below.
 *
 * Every sub-schema carries `_id: false`. Without it a `.lean()` read returns
 * members and deliveries carrying an `_id` the memory store's `structuredClone`
 * never produces, and the two adapters stop being interchangeable in a way no
 * service test would see.
 *
 * The enums are derived from the contract's own `as const` tuples rather than
 * retyped (CP §6.3). A member state added there and not here would be rejected
 * at write time by a schema nobody thought to update.
 */

export const RUN_MODEL = 'Run';
export const QUESTION_MODEL = 'ClarifyingQuestion';
export const RUN_NOTICE_MODEL = 'RunNotice';

/** A cost BAND, and it stays one (DESIGN.md §7) — two numbers, never a quote. */
const estimateSchema = new Schema(
  {
    lowUsd: { type: Number, required: true, min: 0 },
    highUsd: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const memberSchema = new Schema(
  {
    id: { type: String, required: true },
    label: { type: String, required: true },
    state: { type: String, required: true, enum: [...MEMBER_STATES] },
    failure: { type: String, enum: [...FAILURE_CLASSES, null], default: null },
    attempt: { type: Number, required: true, min: 0, default: 0 },
    resumeAt: { type: Number, default: null },
    detail: { type: String, required: true, default: '' },
  },
  { _id: false, id: false },
);

export const runSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    id: { type: String, required: true },
    title: { type: String, required: true, maxlength: 200 },
    summary: { type: String, default: null },
    question: { type: String, required: true },
    state: { type: String, required: true, enum: [...RUN_STATES] },
    tier: { type: String, required: true, enum: [...RUN_TIERS] },
    targetId: { type: String, required: true },
    targetName: { type: String, required: true },
    originDeviceId: { type: String, required: true },
    startedAt: { type: Number, required: true },
    finishedAt: { type: Number, default: null },
    lastProgressAt: { type: Number, required: true },
    members: { type: [memberSchema], default: [] },
    estimate: { type: estimateSchema, required: true },
    reason: { type: String, default: null },
    reportSlug: { type: String, default: null },
    /**
     * The optimistic-concurrency token — see `RunStore.save`.
     *
     * Declared rather than leaning on Mongoose's own `__v`: `versionKey: false`
     * turns that off here, and `__v` is incremented by document saves rather
     * than by the `findOneAndUpdate` this store writes with, so it would never
     * move. `default: 1` is what a document written before this feature reads
     * back as, which is exactly right — it is stored, so it is not
     * `UNSTORED_REVISION`, and the first caller to read and write it advances it
     * from there. Nothing is backfilled.
     */
    revision: { type: Number, required: true, min: 1, default: 1 },
  },
  { collection: 'runs', versionKey: false, id: false },
);

runSchema.index({ fleetId: 1, id: 1 }, { unique: true });
runSchema.index({ fleetId: 1, startedAt: -1 });

const deliverySchema = new Schema(
  {
    deviceId: { type: String, required: true },
    deviceName: { type: String, required: true },
    isOrigin: { type: Boolean, required: true },
  },
  { _id: false },
);

export const questionSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    id: { type: String, required: true },
    runId: { type: String, required: true },
    ordinal: { type: Number, required: true, min: 1 },
    total: { type: Number, required: true, min: 1 },
    prompt: { type: String, required: true },
    helpText: { type: String, default: null },
    field: { type: String, default: null },
    askedAt: { type: Number, required: true },
    answeredAt: { type: Number, default: null },
    answeredByDeviceId: { type: String, default: null },
    answer: { type: String, default: null },
    // Delivery bookkeeping, never client data — `toQuestion` in `RunsService`
    // is an explicit mapper for exactly this reason.
    deliveredTo: { type: [deliverySchema], default: [] },
    /** The optimistic-concurrency token — same rule, same reasoning as `runSchema`. */
    revision: { type: Number, required: true, min: 1, default: 1 },
  },
  { collection: 'run_questions', versionKey: false, id: false },
);

questionSchema.index({ fleetId: 1, id: 1 }, { unique: true });
questionSchema.index({ fleetId: 1, runId: 1, answeredAt: 1, askedAt: 1 });

/**
 * The notice outbox.
 *
 * A notice is an event rather than a projection: "a question was asked at 14:02"
 * is not recoverable from a run whose question has since been answered, so it
 * cannot be rebuilt from run state and has to be written down.
 *
 * `deviceIds` mirrors the port's own array verbatim rather than being expanded
 * into a row per device. Per-device delivery state is the transport's decision,
 * and inventing it here would hand it a contract it then has to break.
 *
 * ## What `DOS-notice-durability` added, and why each field is here
 *
 * The row was write-only: `sentAt: null` and nothing that could ever set it.
 * Store-and-forward needs three more things, and no more than three.
 *
 * - **`id`.** `RunNotifier.notify` returns void and the row had no identity, so
 *   "record, then send, then **mark**" had nothing to mark. Declared rather than
 *   leaning on `_id`, because `.lean()` returns `_id` and the memory adapter has
 *   no such field — two stores that differ by a key are not interchangeable, and
 *   `run.stores.contract.ts` exists to say so. `{ id: false }` in the options for
 *   the reason the other two schemas set it (CP §6.3: `id` is a reserved
 *   pathname).
 * - **`attempts` and `nextAttemptAt`.** The claim leases a notice by pushing
 *   `nextAttemptAt` forward in the same operation that increments `attempts`, so
 *   two sweepers cannot take one row and a sweeper that dies mid-send loses
 *   nothing.
 * - **`deadAt`, `deadReason`, `lastError`.** A notice that will never arrive is
 *   buried with the reason recorded rather than deleted or left to be retried
 *   for ever. `deadReason` is enumerated from the contract's own tuple rather
 *   than retyped, so a reason added there and not here would be rejected at
 *   write time by a schema nobody thought to update.
 *
 * ## The index, and why the old one could not stay
 *
 * `{ fleetId, sentAt, createdAt }` was written for "the drain query the
 * transport will run". The drain that exists sweeps every fleet — it is a
 * process-wide sweeper with no caller and no credential — so its filter cannot
 * lead with `fleetId`, and an index that does would not serve it. Replaced by
 * `{ sentAt, deadAt, nextAttemptAt }`, which is the claim's filter and then its
 * sort, exactly. `{ fleetId, createdAt }` remains for `listByFleet`.
 *
 * ## What `DOS-delivery-observability` added, and why nothing had to migrate
 *
 * Three producers now share this one outbox instead of one producer having it
 * and the other two losing a delivery whenever the process died. Every change
 * below is **additive or a relaxation**, so no existing document is rewritten
 * and no backfill runs:
 *
 * - **`channel`,** defaulted to `run`. A row written before this feature IS a
 *   run notice, and Mongoose applies a default for a missing path on read.
 * - **`runId` and `deviceIds` relaxed to nullable.** Relaxing `required`
 *   validation affects new writes only. `deviceIds: null` means *the whole
 *   fleet* and `[]` means *nobody* — `PushService.alertDevices` states that the
 *   two must never collapse into each other, so the row has to be able to say
 *   both, and a budget notice says `null`.
 * - **`title` and `body` defaulted to empty.** An Activity carries a content
 *   state, not two strings.
 * - **`payload`, as `Mixed`.** Deliberately unschematised: the three channels
 *   carry different shapes, and a sub-schema with every field optional would
 *   round-trip a budget payload as `{ provider, state: null, event: null, … }`
 *   while `MemoryRunNoticeStore.structuredClone` returns `{ provider }` —
 *   which would break the one property `run-notice.store.contract.ts` exists to
 *   assert, that the two adapters are interchangeable. `Mixed` stores what it
 *   was given and returns it. The safety that moves out of the schema is put
 *   back where it can act: `NoticeSender` parses an activity payload against
 *   the contract's own `liveActivityContentStateSchema` before sending, and a
 *   row it cannot parse is a request that can never be built.
 * - **`{ deadAt: -1 }`,** the one new index, for the operator view's filter and
 *   its sort.
 */
export const runNoticeSchema = new Schema(
  {
    id: { type: String, required: true },
    fleetId: { type: String, required: true, index: true },
    channel: { type: String, required: true, enum: [...NOTICE_CHANNELS], default: 'run' },
    runId: { type: String, default: null },
    kind: { type: String, required: true },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    /** `null` is the whole fleet; `[]` is nobody. Never conflate them. */
    deviceIds: { type: [String], default: null },
    /** Channel-shaped, and unschematised on purpose — see the block above. */
    payload: { type: Schema.Types.Mixed, default: null },
    createdAt: { type: Number, required: true },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    nextAttemptAt: { type: Number, required: true },
    /** Set by the transport once a delivery reached somebody. */
    sentAt: { type: Number, default: null },
    deadAt: { type: Number, default: null },
    deadReason: { type: String, enum: [...NOTICE_DEATH_REASONS, null], default: null },
    lastError: { type: String, default: null },
  },
  { collection: 'run_notices', versionKey: false, id: false, minimize: false },
);

runNoticeSchema.index({ id: 1 }, { unique: true });
runNoticeSchema.index({ sentAt: 1, deadAt: 1, nextAttemptAt: 1 });
runNoticeSchema.index({ fleetId: 1, createdAt: -1 });
/** The operator view: buried inside a window, newest first. */
runNoticeSchema.index({ deadAt: -1 });
/** The supersede: an unsent activity row for one run (`append`, spec §4). */
runNoticeSchema.index({ channel: 1, fleetId: 1, runId: 1, sentAt: 1, deadAt: 1 });
