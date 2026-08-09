import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type Redis from 'ioredis';
import { MAX_REDEEM_ATTEMPTS, MAX_TOKENS_PER_DEVICE, REDEEM_LOCKOUT_MS } from '@dossier/contract';
import type { DevicePushToken, PushTokenKind } from '@dossier/contract';
import type {
  AttemptState,
  DeviceDoc,
  DeviceStore,
  HeartbeatPatch,
  PairingCodeDoc,
  PairingCodeStore,
  RedeemAttemptStore,
} from '../pairing/ports';
import { DEVICE_MODEL, PAIRING_CODE_MODEL } from './schemas';

export const REDIS_CLIENT = Symbol('RedisClient');

type PairingCodeRow = Omit<PairingCodeDoc, 'expiresAt'> & { expiresAt: Date };

/**
 * Never return Mongo's own key.
 *
 * The push-token sub-schema already carries `_id: false` (DOS-push-transport);
 * this is the top-level half of the same reasoning, added when these adapters
 * first executed a statement under `DOS-e2e-hardening`.
 */
const WITHOUT_ID = { _id: 0 } as const;

function toCodeDoc(row: PairingCodeRow): PairingCodeDoc {
  return { ...row, expiresAt: row.expiresAt.getTime() };
}

@Injectable()
export class MongoPairingCodeStore implements PairingCodeStore {
  constructor(@InjectModel(PAIRING_CODE_MODEL) private readonly model: Model<PairingCodeRow>) {}

  async insert(doc: PairingCodeDoc): Promise<void> {
    await this.model.create({ ...doc, expiresAt: new Date(doc.expiresAt) });
  }

  async findByCodeId(fleetId: string, codeId: string): Promise<PairingCodeDoc | null> {
    const row = await this.model.findOne({ fleetId, codeId }, WITHOUT_ID).lean<PairingCodeRow>().exec();
    return row === null ? null : toCodeDoc(row);
  }

  async findByHmac(codeHmac: string): Promise<PairingCodeDoc | null> {
    const row = await this.model.findOne({ codeHmac }, WITHOUT_ID).lean<PairingCodeRow>().exec();
    return row === null ? null : toCodeDoc(row);
  }

  /**
   * The atomic single-use claim.
   *
   * `consumedAt: null` is part of the FILTER, not a check performed first: the
   * database decides the winner. A `findOne` then `save` here would let two
   * phones that read the same live code both pair (CP §6.3), and no amount of
   * care in the service can close that window from outside the database.
   */
  async claim(codeHmac: string, consumedAt: number): Promise<PairingCodeDoc | null> {
    const row = await this.model
      .findOneAndUpdate(
        { codeHmac, consumedAt: null },
        { $set: { consumedAt } },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<PairingCodeRow>()
      .exec();
    return row === null ? null : toCodeDoc(row);
  }

  async countLive(fleetId: string, now: number): Promise<number> {
    return this.model
      .countDocuments({ fleetId, consumedAt: null, expiresAt: { $gt: new Date(now) } })
      .exec();
  }
}

@Injectable()
export class MongoDeviceStore implements DeviceStore {
  constructor(@InjectModel(DEVICE_MODEL) private readonly model: Model<DeviceDoc>) {}

  async insert(doc: DeviceDoc): Promise<void> {
    await this.model.create(doc);
  }

  async findById(fleetId: string, id: string): Promise<DeviceDoc | null> {
    return this.model.findOne({ fleetId, id }, WITHOUT_ID).lean<DeviceDoc>().exec();
  }

  async listByFleet(fleetId: string): Promise<DeviceDoc[]> {
    // No reachability filter, and there must never be one: A3 is that an
    // unreachable machine is listed and dimmed rather than dropped.
    return this.model.find({ fleetId }, WITHOUT_ID).sort({ pairedAt: 1 }).lean<DeviceDoc[]>().exec();
  }

  async findByCredentialHmac(credentialHmac: string): Promise<DeviceDoc | null> {
    return this.model.findOne({ credentialHmac }, WITHOUT_ID).lean<DeviceDoc>().exec();
  }

