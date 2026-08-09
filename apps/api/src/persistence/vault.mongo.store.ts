import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { ProviderId } from '@dossier/contract';
import type { VaultDoc, VaultStore } from '../vault/ports';
import { VAULT_MODEL } from './vault.schemas';

/**
 * Held to exactly the contract `vault.memory.store.ts` satisfies, checked by
 * `vault.store.contract.ts` run against both.
 *
 * `_id` is projected out of every read and every upsert, and the update is
 * cloned before `$set`. Both are corrections this adapter needed the first time
 * it executed a statement — the `DOS-e2e-hardening` branch — because it was
 * written from the shape of `run.mongo.stores.ts` rather than from its
 * reasoning, and the projection and the clone are the two parts of that file
 * that look like noise until a suite runs.
 */

/** Never return Mongo's own key. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoVaultStore implements VaultStore {
  constructor(@InjectModel(VAULT_MODEL) private readonly model: Model<VaultDoc>) {}

  async listByFleet(fleetId: string): Promise<VaultDoc[]> {
    return this.model.find({ fleetId }, WITHOUT_ID).lean<VaultDoc[]>().exec();
  }

  async find(fleetId: string, provider: ProviderId): Promise<VaultDoc | null> {
    return this.model.findOne({ fleetId, provider }, WITHOUT_ID).lean<VaultDoc>().exec();
  }

  async upsert(doc: VaultDoc): Promise<VaultDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { fleetId: doc.fleetId, provider: doc.provider },
        { $set: structuredClone(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<VaultDoc>()
      .exec();
    return row ?? doc;
  }

  async remove(fleetId: string, provider: ProviderId): Promise<boolean> {
    const result = await this.model.deleteOne({ fleetId, provider }).exec();
    return result.deletedCount > 0;
  }

  /**
   * One conditional update, not a read followed by a write.
   *
   * Two cloud runs releasing the same key at the same moment would otherwise
   * both read `releaseCount: 4` and both write `5`, losing a release from the
   * record the disclosure rests on. `$inc` is atomic in the database, which is
   * where the guarantee has to live — the same reasoning `UsageStore.commit`
   * applies to money, at much lower stakes and for the same structural reason.
   */
  async recordRelease(input: {
    fleetId: string;
    provider: ProviderId;
    runId: string;
    at: number;
  }): Promise<VaultDoc | null> {
    return this.model
      .findOneAndUpdate(
        { fleetId: input.fleetId, provider: input.provider },
        {
          $set: { lastReleasedAt: input.at, lastReleasedRunId: input.runId },
          $inc: { releaseCount: 1 },
        },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<VaultDoc>()
      .exec();
  }
}
