import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  NOTICE_CLAIM_LEASE_MS,
  NOTICE_DEATH_REASONS,
  capNoticeError,
  noticeDeathSeverity,
  type DeliveryHealth,
  type NoticeChannel,
  type NoticeDeathReason,
} from '@dossier/contract';
import type {
  NewRunNotice,
  QuestionDoc,
  QuestionStore,
  RunDoc,
  RunNotice,
  RunNoticeStore,
  RunStore,
  StoredActivityPayload,
} from '../runs/ports';
import { buildStoredNotice, tallyDeaths } from './run-notice.shape';
import { QUESTION_MODEL, RUN_MODEL, RUN_NOTICE_MODEL } from './run.schemas';

/**
 * The durable run, question and notice stores.
 *
 * Held to exactly the contract `run.memory.stores.ts` already satisfies — same
 * ports, same method shapes, same ordering, same detachment. Where the two
 * could differ the memory store is right and this one conforms, and
 * `run.stores.contract.ts` is one suite run against both so that claim is
 * checked rather than asserted.
 *
 * Three conformance details that a straightforward adapter gets wrong, each of
 * which the shared suite fails on:
 *
 * 1. **`_id`.** `.lean()` returns it. `RunsService` maps through `toRun` /
 *    `toQuestion` so it never reaches a client — but a store returning an extra
 *    field is not the same store, and the next caller may not map. Projected
 *    out of every read.
 * 2. **`open` sorts the other way.** `listByFleet` is newest-first on
 *    `startedAt`; `open` is OLDEST-first on `askedAt`, because an interview is
 *    answered in the order it was asked. Getting it backwards would ask
 *    question four first and no service test would notice.
 * 3. **Detachment, in both directions.** The memory store `structuredClone`s on
 *    the way in and on the way out, so neither the caller nor the store can
 *    reach into the other. `.lean()` covers the way out. The way IN is not
 *    free: mongoose casts an update **in place**, so handing `$set` the
 *    caller's own object replaces its `estimate` with a `SingleNested` and every
 *    member with an `EmbeddedDocument`. Every write below therefore clones
 *    first — see `detach`.
 *
 * Every method filters on `fleetId` rather than trusting the caller to have
 * done it. A store that takes the authorisation scope on faith is a store that
 * leaks the first time someone adds a route (CP §4 A01).
 *
 * One departure from the sibling stores, stated rather than left to look like
 * drift: the upserts pass `returnDocument: 'after'` where they pass
 * `new: true`. Same meaning; `new` is deprecated in mongoose 8 and prints a
 * warning on every call. The siblings do not print it because none of them has
 * ever executed — the gap `DOS-e2e-hardening` is for — and new code takes the
 * current form rather than inheriting a warning into a suite that now runs
 * (CP §5).
 */

/** Never return Mongo's own key; see 1 above. */
const WITHOUT_ID = { _id: 0 } as const;

/**
 * A copy mongoose may cast without touching the caller's object.
 *
 * Not defensive tidiness — measured. `findOneAndUpdate({ $set: doc })` casts
 * the update in place, so after an uncloned write the caller still holding
 * `doc` finds `doc.estimate` is a `SingleNested` and every entry of
 * `doc.members` an `EmbeddedDocument`. `MemoryRunStore` clones its input for
 * the mirror-image reason, and two stores that disagree about whether they own
 * their argument are not interchangeable.
 */
function detach<T>(doc: T): T {
  return structuredClone(doc);
}

@Injectable()
export class MongoRunStore implements RunStore {
  constructor(@InjectModel(RUN_MODEL) private readonly model: Model<RunDoc>) {}

  async listByFleet(fleetId: string, limit: number): Promise<RunDoc[]> {
    return this.model
      .find({ fleetId }, WITHOUT_ID)
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean<RunDoc[]>()
      .exec();
  }

  async find(fleetId: string, runId: string): Promise<RunDoc | null> {
    return this.model.findOne({ fleetId, id: runId }, WITHOUT_ID).lean<RunDoc>().exec();
  }

