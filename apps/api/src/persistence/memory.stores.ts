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

/**
 * In-memory implementations of the storage ports.
 *
 * These are the stores the service tests drive, and they are held to the same
 * contract as the Mongo/Redis ones — in particular `claim` really is atomic
 * here (single-threaded check-and-set inside one synchronous block), so a test
 * that races two redemptions is testing the same guarantee production relies on
 * rather than a weaker stand-in that always passes.
 *
 * They are not a production path. `apps/api` boots the Mongo and Redis adapters;
 * these exist so a test needs no Docker (BP §15: hermetic unit tests).
 */

export class MemoryPairingCodeStore implements PairingCodeStore {
  private readonly byId = new Map<string, PairingCodeDoc>();

  insert(doc: PairingCodeDoc): Promise<void> {
    this.byId.set(doc.codeId, { ...doc });
    return Promise.resolve();
  }

  findByCodeId(fleetId: string, codeId: string): Promise<PairingCodeDoc | null> {
    const doc = this.byId.get(codeId);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(null);
    return Promise.resolve({ ...doc });
  }

  findByHmac(codeHmac: string): Promise<PairingCodeDoc | null> {
    for (const doc of this.byId.values()) {
      if (doc.codeHmac === codeHmac) return Promise.resolve({ ...doc });
    }
    return Promise.resolve(null);
  }

  claim(codeHmac: string, consumedAt: number): Promise<PairingCodeDoc | null> {
    for (const doc of this.byId.values()) {
      // The condition and the write are in one synchronous block, which is what
      // findOneAndUpdate({ consumedAt: null }) buys in Mongo. Splitting them
      // would make this store pass a race the real one would too — and would
      // therefore prove nothing.
      if (doc.codeHmac === codeHmac && doc.consumedAt === null) {
        doc.consumedAt = consumedAt;
        return Promise.resolve({ ...doc });
      }
    }
    return Promise.resolve(null);
  }

  countLive(fleetId: string, now: number): Promise<number> {
    let n = 0;
    for (const doc of this.byId.values()) {
      if (doc.fleetId === fleetId && doc.consumedAt === null && doc.expiresAt > now) n += 1;
    }
    return Promise.resolve(n);
  }
}

export class MemoryRedeemAttemptStore implements RedeemAttemptStore {
  private readonly counters = new Map<string, { used: number; windowEndsAt: number }>();
  private readonly locks = new Map<string, number>();

  /** The counter's own window. Longer than the code TTL so the five attempts cannot be reset by waiting out one code. */
  private static readonly WINDOW_MS = REDEEM_LOCKOUT_MS;

  recordAttempt(key: string, now: number): Promise<AttemptState> {
    const current = this.counters.get(key);
    const live = current !== undefined && current.windowEndsAt > now;
    const used = (live ? current.used : 0) + 1;
    this.counters.set(key, {
      used,
      // The expiry is written on every increment, never as a second operation:
      // an INCR that leaves a TTL-less key locks a device out for ever.
      windowEndsAt: live ? current.windowEndsAt : now + MemoryRedeemAttemptStore.WINDOW_MS,
    });
    return Promise.resolve({ attemptsUsed: used, lockedUntil: this.lockOf(key, now) });
  }

  peek(key: string, now: number): Promise<AttemptState> {
    const current = this.counters.get(key);
    const live = current !== undefined && current.windowEndsAt > now;
    return Promise.resolve({
      attemptsUsed: live ? current.used : 0,
      lockedUntil: this.lockOf(key, now),
    });
  }

  lock(key: string, until: number): Promise<void> {
    this.locks.set(key, until);
    return Promise.resolve();
  }

  clear(key: string): Promise<void> {
    this.counters.delete(key);
    this.locks.delete(key);
    return Promise.resolve();
  }

  private lockOf(key: string, now: number): number | null {
    const until = this.locks.get(key);
    if (until === undefined) return null;
    if (until <= now) {
      this.locks.delete(key);
      return null;
    }
    return until;
  }

  /** Exposed for tests that need to assert the cap rather than reach it five times. */
  static readonly maxAttempts = MAX_REDEEM_ATTEMPTS;
}

