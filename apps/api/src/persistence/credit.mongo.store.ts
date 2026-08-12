import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Cents } from '@dossier/contract';
import type {
  CreditCommitOutcome,
  CreditDoc,
  CreditStore,
  GrantOutcome,
} from '../credits/ports';
import { CREDIT_MODEL } from './credit.schemas';

/** Never return Mongo's own key; the balance is Zod-parsed at the boundary. */
const WITHOUT_ID = { _id: 0 } as const;

/**
 * The credit balance in Mongo.
 *
 * Both writes that matter are conditional updates rather than read-then-write,
 * for the reason `MongoUsageStore` gives at length: a read followed by a write
 * cannot hold under concurrency however carefully it is written. Here the two
 * conditions are "this payment has not been applied" and "this reservation
 * still fits", and both live inside the filter of the update that acts on them.
 */
@Injectable()
export class MongoCreditStore implements CreditStore {
  constructor(@InjectModel(CREDIT_MODEL) private readonly model: Model<CreditDoc>) {}

  async find(fleetId: string): Promise<CreditDoc | null> {
    return this.model.findOne({ fleetId }, WITHOUT_ID).lean<CreditDoc>().exec();
  }

  /**
   * Apply a payment iff its id is new. **This is the idempotency guarantee.**
   *
   * A payment provider retries on any non-2xx and on a timeout, so the same
   * event arriving twice within milliseconds is the common case rather than an
   * exotic one — and both reads of a read-then-write would see it unapplied.
   * `$ne` on the applied array inside the filter is what makes four deliveries
   * grant once.
   */
  async grant(input: { fleetId: string; purchaseId: string; cents: Cents }): Promise<GrantOutcome> {
    await this.materialise(input.fleetId);

    const updated = await this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, appliedPayments: { $ne: input.purchaseId } },
        {
          $inc: { grantedCents: input.cents },
          $push: { appliedPayments: input.purchaseId },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<CreditDoc>()
      .exec();

    if (updated !== null) return { outcome: 'granted', doc: updated };
    return { outcome: 'already-applied', doc: await this.readOrEmpty(input.fleetId) };
  }

  /**
   * Reserve `cents` iff it still fits, atomically.
   *
   * `$expr` compares the reservation against what is actually left rather than
   * against a figure the caller computed a moment ago: two runs started forty
   * seconds apart must not both fit in the same last five dollars.
   */
  async commit(input: {
    fleetId: string;
    runId: string;
    cents: Cents;
  }): Promise<CreditCommitOutcome> {
    await this.materialise(input.fleetId);

    const updated = await this.model
      .findOneAndUpdate(
        {
          fleetId: input.fleetId,
          // Idempotency and the fits-check share one filter so a retry cannot
          // slip between them.
          openRuns: { $not: { $elemMatch: { runId: input.runId } } },
          $expr: {
            $lte: [
              { $add: ['$settledCents', '$committedCents', input.cents] },
              '$grantedCents',
            ],
          },
        },
        {
          $inc: { committedCents: input.cents },
          $push: { openRuns: { runId: input.runId, cents: input.cents } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<CreditDoc>()
      .exec();

    if (updated !== null) return { outcome: 'committed', doc: updated };

    // The update matched nothing: either this run already holds a commitment or
    // the reservation no longer fits. Re-read to say which — the two need
    // different answers and a caller cannot act on "matched nothing".
    const doc = await this.readOrEmpty(input.fleetId);
    if (doc.openRuns.some((run) => run.runId === input.runId)) {
      return { outcome: 'already-committed', doc };
    }
    return { outcome: 'no-longer-fits', doc };
  }

  /**
   * Replace this run's reservation with its actual spend.
   *
   * The amount released is the one stored on the row and matched with
   * `$elemMatch` in the same operation that removes it. Releasing a
   * caller-supplied figure would let a wrong number free credits that were
   * never reserved.
   */
  async settle(input: {
    fleetId: string;
    runId: string;
    actualCents: Cents;
  }): Promise<CreditDoc | null> {
    const current = await this.model.findOne({ fleetId: input.fleetId }, WITHOUT_ID).lean<CreditDoc>().exec();
    const open = current?.openRuns.find((run) => run.runId === input.runId);
    if (current === null || open === undefined) return null;

    return this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, openRuns: { $elemMatch: { runId: input.runId } } },
        {
          $inc: { settledCents: input.actualCents, committedCents: -open.cents },
          $pull: { openRuns: { runId: input.runId } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<CreditDoc>()
      .exec();
  }

  /**
   * Every balance holding at least one open reservation, bounded.
   *
   * `creditSchema` carries a partial index on the same `openRuns.0` predicate,
   * so this reads the holding rows rather than the collection.
   */
  async listWithOpenRuns(limit: number): Promise<CreditDoc[]> {
    return this.model
      .find({ 'openRuns.0': { $exists: true } }, WITHOUT_ID)
      .limit(limit)
      .lean<CreditDoc[]>()
      .exec();
  }

  /**
   * Take the reservation off the balance without recording a spend.
   *
   * `settledCents` is deliberately absent from the `$inc` — that absence is the
   * difference between this and `settle`, and the reason the two are separate
   * methods rather than one called with a zero.
   */
  async release(input: { fleetId: string; runId: string }): Promise<CreditDoc | null> {
    const current = await this.model
      .findOne({ fleetId: input.fleetId }, WITHOUT_ID)
      .lean<CreditDoc>()
      .exec();
    const open = current?.openRuns.find((run) => run.runId === input.runId);
    if (current === null || open === undefined) return null;

    return this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, openRuns: { $elemMatch: { runId: input.runId } } },
        {
          $inc: { committedCents: -open.cents },
          $pull: { openRuns: { runId: input.runId } },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<CreditDoc>()
      .exec();
  }

  /**
   * Materialise the row with a pure `$setOnInsert` before any conditional
   * update runs against it.
   *
   * Same reason `MongoUsageStore.commit` splits its write in two: Mongo builds
   * an upsert's new document from the filter's equality terms, and a filter
   * carrying `$expr` or `$not` has none it can use for the fields that matter.
   */
  private async materialise(fleetId: string): Promise<void> {
    await this.model
      .updateOne(
        { fleetId },
        {
          $setOnInsert: {
            fleetId,
            grantedCents: 0,
            settledCents: 0,
            committedCents: 0,
            openRuns: [],
            appliedPayments: [],
          },
        },
        { upsert: true },
      )
      .exec();
  }

  private async readOrEmpty(fleetId: string): Promise<CreditDoc> {
    const current = await this.model.findOne({ fleetId }, WITHOUT_ID).lean<CreditDoc>().exec();
    return (
      current ?? {
        fleetId,
        grantedCents: 0,
        settledCents: 0,
        committedCents: 0,
        openRuns: [],
        appliedPayments: [],
      }
    );
  }
}
