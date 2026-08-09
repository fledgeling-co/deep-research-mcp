import { Schema } from 'mongoose';
import { FAILURE_CLASSES, MEMBER_STATES, RUN_STATES, RUN_TIERS } from '@dossier/contract';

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
 * - `{ fleetId, sentAt, createdAt }` on notices — the drain query the transport
 *   will run, which is the only reason a notice is written down.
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
  },
  { collection: 'run_questions', versionKey: false, id: false },
);

questionSchema.index({ fleetId: 1, id: 1 }, { unique: true });
questionSchema.index({ fleetId: 1, runId: 1, answeredAt: 1, askedAt: 1 });

/**
 * The notice outbox.
 *
 * There is no transport yet — `DOS-push-transport` builds it — so what this
 * collection holds is the INTENT to notify, appended before anything could
 * send it. A notice is an event rather than a projection: "a question was asked
 * at 14:02" is not recoverable from a run whose question has since been
 * answered, so it cannot be rebuilt from run state and has to be written down.
 *
 * `deviceIds` mirrors the port's own array verbatim rather than being expanded
 * into a row per device. Per-device delivery state, retry and backoff are the
 * transport's decisions, and inventing them here would hand it a contract it
 * then has to break.
 */
export const runNoticeSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    runId: { type: String, required: true },
    kind: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    deviceIds: { type: [String], default: [] },
    createdAt: { type: Number, required: true },
    /** Null until a transport sends it. Nothing sets this yet. */
    sentAt: { type: Number, default: null },
  },
  { collection: 'run_notices', versionKey: false, id: false },
);

runNoticeSchema.index({ fleetId: 1, sentAt: 1, createdAt: 1 });
