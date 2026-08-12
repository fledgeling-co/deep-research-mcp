import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { ProviderId } from '@dossier/contract';
import type {
  BudgetDoc,
  BudgetStore,
  CommitOutcome,
  UsageDoc,
  UsageStore,
} from '../budgets/ports';
import { BUDGET_MODEL, USAGE_MODEL } from './budget.schemas';

/**
 * The durable budget and usage stores.
 *
 * Held to the contract `budget.stores.contract.ts` runs against these and their
 * memory twins. The contract's two load-bearing cases are concurrency ones —
 * ten runs racing a limit that fits four, and six workers racing one notice
 * latch — and both passed here on the first execution, which is the part of
 * this adapter that was right and could not previously be shown to be.
 *
 * What was wrong is what was wrong everywhere: `_id` returned to the caller.
 */

/** Never return Mongo's own key. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoBudgetStore implements BudgetStore {
  constructor(@InjectModel(BUDGET_MODEL) private readonly model: Model<BudgetDoc>) {}

  async listByFleet(fleetId: string): Promise<BudgetDoc[]> {
    return this.model.find({ fleetId }, WITHOUT_ID).lean<BudgetDoc[]>().exec();
  }

  async find(fleetId: string, provider: ProviderId): Promise<BudgetDoc | null> {
    return this.model.findOne({ fleetId, provider }, WITHOUT_ID).lean<BudgetDoc>().exec();
  }

  async upsert(doc: BudgetDoc): Promise<BudgetDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId, provider: doc.provider },
        { $set: structuredClone(doc) },
        {
          returnDocument: 'after',
          upsert: true,
          projection: WITHOUT_ID,
          /**
           * Without this the schema's `period` enum is decoration.
           *
           * Mongoose runs update validators only when asked, so an upsert
           * silently accepts any string — which is exactly the hole the enum
           * exists to close: every read path calls `periodWindow(doc.period, …)`
           * on stored data, and a period it cannot label throws and 500s the
           * whole budgets board for every provider at once.
           * `spec-DOS-budget-period-picker` §5.
           */
          runValidators: true,
        },
      )
      .lean<BudgetDoc>()
      .exec();
    return row ?? doc;
  }

  async remove(fleetId: string, provider: ProviderId): Promise<boolean> {
    const result = await this.model.deleteOne({ fleetId, provider }).exec();
    return result.deletedCount > 0;
  }
}

@Injectable()
export class MongoUsageStore implements UsageStore {
  constructor(@InjectModel(USAGE_MODEL) private readonly model: Model<UsageDoc>) {}

  async listByFleetForPeriod(
    fleetId: string,
    periodStarts: Map<ProviderId, number>,
  ): Promise<UsageDoc[]> {
    if (periodStarts.size === 0) return [];
    // One query with an $or rather than one per provider: five round trips on
    // every budgets read, on a route the clients poll, is five times the
    // latency for no benefit.
    const clauses = [...periodStarts].map(([provider, periodStart]) => ({ provider, periodStart }));
    return this.model.find({ fleetId, $or: clauses }, WITHOUT_ID).lean<UsageDoc[]>().exec();
  }

  async find(fleetId: string, provider: ProviderId, periodStart: number): Promise<UsageDoc | null> {
    return this.model
      .findOne({ fleetId, provider, periodStart }, WITHOUT_ID)
      .lean<UsageDoc>()
      .exec();
  }

