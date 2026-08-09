import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Redis } from 'ioredis';
import type { EntitlementSource, FleetLinkClaim, FleetReleaseClaim } from '@dossier/contract';
import { REDIS_CLIENT } from './mongo.stores';
import type {
  EntitlementDoc,
  EntitlementStore,
  FleetLinkStore,
  WebhookEventLog,
} from '../billing/ports';
import { ENTITLEMENT_MODEL, FLEET_LINK_MODEL } from './billing.schemas';

export type FleetLinkDoc = { fleetId: string; accountId: string; linkedAt: number };

/**
 * Mongo's duplicate-key code, read off the error rather than off its message.
 *
 * A message match would break the first time the driver rewords it, and the
 * branch it guards is the one that decides who owns a fleet.
 */
function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;
}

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
    const now = Date.now();
    const result = await this.model
      .updateMany({ fleetId, accountId: null }, { $set: { accountId, adoptedAt: now, updatedAt: now } })
      .exec();
    return result.modifiedCount;
  }

  /**
   * The inverse of adoption, and `adoptedAt` is what makes it exact.
   *
   * Filtering on `{fleetId, accountId}` alone would also catch a record that
   * acquired its account from a later Apple notification carrying an
   * `appAccountToken` rather than from any link. Releasing that would hand one
   * person's subscription back to a fleet for the next account to adopt, which
   * is the takeover this feature's parent removed.
   *
   * `$ne: null` does not match a missing field, so records written before this
   * existed stay with their account rather than being un-adopted on a guess.
   */
  async releaseFleetRecords(fleetId: string, accountId: string): Promise<number> {
    const result = await this.model
      .updateMany(
        { fleetId, accountId, adoptedAt: { $ne: null } },
        { $set: { accountId: null, adoptedAt: null, updatedAt: Date.now() } },
      )
      .exec();
    return result.modifiedCount;
  }
}

@Injectable()
export class MongoFleetLinkStore implements FleetLinkStore {
  constructor(@InjectModel(FLEET_LINK_MODEL) private readonly model: Model<FleetLinkDoc>) {}

  /**
   * One atomic round trip, and `$setOnInsert` is what makes it a claim.
   *
   * `$setOnInsert` writes only when the upsert actually inserts, so the document
   * that comes back is always the INCUMBENT — the row that was already there, or
   * the one this call just created. Comparing its `accountId` to the caller's is
   * the whole decision, with no second read to race against.
   *
   * The alternative — read, decide, then write — is the check-then-act CP §6.3
   * names, and the `{fleetId}` unique index means two simultaneous first-links
   * would resolve as one insert and one `E11000` rather than as two rows. That
   * error is caught and re-read below, which is the only path here that costs a
   * second trip and the only one where the answer was genuinely not yet decided.
   */
  async link(fleetId: string, accountId: string): Promise<FleetLinkClaim> {
    try {
      const row = await this.model
        .findOneAndUpdate(
          { fleetId },
          { $setOnInsert: { fleetId, accountId, linkedAt: Date.now() } },
          { upsert: true, returnDocument: 'before' },
        )
        .lean<FleetLinkDoc>()
        .exec();
      // `returnDocument: 'before'` returns the document as it was BEFORE the
      // upsert, so null is exactly "there was nothing here and this call created
      // it". Asking for the document after would make a fresh insert and a
      // repeat press indistinguishable.
      if (row === null) return 'linked';
      return row.accountId === accountId ? 'already-linked' : 'owned-elsewhere';
    } catch (error: unknown) {
      // The genuine tie: another instance inserted between this upsert deciding
      // to insert and the index accepting it. Whoever won is now readable, and
      // re-reading is what turns the race into an answer rather than a 500.
      if (!isDuplicateKey(error)) throw error;
      const held = await this.accountFor(fleetId);
      return held === accountId ? 'already-linked' : 'owned-elsewhere';
    }
  }

  async accountFor(fleetId: string): Promise<string | null> {
    const row = await this.model.findOne({ fleetId }, WITHOUT_ID).lean<FleetLinkDoc>().exec();
    return row?.accountId ?? null;
  }

  /**
   * The caller's account id is in the DELETE FILTER, and that is the whole
   * authorisation.
   *
   * A row comes back only if this account held the fleet, in one atomic round
   * trip, with no branch a later refactor can loosen — the same discipline
   * `adoptFleetRecords` states for its own `accountId: null`. Read-then-delete
   * would be the check-then-act CP §6.3 names, and here the thing it guards is
   * a takeover: release somebody else's fleet, then link it, and
   * `recordsForFleet` reads the new account.
   *
   * When nothing is deleted, one further READ separates "there was no link" from
   * "somebody else holds it". It runs only on the refusal path and writes
   * nothing, so the worst a race can do is report `not-linked` for a row deleted
   * a moment earlier — which is true by the time it is said.
   */
  async release(fleetId: string, accountId: string): Promise<FleetReleaseClaim> {
    const deleted = await this.model
      .findOneAndDelete({ fleetId, accountId })
      .lean<FleetLinkDoc>()
      .exec();
    if (deleted !== null) return 'released';
    const held = await this.model.findOne({ fleetId }, WITHOUT_ID).lean<FleetLinkDoc>().exec();
    return held === null ? 'not-linked' : 'owned-elsewhere';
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
 *
 * `@Inject(REDIS_CLIENT)` is not optional decoration. The client is provided
 * under a symbol, so Nest has no type to resolve this parameter by without it
 * and the container fails to build — which meant the API could not boot at all
 * whenever `REDIS_URL` was set. That is every production deployment, because
 * `PersistenceModule` throws if `REDIS_URL` is unset in production; the gates
 * never saw it because every suite here runs with the in-memory branch.
 * `RedisRedeemAttemptStore`, three files away, had the decorator all along.
 */
@Injectable()
export class RedisWebhookEventLog implements WebhookEventLog {
  private static readonly TTL_SECONDS = 24 * 60 * 60;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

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