export class MemoryDeviceStore implements DeviceStore {
  private readonly byId = new Map<string, DeviceDoc>();

  insert(doc: DeviceDoc): Promise<void> {
    this.byId.set(doc.id, { ...doc });
    return Promise.resolve();
  }

  findById(fleetId: string, id: string): Promise<DeviceDoc | null> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(null);
    return Promise.resolve({ ...doc });
  }

  listByFleet(fleetId: string): Promise<DeviceDoc[]> {
    const out: DeviceDoc[] = [];
    for (const doc of this.byId.values()) {
      if (doc.fleetId === fleetId) out.push({ ...doc });
    }
    out.sort((a, b) => a.pairedAt - b.pairedAt);
    return Promise.resolve(out);
  }

  findByCredentialHmac(credentialHmac: string): Promise<DeviceDoc | null> {
    for (const doc of this.byId.values()) {
      if (doc.credentialHmac === credentialHmac) return Promise.resolve({ ...doc });
    }
    return Promise.resolve(null);
  }

  rename(fleetId: string, id: string, name: string): Promise<DeviceDoc | null> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(null);
    doc.name = name;
    return Promise.resolve({ ...doc });
  }

  heartbeat(fleetId: string, id: string, patch: HeartbeatPatch): Promise<DeviceDoc | null> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(null);
    Object.assign(doc, patch);
    return Promise.resolve({ ...doc });
  }

  remove(fleetId: string, id: string): Promise<boolean> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(false);
    this.byId.delete(id);
    return Promise.resolve(true);
  }

  countByFleet(fleetId: string): Promise<number> {
    let n = 0;
    for (const doc of this.byId.values()) if (doc.fleetId === fleetId) n += 1;
    return Promise.resolve(n);
  }

  // ── push registration ──────────────────────────────────────────────────────

  registerPushToken(
    fleetId: string,
    id: string,
    token: DevicePushToken,
  ): Promise<number | null> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(null);

    // Replace by token, so a phone re-registering on launch does not grow a row
    // per launch, and a token that moved to a new run updates in place.
    const kept = (doc.pushTokens ?? []).filter((t) => t.token !== token.token);
    kept.push(token);
    // Oldest evicted, so the live run's token is the last thing to go.
    doc.pushTokens = kept.slice(-MAX_TOKENS_PER_DEVICE);
    return Promise.resolve(doc.pushTokens.length);
  }

  revokePushToken(fleetId: string, id: string, token: string): Promise<boolean> {
    const doc = this.byId.get(id);
    if (doc === undefined || doc.fleetId !== fleetId) return Promise.resolve(false);
    const before = doc.pushTokens?.length ?? 0;
    doc.pushTokens = (doc.pushTokens ?? []).filter((t) => t.token !== token);
    return Promise.resolve(doc.pushTokens.length !== before);
  }

  pruneDeadPushToken(token: string): Promise<boolean> {
    let removed = false;
    for (const doc of this.byId.values()) {
      const before = doc.pushTokens?.length ?? 0;
      if (before === 0) continue;
      doc.pushTokens = (doc.pushTokens ?? []).filter((t) => t.token !== token);
      if (doc.pushTokens.length !== before) removed = true;
    }
    return Promise.resolve(removed);
  }

  listPushTokens(
    fleetId: string,
    filter: { deviceIds?: string[]; kinds?: PushTokenKind[]; runId?: string },
  ): Promise<{ deviceId: string; token: DevicePushToken }[]> {
    const wanted = filter.deviceIds === undefined ? null : new Set(filter.deviceIds);
    const kinds = filter.kinds === undefined ? null : new Set(filter.kinds);
    const out: { deviceId: string; token: DevicePushToken }[] = [];

    for (const doc of this.byId.values()) {
      if (doc.fleetId !== fleetId) continue;
      if (wanted !== null && !wanted.has(doc.id)) continue;
      for (const token of doc.pushTokens ?? []) {
        if (kinds !== null && !kinds.has(token.kind)) continue;
        if (filter.runId !== undefined && token.runId !== filter.runId) continue;
        out.push({ deviceId: doc.id, token: { ...token } });
      }
    }
    return Promise.resolve(out);
  }
}