  async rename(fleetId: string, id: string, name: string): Promise<DeviceDoc | null> {
    return this.model
      .findOneAndUpdate(
        { fleetId, id },
        { $set: { name } },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<DeviceDoc>()
      .exec();
  }

  async heartbeat(fleetId: string, id: string, patch: HeartbeatPatch): Promise<DeviceDoc | null> {
    return this.model
      .findOneAndUpdate(
        { fleetId, id },
        { $set: patch },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<DeviceDoc>()
      .exec();
  }

  async remove(fleetId: string, id: string): Promise<boolean> {
    const result = await this.model.deleteOne({ fleetId, id }).exec();
    return result.deletedCount === 1;
  }

  async countByFleet(fleetId: string): Promise<number> {
    return this.model.countDocuments({ fleetId }).exec();
  }

  // ── push registration ──────────────────────────────────────────────────────

  /**
   * Two updates, in this order, and the order is what makes it idempotent.
   *
   * `$pull` then `$push` rather than `$addToSet`: the same token can come back
   * with a different `runId` or a refreshed `registeredAt`, and `$addToSet`
   * compares whole sub-documents, so it would store both. Pulling first means a
   * re-registration replaces rather than accumulates.
   *
   * `$slice: -MAX` on the push caps the array in the same operation that grows
   * it, so there is no window in which it is over the cap — and it evicts from
   * the FRONT, so the newest token (the live run's) is the last to go.
   */
  async registerPushToken(
    fleetId: string,
    id: string,
    token: DevicePushToken,
  ): Promise<number | null> {
    await this.model
      .updateOne({ fleetId, id }, { $pull: { pushTokens: { token: token.token } } })
      .exec();

    const doc = await this.model
      .findOneAndUpdate(
        { fleetId, id },
        { $push: { pushTokens: { $each: [token], $slice: -MAX_TOKENS_PER_DEVICE } } },
        { returnDocument: 'after', projection: WITHOUT_ID },
      )
      .lean<DeviceDoc>()
      .exec();

    return doc === null ? null : (doc.pushTokens?.length ?? 0);
  }

  async revokePushToken(fleetId: string, id: string, token: string): Promise<boolean> {
    const result = await this.model
      .updateOne({ fleetId, id }, { $pull: { pushTokens: { token } } })
      .exec();
    return result.modifiedCount === 1;
  }

  /** Unscoped by fleet, deliberately — see the port's doc comment. */
  async pruneDeadPushToken(token: string): Promise<boolean> {
    const result = await this.model
      .updateMany({ 'pushTokens.token': token }, { $pull: { pushTokens: { token } } })
      .exec();
    return result.modifiedCount > 0;
  }

  async listPushTokens(
    fleetId: string,
    filter: { deviceIds?: string[]; kinds?: PushTokenKind[]; runId?: string },
  ): Promise<{ deviceId: string; token: DevicePushToken }[]> {
    // Fleet in the QUERY, never a filter applied afterwards (CP §4 A01).
    const query: Record<string, unknown> = { fleetId };
    if (filter.deviceIds !== undefined) query.id = { $in: filter.deviceIds };

    const docs = await this.model.find(query).select('id pushTokens').lean<DeviceDoc[]>().exec();

    // The per-token predicate runs here rather than as a projection: Mongo's
    // positional operators return one matching element, and a device can hold
    // several tokens of one kind.
    const kinds = filter.kinds === undefined ? null : new Set(filter.kinds);
    const out: { deviceId: string; token: DevicePushToken }[] = [];
    for (const doc of docs) {
      for (const token of doc.pushTokens ?? []) {
        if (kinds !== null && !kinds.has(token.kind)) continue;
        if (filter.runId !== undefined && token.runId !== filter.runId) continue;
        out.push({ deviceId: doc.id, token });
      }
    }
    return out;
  }
}

@Injectable()
export class RedisRedeemAttemptStore implements RedeemAttemptStore {
  /** The counter's window. Matches the lockout so five attempts cannot be reset by waiting out one code's TTL. */
  private static readonly WINDOW_SECONDS = Math.ceil(REDEEM_LOCKOUT_MS / 1000);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * INCR and EXPIRE in one round trip.
   *
   * An `INCR` followed by a separate `EXPIRE` strands a TTL-less key whenever
   * the process dies between the two, and a TTL-less attempt counter locks that
   * device out for ever (CP §6.11). The MULTI closes the common case; the
   * `ttl < 0` re-assert closes the one where a key survived an older bug.
   */
  async recordAttempt(key: string, now: number): Promise<AttemptState> {
    const counter = countKey(key);
    const results = await this.redis
      .multi()
      .incr(counter)
      .expire(counter, RedisRedeemAttemptStore.WINDOW_SECONDS, 'NX')
      .ttl(counter)
      .exec();

    const used = numberAt(results, 0) ?? MAX_REDEEM_ATTEMPTS + 1;
    const ttl = numberAt(results, 2) ?? -1;
    if (ttl < 0) await this.redis.expire(counter, RedisRedeemAttemptStore.WINDOW_SECONDS);

    return { attemptsUsed: used, lockedUntil: await this.lockOf(key, now) };
  }

  async peek(key: string, now: number): Promise<AttemptState> {
    const raw = await this.redis.get(countKey(key));
    const used = raw === null ? 0 : Number.parseInt(raw, 10);
    return {
      attemptsUsed: Number.isFinite(used) ? used : 0,
      lockedUntil: await this.lockOf(key, now),
    };
  }

  async lock(key: string, until: number): Promise<void> {
    // PX ties the key's life to the lockout it represents, so a lock cannot
    // outlive its own stated end time.
    await this.redis.set(lockKey(key), String(until), 'PX', REDEEM_LOCKOUT_MS);
  }

  async clear(key: string): Promise<void> {
    await this.redis.del(countKey(key), lockKey(key));
  }

  private async lockOf(key: string, now: number): Promise<number | null> {
    const raw = await this.redis.get(lockKey(key));
    if (raw === null) return null;
    const until = Number.parseInt(raw, 10);
    if (!Number.isFinite(until) || until <= now) return null;
    return until;
  }
}

const countKey = (key: string): string => `${key}:n`;
const lockKey = (key: string): string => `${key}:lock`;

/** ioredis returns `[error, value][]`; a failed step must not read as a zero. */
function numberAt(results: [Error | null, unknown][] | null, index: number): number | null {
  const entry = results?.[index];
  if (entry === undefined || entry[0] !== null) return null;
  const value = entry[1];
  return typeof value === 'number' ? value : null;
}
