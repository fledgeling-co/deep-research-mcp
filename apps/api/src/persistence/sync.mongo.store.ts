import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { SyncDoc, SyncStore } from '../sync/ports';
import { SYNC_MODEL } from './sync.schemas';

/**
 * The durable settings envelope.
 *
 * Held to exactly the contract `sync.memory.store.ts` satisfies, and
 * `sync.store.contract.ts` is one suite run against both so that is a checked
 * claim rather than an intention. It did not start out true: the first time this
 * adapter executed a statement — on the `DOS-e2e-hardening` branch, having been
 * typechecked and shipped and never run — it returned Mongo's own `_id` to its
 * caller where the memory store returned three fields.
 *
 * Three corrections, each the same one `run.mongo.stores.ts` records and none of
 * which survived being copied by eye:
 *
 * 1. **`_id` is projected out of every read.** `.lean()` returns it. The
 *    envelope goes to the merge in `@dossier/contract`, which was written
 *    against the memory store's shape.
 * 2. **The update is cloned before `$set`.** Mongoose casts an update **in
 *    place**, so passing the caller's own object leaves them holding a document
 *    whose `envelope` is a Mongoose subdocument.
 * 3. **`returnDocument: 'after'`, not `new: true`.** Same meaning; `new` is
 *    deprecated in mongoose 8 and printed a warning on every call. Nobody had
 *    seen that warning, because nothing had ever called this.
 */

/** Never return Mongo's own key; see 1 above. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoSyncStore implements SyncStore {
  constructor(@InjectModel(SYNC_MODEL) private readonly model: Model<SyncDoc>) {}

  async findByFleet(fleetId: string): Promise<SyncDoc | null> {
    return this.model.findOne({ fleetId }, WITHOUT_ID).lean<SyncDoc>().exec();
  }

  async upsert(doc: SyncDoc): Promise<SyncDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId },
        { $set: structuredClone(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<SyncDoc>()
      .exec();
    return row ?? doc;
  }

  async remove(fleetId: string): Promise<boolean> {
    const result = await this.model.deleteOne({ fleetId }).exec();
    return result.deletedCount > 0;
  }
}