  /**
   * Upsert on `{ fleetId, id }`, in one operation.
   *
   * A `findOne` followed by a `create` would be the race CP §6.3 names: two
   * concurrent writes for one run surface as an unhandled `E11000` from the
   * unique index. One conditional upsert has no window to race in.
   *
   * The run row landing durably is what the whole feature is for. `start`
   * already awaits this before returning the id, and with Mongo behind it that
   * await is a real durable write — so `POST /v1/budgets/commit` can no longer
   * reserve money against a run that has since vanished.
   */
  async upsert(doc: RunDoc): Promise<RunDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId, id: doc.id },
        { $set: detach(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<RunDoc>()
      .exec();
    return row ?? detach(doc);
  }
}

@Injectable()
export class MongoQuestionStore implements QuestionStore {
  constructor(@InjectModel(QUESTION_MODEL) private readonly model: Model<QuestionDoc>) {}

  /** The oldest UNANSWERED question on this run — see 2 above. */
  async open(fleetId: string, runId: string): Promise<QuestionDoc | null> {
    return this.model
      .findOne({ fleetId, runId, answeredAt: null }, WITHOUT_ID)
      .sort({ askedAt: 1 })
      .lean<QuestionDoc>()
      .exec();
  }

  async find(fleetId: string, questionId: string): Promise<QuestionDoc | null> {
    return this.model.findOne({ fleetId, id: questionId }, WITHOUT_ID).lean<QuestionDoc>().exec();
  }

  async upsert(doc: QuestionDoc): Promise<QuestionDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId, id: doc.id },
        { $set: detach(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<QuestionDoc>()
      .exec();
    return row ?? detach(doc);
  }
}

/**
 * The notice outbox. It stores; it does not decide.
 *
 * `MongoRunNotifier` used to live here — a second `RunNotifier` that recorded
 * and could not send, beside a transport that sent and could not record. It is
 * gone: `DOS-notice-durability` composes the two, and a dormant second
 * implementation of the token this feature exists to give ONE provider is the
 * same defect asleep.
 *
 * What is left is storage. Every decision about what retries and what is dead is
 * `decideNoticeOutcome` in the contract, so this adapter cannot hold a second
 * opinion about it.
 *
 * It cannot fail a run. `RunsService` voids the notify call with a catch that
 * logs, `DurableRunNotifier` swallows a store failure, and this side keeps the
 * promise from its own end: an append is one insert with nothing to conflict
 * with.
 */
@Injectable()
export class MongoRunNoticeStore implements RunNoticeStore {
  constructor(@InjectModel(RUN_NOTICE_MODEL) private readonly model: Model<RunNoticeDoc>) {}

  async append(notice: NewRunNotice): Promise<RunNotice> {
    const row = buildStoredNotice(detach(notice), {
      id: randomUUID(),
      // Born claimed — see `MemoryRunNoticeStore.append`. A drain sweeping
      // between the append and the inline send must not find this row due.
      attempts: 1,
      nextAttemptAt: notice.createdAt + NOTICE_CLAIM_LEASE_MS,
      sentAt: null,
      deadAt: null,
      deadReason: null,
      lastError: null,
    });

    // The supersede, BEFORE the insert. An Activity is a snapshot and the older
    // one is redundant the moment a newer exists — the same judgement
    // `apnsCollapseId(runId)` already makes on the wire (ports.ts `append`).
    //
    // Ordered before rather than after so a reader between the two operations
    // sees the old row or the new one, never neither. The reverse order has a
    // window in which this run has no pending Activity at all, and a drain
    // sweeping in it would find nothing to send.
    if (row.channel === 'activity') {
      await this.model
        .deleteMany({
          channel: 'activity',
          fleetId: row.fleetId,
          runId: row.runId,
          sentAt: null,
          deadAt: null,
        })
        .exec();
    }

    await this.model.create(row);
    return row;
  }

