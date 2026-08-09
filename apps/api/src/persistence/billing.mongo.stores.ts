import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Redis } from 'ioredis';
import type { EntitlementSource } from '@dossier/contract';
import type {
  EntitlementDoc,
  EntitlementStore,
  FleetLinkStore,
  WebhookEventLog,
} from '../billing/ports';
import { ENTITLEMENT_MODEL, FLEET_LINK_MODEL } from './billing.schemas';

type FleetLinkDoc = { fleetId: string; accountId: string; linkedAt: number };

/** Never return Mongo's own key; every read here is Zod-parsed at a boundary. */
const WITHOUT_ID = { _id: 0 } as const;

@Injectable()
export class MongoEntitlementStore implements EntitlementStore {
  constructor(@InjectModel(ENTITLEMENT_MODEL) private readonly model: Model<EntitlementDoc>) {}

  /**
   * One atomic round trip against the unique index.
   *
   * `findOne` then `create` is the race that surfaces as an unhandled `E11000`
   * under concurrent retries (CP §6.3) — and here the retry is not an edge case,
   * it is what both providers do on every non-2xx and every timeout.
   */
  async upsert(doc: EntitlementDoc): Promise<EntitlementDoc> {
    const row = await this.model
      .findOneAndUpdate(
        { source: doc.source, sourceKey: doc.sourceKey },
        { $set: structuredClone(doc) },
        { returnDocument: 'after', upsert: true, projection: WITHOUT_ID },
      )
      .lean<EntitlementDoc>()
      .exec();
    return row ?? doc;
  }

  async find(source: EntitlementSource, sourceKey: string): Promise<EntitlementDoc | null> {
    return this.model.findOne({ source, sourceKey }, WITHOUT_ID).lean<EntitlementDoc>().exec();
  }

  async listForAccount(accountId: string): Promise<EntitlementDoc[]> {
    return this.model.find({ accountId }, WITHOUT_ID).lean<EntitlementDoc[]>().exec();
  }

  async listForFleet(fleetId: string): Promise<EntitlementDoc[]> {
    return this.model.find({ fleetId, accountId: null }, WITHOUT_ID).lean<EntitlementDoc[]>().exec();
  }

  /**
   * `accountId: null` is in the FILTER, not checked afterwards.
   *
   * A post-fetch check would be one refactor away from letting an account adopt
   * a subscription already bound to someone else — the broken-access-control
   * shape CP §4 A01 names, with a payment attached to it.
   */
  async adoptFleetRecords(fleetId: string, accountId: string): Promise<number> {
    const result = await this.model
      .updateMany({ fleetId, accountId: null }, { $set: { accountId, updatedAt: Date.now() } })
      .exec();
    return result.modifiedCount;
  }
}

@Injectable()
export class MongoFleetLinkStore implements FleetLinkStore {
  constructor(@InjectModel(FLEET_LINK_MODEL) private readonly model: Model<FleetLinkDoc>) {}

  async link(fleetId: string, accountId: string): Promise<void> {
    await this.model
      .findOneAndUpdate(
        { fleetId },
        { $set: { accountId, linkedAt: Date.now() } },
        { upsert: true },
      )
      .exec();
  }

  async accountFor(fleetId: string): Promise<string | null> {
    const row = await this.model.findOne({ fleetId }, WITHOUT_ID).lean<FleetLinkDoc>().exec();
    return row?.accountId ?? null;
  }

  async fleetsForAccount(accountId: string): Promise<string[]> {
    const rows = await this.model.find({ accountId }, WITHOUT_ID).lean<FleetLinkDoc[]>().exec();
    return rows.map((row) => row.fleetId);
  }
}

/**
 * Idempotency in Redis, with the TTL set in the SAME operation as the write.
 *
 * `SET NX EX` rather than `EXISTS` then `SET`: two deliveries of one event
 * landing on two instances at once would both read "not seen" and both apply it.
 * The 24-hour window matches how long both providers keep retrying.
 *
 * The event id is hashed rather than used raw, per CP §6.11 — it is a
 * provider-issued identifier and does not belong in a key namespace verbatim.
 */
@Injectable()
export class RedisWebhookEventLog implements WebhookEventLog {
  private static readonly TTL_SECONDS = 24 * 60 * 60;

  constructor(private readonly redis: Redis) {}

  async claim(source: EntitlementSource, eventId: string): Promise<boolean> {
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(`${source}:${eventId}`).digest('hex');
    const result = await this.redis.set(
      `billing:event:${digest}`,
      '1',
      'EX',
      RedisWebhookEventLog.TTL_SECONDS,
      'NX',
    );
    return result === 'OK';
  }
}