  /**
   * Reserve `cents` iff it still fits, atomically.
   *
   * Two steps, and the split is deliberate. An upsert whose filter carries
   * `$expr` and `$not` cannot be relied on to insert correctly — Mongo builds
   * the new document from the filter's equality terms, and a filter containing
   * an aggregation expression has none it can use for the fields that matter.
   * So the row is materialised first with a pure `$setOnInsert` (idempotent,
   * and a duplicate-key race resolves to the same row), and the conditional
   * increment then runs against a document that certainly exists.
   *
   * The second step is the guarantee: the fits-check lives INSIDE the update's
   * filter, so two requests that both read "$5 remaining" cannot both write.
   * A read followed by a write cannot provide this however carefully it is
   * written (CP §6.3, §6.14).
   */
  async commit(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    cents: number;
    limitCents: number | null;
  }): Promise<CommitOutcome> {
    const key = { fleetId: input.fleetId, provider: input.provider, periodStart: input.periodStart };

    await this.model
      .updateOne(
        key,
        {
          $setOnInsert: {
            ...key,
            settledCents: 0,
            committedCents: 0,
            openRuns: [],
            warnedAt: null,
            breachedAt: null,
          },
        },
        { upsert: true },
      )
      .exec();

    const fits =
      input.limitCents === null
        ? {}
        : {
            $expr: {
              $lte: [{ $add: ['$settledCents', '$committedCents', input.cents] }, input.limitCents],
            },
          };

    const updated = await this.model
      .findOneAndUpdate(
        {
          ...key,
          // Idempotency: a retried commit for the same run must not reserve
          // twice, and the check belongs in the same filter as the fits-check
          // so a retry cannot slip between them.
          openRuns: { $not: { $elemMatch: { runId: input.runId } } },
          ...fits,
        },
        {
          $inc: { committedCents: input.cents },
          $push: { openRuns: { runId: input.runId, cents: input.cents } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<UsageDoc>()
      .exec();

    if (updated !== null) return { outcome: 'committed', doc: updated };

    // The update matched nothing: either this run already holds a commitment,
    // or the reservation no longer fits. Re-read to say which — the two need
    // different answers and a caller cannot act on "the update matched nothing".
    const current = await this.model.findOne(key, WITHOUT_ID).lean<UsageDoc>().exec();
    const doc: UsageDoc = current ?? {
      ...key,
      settledCents: 0,
      committedCents: 0,
      openRuns: [],
      warnedAt: null,
      breachedAt: null,
    };
    if (doc.openRuns.some((r) => r.runId === input.runId)) {
      return { outcome: 'already-committed', doc };
    }
    return { outcome: 'no-longer-fits', doc };
  }

  /**
   * Replace this run's reservation with its actual spend.
   *
   * The amount released is the one stored on the row, matched with `$elemMatch`
   * in the same operation that removes it — releasing a caller-supplied figure
   * would let a wrong number free budget that was never reserved.
   */
  async settle(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    actualCents: number;
  }): Promise<UsageDoc | null> {
    const key = { fleetId: input.fleetId, provider: input.provider, periodStart: input.periodStart };
    const current = await this.model.findOne(key, WITHOUT_ID).lean<UsageDoc>().exec();
    const open = current?.openRuns.find((r) => r.runId === input.runId);
    if (current === null || open === undefined) return null;

    return this.model
      .findOneAndUpdate(
        { ...key, openRuns: { $elemMatch: { runId: input.runId } } },
        {
          $inc: { committedCents: -open.cents, settledCents: input.actualCents },
          $pull: { openRuns: { runId: input.runId } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<UsageDoc>()
      .exec();
  }

  /**
   * Every row holding at least one open reservation, bounded.
   *
   * `openRuns.0` existing is the cheapest possible "this array is non-empty"
   * predicate, and `usageSchema` carries a partial index on exactly that
   * expression — so this reads the holding rows rather than the collection.
   */
  async listWithOpenRuns(limit: number): Promise<UsageDoc[]> {
    return this.model
      .find({ 'openRuns.0': { $exists: true } }, WITHOUT_ID)
      .limit(limit)
      .lean<UsageDoc[]>()
      .exec();
  }

  /**
   * Take the reservation off without recording a spend.
   *
   * Note what is NOT in the `$inc`: `settledCents`. That absence is the whole
   * difference between this and `settle`, and it is the reason this is a
   * separate method rather than `settle(actualCents: 0)` — the port says a
   * settle of zero is a settle of zero, and a run that never ran has no actual
   * to record at all.
   *
   * The released amount is read from the row and the removal is conditional on
   * the entry still being there, so releasing twice decrements once.
   */
  async release(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
  }): Promise<UsageDoc | null> {
    const key = { fleetId: input.fleetId, provider: input.provider, periodStart: input.periodStart };
    const current = await this.model.findOne(key, WITHOUT_ID).lean<UsageDoc>().exec();
    const open = current?.openRuns.find((r) => r.runId === input.runId);
    if (current === null || open === undefined) return null;

    return this.model
      .findOneAndUpdate(
        { ...key, openRuns: { $elemMatch: { runId: input.runId } } },
        {
          $inc: { committedCents: -open.cents },
          $pull: { openRuns: { runId: input.runId } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<UsageDoc>()
      .exec();
  }

  /**
   * Set the latches and return the row as it was BEFORE the write.
   *
   * `returnDocument: 'before'` is the whole mechanism. Two workers crossing the
   * same
   * threshold both decide a notice is owed; the one whose update actually
   * changed a null latch is the one that sees a null in the before-image, and
   * only that one sends. This is what makes "exactly one email" a property of
   * the database rather than of the process (A2).
   *
   * The filter only matches an UNSET latch, so a concurrent second call cannot
   * re-stamp a time that was already recorded.
   */
  async latchNotices(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    warnedAt: number | null;
    breachedAt: number | null;
  }): Promise<{ warnedAtBefore: number | null; breachedAtBefore: number | null }> {
    const key = { fleetId: input.fleetId, provider: input.provider, periodStart: input.periodStart };
    const set: Record<string, number> = {};
    if (input.warnedAt !== null) set.warnedAt = input.warnedAt;
    if (input.breachedAt !== null) set.breachedAt = input.breachedAt;

    let warnedAtBefore: number | null = null;
    let breachedAtBefore: number | null = null;

    // One field at a time: a single `$set` of both would make the before-image
    // ambiguous when only one of the two was actually unset.
    if (set.warnedAt !== undefined) {
      const before = await this.model
        .findOneAndUpdate(
          { ...key, warnedAt: null },
          { $set: { warnedAt: set.warnedAt } },
          { returnDocument: 'before', projection: WITHOUT_ID },
        )
        .lean<UsageDoc>()
        .exec();
      // A null document means the filter did not match: the latch was already set.
      warnedAtBefore = before === null ? await this.readLatch(key, 'warnedAt') : null;
    }
    if (set.breachedAt !== undefined) {
      const before = await this.model
        .findOneAndUpdate(
          { ...key, breachedAt: null },
          { $set: { breachedAt: set.breachedAt } },
          { returnDocument: 'before', projection: WITHOUT_ID },
        )
        .lean<UsageDoc>()
        .exec();
      breachedAtBefore = before === null ? await this.readLatch(key, 'breachedAt') : null;
    }

    return { warnedAtBefore, breachedAtBefore };
  }

  private async readLatch(
    key: { fleetId: string; provider: ProviderId; periodStart: number },
    field: 'warnedAt' | 'breachedAt',
  ): Promise<number | null> {
    const row = await this.model.findOne(key).lean<UsageDoc>().exec();
    // A row that vanished between the update and this read is treated as
    // already-latched, which suppresses a send rather than duplicating one.
    if (row === null) return 0;
    return row[field] ?? 0;
  }
}