  /**
   * One conditional update per notice, each atomic.
   *
   * A `find` then an `update` would let two sweepers read the same due row and
   * both send it — the race CP §6.3 names, and the one `PairingCodeStore.claim`
   * is shaped this way to avoid. `findOneAndUpdate` sorted by `nextAttemptAt`
   * takes the oldest due row and pushes it out of its own filter in the same
   * operation, so the second caller's identical query cannot see it.
   *
   * The loop stops as soon as one call finds nothing, which is the ordinary
   * case: an empty outbox costs exactly one query per sweep.
   */
  async claimDue(nowMillis: number, limit: number): Promise<RunNotice[]> {
    const claimed: RunNotice[] = [];
    for (let taken = 0; taken < limit; taken += 1) {
      const row = await this.model
        .findOneAndUpdate(
          { sentAt: null, deadAt: null, nextAttemptAt: { $lte: nowMillis } },
          {
            $inc: { attempts: 1 },
            $set: { nextAttemptAt: nowMillis + NOTICE_CLAIM_LEASE_MS },
          },
          { sort: { nextAttemptAt: 1 }, returnDocument: 'after', projection: WITHOUT_ID },
        )
        .lean<LeanNotice>()
        .exec();
      if (row === null) break;
      // Normalised on the way out, like every other read here: a row appended
      // before this feature has no `channel` and `.lean()` applies no default,
      // so the sender's exhaustive switch would meet an undefined one.
      claimed.push(normaliseNotice(row));
    }
    return claimed;
  }

  async markSent(id: string, sentAt: number): Promise<void> {
    await this.model.updateOne({ id }, { $set: { sentAt } }).exec();
  }

  async reschedule(id: string, nextAttemptAt: number, lastError: string | null): Promise<void> {
    await this.model.updateOne({ id }, { $set: { nextAttemptAt, lastError } }).exec();
  }

  async bury(
    id: string,
    deadAt: number,
    reason: NoticeDeathReason,
    lastError: string | null,
  ): Promise<void> {
    await this.model
      .updateOne({ id }, { $set: { deadAt, deadReason: reason, lastError } })
      .exec();
  }

  async listByFleet(fleetId: string, limit: number): Promise<RunNotice[]> {
    const rows = await this.model
      .find({ fleetId }, WITHOUT_ID)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<LeanNotice[]>()
      .exec();
    return rows.map(normaliseNotice);
  }

