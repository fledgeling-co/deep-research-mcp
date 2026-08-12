import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Cents, LedgerCharge, RunLabel } from '@dossier/contract';
import type { LedgerDoc, LedgerPageQuery, LedgerStore } from '../ledger/ports';
import { LEDGER_MODEL } from './ledger.schemas';

/**
 * The durable ledger.
 *
 * Held to the contract `ledger.store.contract.ts` runs against this and
 * `MemoryLedgerStore`. It failed that contract in four ways the first time it
 * executed a statement, on the `DOS-e2e-hardening` branch — one of them fatal:
 *
 * **`setLabel` threw on every call.** Mongoose 9 refuses an aggregation-pipeline
 * update unless `updatePipeline: true` is set, so every label upgrade in
 * production would have raised `MongooseError: Cannot pass an array to query
 * updates`. The code typechecks, reads correctly, and had never run.
 *
 * The other three are the ones every adapter in this repo had: `_id` returned to
 * the caller, the caller's own object handed to an update mongoose casts in
 * place, and the deprecated `new: true`.
 */

/** Never return Mongo's own key. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoLedgerStore implements LedgerStore {
  constructor(@InjectModel(LEDGER_MODEL) private readonly model: Model<LedgerDoc>) {}

  /**
   * `$setOnInsert` over the whole document, so a retry is a read.
   *
   * `findOne` then `create` is the race that surfaces as an unhandled `E11000`
   * under concurrent retries (CP §6.3). This is one atomic round trip, and
   * critically it does NOT `$set`: a retry arriving after the run has settled
   * must not put the original estimate back on a reconciled row.
   */
  async record(doc: LedgerDoc): Promise<LedgerDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId, entryId: doc.entryId },
        { $setOnInsert: structuredClone(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<LedgerDoc>()
      .exec();
    return row ?? doc;
  }

  async find(fleetId: string, entryId: string): Promise<LedgerDoc | null> {
    return this.model.findOne({ fleetId, entryId }, WITHOUT_ID).lean<LedgerDoc>().exec();
  }

  async settle(input: {
    fleetId: string;
    runId: string;
    amountCents: Cents;
    charges: LedgerCharge[];
  }): Promise<LedgerDoc | null> {
    return this.model
      .findOneAndUpdate(
        // `kind` is in the filter, not checked after the fetch: a settle that
        // could reach a purchase would rewrite money that arrived as though it
        // were money that was spent.
        { fleetId: input.fleetId, entryId: input.runId, kind: 'run' },
        {
          $set: {
            state: 'settled',
            amountCents: input.amountCents,
            charges: structuredClone(input.charges),
          },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<LedgerDoc>()
      .exec();
  }

  async cancel(input: {
    fleetId: string;
    runId: string;
    summary: string;
  }): Promise<LedgerDoc | null> {
    // `amountCents` is deliberately absent from this update. The committed
    // estimate stands, and a ledger that zeroed the row would disagree with the
    // budget position it is rendered beside.
    return this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, entryId: input.runId, kind: 'run' },
        { $set: { state: 'cancelled', summary: input.summary } },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<LedgerDoc>()
      .exec();
  }

  /**
   * Record that a reservation was released because its run never ran.
   *
   * `state: 'committed'` is IN THE FILTER, not checked before it. That is what
   * makes a sweep safe to run twice and safe to run alongside a real settle: a
   * row that has since settled or been cancelled does not match, so the
   * reconciliation cannot rewrite money that moved for a real reason, and a
   * second sweep amends nothing.
   *
   * `title` and `provenance` are absent from the `$set` and therefore survive —
   * the reversal keeps the words that said what the run was for.
   */
  async release(input: {
    fleetId: string;
    runId: string;
    summary: string;
  }): Promise<LedgerDoc | null> {
    return this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, entryId: input.runId, kind: 'run', state: 'committed' },
        { $set: { state: 'settled', amountCents: 0, charges: [], summary: input.summary } },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<LedgerDoc>()
      .exec();
  }

  /**
   * The label upgrade: ONE atomic update carrying both rules.
   *
   * Rule one — a generated label is never replaced by a provisional one — is in
   * the filter. Reading the row, deciding in Node, then writing would lose it
   * exactly when it matters: generation completing while a retry is in flight
   * is precisely when both arrive.
   *
   * Rule two — a cancelled row keeps the summary that explains the cancellation
   * — is an aggregation-pipeline `$cond`, because a late generated summary
   * overwriting "Cancelled after 4 minutes…" leaves the amount reading as a
   * billing error. A pipeline update is what lets one field be conditional
   * without a second round trip that could interleave.
   *
   * `updatePipeline: true` is required by mongoose 9 for a pipeline update and
   * is not optional decoration: without it this method throws on every call,
   * which is what it did until a suite first executed it.
   */
  async setLabel(input: {
    fleetId: string;
    runId: string;
    label: RunLabel;
  }): Promise<LedgerDoc | null> {
    const base = { fleetId: input.fleetId, entryId: input.runId, kind: 'run' as const };
    const filter =
      input.label.provenance === 'generated'
        ? base
        : { ...base, provenance: { $ne: 'generated' as const } };

    const updated = await this.model
      .findOneAndUpdate(
        filter,
        [
          {
            $set: {
              title: input.label.title,
              provenance: input.label.provenance,
              summary: {
                $cond: [{ $eq: ['$state', 'cancelled'] }, '$summary', input.label.summary],
              },
            },
          },
        ],
        {
          returnDocument: 'after',
          projection: WITHOUT_ID,
          updatePipeline: true,
        },
      )
      .lean<LedgerDoc>()
      .exec();

    // No match means the row is already `generated` and this was a downgrade —
    // a no-op rather than an error, so the row is returned as it stands.
    return updated ?? this.find(input.fleetId, input.runId);
  }

  /**
   * The keyset page. `$or` rather than a compound comparison because Mongo has
   * no tuple comparison: `(at, runId) < (a, r)` is expressed as "an older
   * instant, OR the same instant and a lower run id".
   */
  async page(query: LedgerPageQuery): Promise<LedgerDoc[]> {
    const window = {
      fleetId: query.fleetId,
      at: { $gte: query.periodStart, $lt: query.periodEnd },
    };
    const after = query.after;
    const filter =
      after === null
        ? window
        : {
            ...window,
            $or: [
              { at: { $gte: query.periodStart, $lt: after.at } },
              { at: after.at, entryId: { $lt: after.entryId } },
            ],
          };

    return this.model
      .find(filter, WITHOUT_ID)
      .sort({ at: -1, entryId: -1 })
      .limit(query.limit)
      .lean<LedgerDoc[]>()
      .exec();
  }

  /**
   * One aggregation rather than fetching the period and summing in Node: a
   * heavy month is thousands of rows, and this runs on a screen the clients
   * poll.
   */
  async summarise(input: {
    fleetId: string;
    periodStart: number;
    periodEnd: number;
  }): Promise<{ totalCents: Cents; runCount: number }> {
    const rows = await this.model
      .aggregate<{ totalCents: number; runCount: number }>([
        {
          $match: {
            fleetId: input.fleetId,
            at: { $gte: input.periodStart, $lt: input.periodEnd },
            // Spend only. A credit purchase belongs in the list below the bar,
            // never in the bar.
            kind: 'run',
          },
        },
        { $group: { _id: null, totalCents: { $sum: '$amountCents' }, runCount: { $sum: 1 } } },
      ])
      .exec();

    const first = rows[0];
    return first === undefined
      ? { totalCents: 0, runCount: 0 }
      : { totalCents: first.totalCents, runCount: first.runCount };
  }
}
