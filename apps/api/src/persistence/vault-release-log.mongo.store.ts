import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { ProviderId } from '@dossier/contract';
import type { VaultReleaseLogStore, VaultReleaseRecord } from '../vault/vault-release-log.ports';
import { VAULT_RELEASE_LOG_MODEL } from './vault-release-log.schemas';

/**
 * Held to exactly the contract `vault-release-log.memory.store.ts` satisfies,
 * checked by `vault-release-log.store.contract.ts` run against both.
 *
 * `_id` is projected out of every read, as in `MongoVaultStore` — the log has
 * its own `id` and Mongo's key is not it.
 *
 * `create` rather than an upsert, deliberately: an upsert is a write that can
 * overwrite, and there is no filter under which this store should ever find an
 * existing row to replace. Two identical releases a millisecond apart are two
 * real events.
 */

/** Never return Mongo's own key. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoVaultReleaseLogStore implements VaultReleaseLogStore {
  constructor(
    @InjectModel(VAULT_RELEASE_LOG_MODEL) private readonly model: Model<VaultReleaseRecord>,
  ) {}

  async append(record: VaultReleaseRecord): Promise<void> {
    await this.model.create(structuredClone(record));
  }

  async forKey(input: {
    fleetId: string;
    provider: ProviderId;
    limit: number;
  }): Promise<VaultReleaseRecord[]> {
    return this.model
      .find({ fleetId: input.fleetId, provider: input.provider }, WITHOUT_ID)
      // Matches the index `{ fleetId: 1, provider: 1, at: -1 }`, with `id` as
      // the tie-break so the order is total rather than merely mostly-sorted.
      .sort({ at: -1, id: -1 })
      .limit(Math.max(0, input.limit))
      .lean<VaultReleaseRecord[]>()
      .exec();
  }
}