  /**
   * The operator view's numbers, in four bounded queries.
   *
   * Three counts and one `$group`, rather than reading a day of burials and
   * counting them here: the group's output cannot exceed channels × reasons,
   * which is fifteen rows, and the counts return integers (CP §6.14). Only the
   * actionable sample reads documents, and it is limited.
   *
   * Every filter that mentions `channel` has to survive a row written before
   * this feature existed, and `.lean()` and `.aggregate()` both bypass Mongoose,
   * so the schema default never runs on a read. `$ifNull` supplies it in the
   * aggregate and `normaliseNotice` supplies it everywhere else — a row from the
   * old outbox IS a run notice, because that was the only thing it could hold.
   */
  async health(input: {
    sinceMillis: number;
    nowMillis: number;
    limit: number;
  }): Promise<DeliveryHealth> {
    const pendingFilter = { sentAt: null, deadAt: null } as const;
    const buriedFilter = {
      deadAt: { $gte: input.sinceMillis },
      deadReason: { $ne: null },
    } as const;

    const [pending, overdue, sent, groups, recent] = await Promise.all([
      this.model.countDocuments(pendingFilter).exec(),
      this.model
        .countDocuments({ ...pendingFilter, nextAttemptAt: { $lte: input.nowMillis } })
        .exec(),
      this.model.countDocuments({ sentAt: { $gte: input.sinceMillis } }).exec(),
      this.model
        .aggregate<{ _id: { channel: NoticeChannel; reason: NoticeDeathReason }; count: number }>([
          { $match: buriedFilter },
          {
            $group: {
              _id: {
                channel: { $ifNull: ['$channel', 'run'] },
                reason: '$deadReason',
              },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.model
        .find(
          {
            ...buriedFilter,
            // The sample is the ACTIONABLE tail only, filtered in the query
            // rather than after it, so the limit does not spend itself on the
            // expected burials — which are the most common kind by far and the
            // ones nobody is going to chase (spec §7).
            deadReason: { $nin: EXPECTED_DEATH_REASONS, $ne: null },
          },
          WITHOUT_ID,
        )
        .sort({ deadAt: -1 })
        .limit(input.limit)
        .lean<LeanNotice[]>()
        .exec(),
    ]);

    return {
      readAt: input.nowMillis,
      windowMillis: input.nowMillis - input.sinceMillis,
      pending,
      overdue,
      sent,
      dead: tallyDeaths(
        groups.map((g) => ({ channel: g._id.channel, reason: g._id.reason, count: g.count })),
      ),
      recent: recent.flatMap((row) => {
        const notice = normaliseNotice(row);
        if (notice.deadReason === null || notice.deadAt === null) return [];
        return [
          {
            channel: notice.channel,
            kind: notice.kind,
            reason: notice.deadReason,
            attempts: notice.attempts,
            deadAt: notice.deadAt,
            lastError: capNoticeError(notice.lastError),
          },
        ];
      }),
    };
  }
}

/** The reasons the sample deliberately leaves out. Derived, never retyped. */
const EXPECTED_DEATH_REASONS = NOTICE_DEATH_REASONS.filter(
  (reason) => noticeDeathSeverity(reason) === 'expected',
);

/**
 * A notice as `.lean()` actually returns it.
 *
 * Wider than `RunNotice` in exactly the places a pre-`DOS-delivery-observability`
 * document is narrower, because `.lean()` returns the raw BSON and Mongoose
 * applies no schema default to it. Typing the read as `RunNotice` would be a
 * claim the database has not made.
 */
type LeanNotice = {
  id: string;
  fleetId: string;
  kind: string;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  sentAt: number | null;
  deadAt: number | null;
  deadReason: NoticeDeathReason | null;
  lastError: string | null;
  channel?: NoticeChannel;
  runId?: string | null;
  title?: string;
  body?: string;
  deviceIds?: string[] | null;
  payload?: unknown;
};

/**
 * One raw row, narrowed to the union the rest of the app reads.
 *
 * The payload is cast rather than parsed here, and that is deliberate: this
 * store's job is to return the row, and the one payload whose shape can actually
 * break a send — an Activity's content state — is validated by `NoticeSender`
 * against the contract's own schema immediately before it is used, where a
 * failure has somewhere to go (a request that can never be built is a permanent
 * rejection, not a retry).
 */
function normaliseNotice(row: LeanNotice): RunNotice {
  const base = {
    id: row.id,
    fleetId: row.fleetId,
    kind: row.kind,
    createdAt: row.createdAt,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    sentAt: row.sentAt,
    deadAt: row.deadAt,
    deadReason: row.deadReason,
    lastError: row.lastError,
  };
  const title = row.title ?? '';
  const body = row.body ?? '';

  switch (row.channel) {
    case 'budget':
      return {
        ...base,
        channel: 'budget',
        runId: null,
        title,
        body,
        deviceIds: null,
        payload: (row.payload ?? { provider: '' }) as { provider: string },
      };
    case 'activity':
      return {
        ...base,
        channel: 'activity',
        runId: row.runId ?? '',
        title,
        body,
        deviceIds: null,
        payload: (row.payload ?? null) as StoredActivityPayload,
      };
    default:
      // `undefined` lands here with `'run'`, which is what a row from the old
      // outbox is. `deviceIds` defaults to the empty list rather than to null,
      // because a run notice has always carried its real list and `null` on this
      // channel would mean the whole fleet.
      return {
        ...base,
        channel: 'run',
        runId: row.runId ?? '',
        title,
        body,
        deviceIds: row.deviceIds ?? [],
        payload: null,
      };
  }
}

/**
 * The stored shape of a notice.
 *
 * Structurally `RunNotice` — aliased rather than restated, because two
 * declarations of one row is the drift CP §6.10 is about, and this one used to
 * be the second copy.
 */
export type RunNoticeDoc = RunNotice;
