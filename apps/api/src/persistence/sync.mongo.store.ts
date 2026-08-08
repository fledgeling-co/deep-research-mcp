import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { SyncDoc, SyncStore } from '../sync/ports';
import { SYNC_MODEL } from './sync.schemas';

@Injectable()
export class MongoSyncStore implements SyncStore {
  constructor(@InjectModel(SYNC_MODEL) private readonly model: Model<SyncDoc>) {}

  async findByFleet(fleetId: string): Promise<SyncDoc | null> {
    return this.model.findOne({ fleetId }).lean<SyncDoc>().exec();
  }

  async upsert(doc: SyncDoc): Promise<SyncDoc> {
    const row = await this.model
      .findOneAndUpdate({ fleetId: doc.fleetId }, { $set: doc }, { new: true, upsert: true })
      .lean<SyncDoc>()
      .exec();
    return row ?? doc;
  }

  async remove(fleetId: string): Promise<boolean> {
    const result = await this.model.deleteOne({ fleetId }).exec();
    return result.deletedCount > 0;
  }
}
