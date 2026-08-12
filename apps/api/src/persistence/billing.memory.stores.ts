import type {
  EntitlementSource,
  FleetLinkClaim,
  FleetLinkHolder,
  FleetTenancy,
} from '@dossier/contract';
import type {
  EntitlementDoc,
  EntitlementStore,
  FleetLinkStore,
  FleetReleaseAuthorisation,
  FleetReleaseResult,
  FleetTenancyStore,
  WebhookEventLog,
} from '../billing/ports';

/**
 * The in-memory billing stores.
 *
 * Held to the same contract as the Mongo ones, and in particular `claim` is
 * genuinely atomic here and `adoptFleetRecords` genuinely refuses to move a
 * record already bound to another account. A test that replays a webhook or that
 * tries to steal another account's subscription therefore exercises the
 * guarantee production relies on rather than a weaker stand-in that always
 * passes.
 *
 * Not a production path (BP §15: hermetic unit tests, no Docker).
 */

function key(source: EntitlementSource, sourceKey: string): string {
  return `${source}::${sourceKey}`;
}

export class MemoryEntitlementStore implements EntitlementStore {
  private readonly rows = new Map<string, EntitlementDoc>();

  upsert(doc: EntitlementDoc): Promise<EntitlementDoc> {
    const stored = { ...doc };
    this.rows.set(key(doc.source, doc.sourceKey), stored);
    return Promise.resolve({ ...stored });
  }

  find(source: EntitlementSource, sourceKey: string): Promise<EntitlementDoc | null> {
    const found = this.rows.get(key(source, sourceKey));
    return Promise.resolve(found === undefined ? null : { ...found });
  }

  listForAccount(accountId: string): Promise<EntitlementDoc[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((row) => row.accountId === accountId).map((row) => ({ ...row })),
    );
  }

  /** Fleet-bound and NOT yet adopted — an adopted record is the account's. */
  listForFleet(fleetId: string): Promise<EntitlementDoc[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.fleetId === fleetId && row.accountId === null)
        .map((row) => ({ ...row })),
    );
  }

  adoptFleetRecords(fleetId: string, accountId: string): Promise<number> {
    const now = Date.now();
    let adopted = 0;
    for (const [rowKey, row] of this.rows) {
      // `accountId === null` is the whole guard: a record already bound to
      // another account is another account's subscription, and re-binding it
      // would be exactly the IDOR this flow is shaped to avoid.
      if (row.fleetId !== fleetId || row.accountId !== null) continue;
      this.rows.set(rowKey, { ...row, accountId, adoptedAt: now, updatedAt: now });
      adopted += 1;
    }
    return Promise.resolve(adopted);
  }

  /**
   * The inverse, and `adoptedAt !== null` is what keeps it exact.
   *
   * A record can carry both a fleet and this account without adoption having
   * touched it — `apply` takes an account from a later notification's
   * `appAccountToken` — and releasing that one would hand a subscription back to
   * a fleet for the next account to adopt.
   */
  releaseFleetRecords(fleetId: string, accountId: string): Promise<number> {
    const now = Date.now();
    let restored = 0;
    for (const [rowKey, row] of this.rows) {
      if (row.fleetId !== fleetId || row.accountId !== accountId) continue;
      // Absent and null are treated ALIKE, which is what `$ne: null` does in
      // Mongo — it does not match a missing field either. Written as `?? null`
      // rather than `=== null` because a row planted as a pre-`adoptedAt` one
      // has no such key at all, and `undefined === null` is false: this store
      // used to un-adopt exactly the legacy rows the Mongo one leaves behind,
      // and the store contract found it.
      if ((row.adoptedAt ?? null) === null) continue;
      this.rows.set(rowKey, { ...row, accountId: null, adoptedAt: null, updatedAt: now });
      restored += 1;
    }
    return Promise.resolve(restored);
  }

  /**
   * Absent, not null — the same discriminator the Mongo store gets from
   * `$exists: false`, expressed as the key not being on the object.
   *
   * A record whose `adoptedAt` is explicitly null was DECIDED: it acquired its
   * account from a later Apple notification rather than from a link, and leaving
   * it is correct. One with no such key at all was written before the field
   * existed and cannot be decided either way, which is what this counts.
   */
  countUnstampedRecords(fleetId: string, accountId: string): Promise<number> {
    let undecided = 0;
    for (const row of this.rows.values()) {
      if (row.fleetId !== fleetId || row.accountId !== accountId) continue;
      if (!('adoptedAt' in row)) undecided += 1;
    }
    return Promise.resolve(undecided);
  }
}

export class MemoryFleetLinkStore implements FleetLinkStore {
  // Read through the port by `holderOf` and returned by `release`, and asserted
  // against BOTH stores by the shared contract suite rather than only against a
  // real mongod — including that a relink after a release is a NEW attachment.
  private readonly links = new Map<string, { accountId: string; linkedAt: number }>();

  link(fleetId: string, accountId: string): Promise<FleetLinkClaim> {
    // First writer wins, and the incumbent is never overwritten — the same
    // property `$setOnInsert` gives the Mongo store, so a test driving this one
    // exercises the rule rather than a friendlier stand-in for it.
    const held = this.links.get(fleetId);
    if (held === undefined) {
      this.links.set(fleetId, { accountId, linkedAt: Date.now() });
      return Promise.resolve('linked');
    }
    return Promise.resolve(held.accountId === accountId ? 'already-linked' : 'owned-elsewhere');
  }

  /**
   * The authorisation decides, and the row is deleted rather than emptied — the
   * same two properties the Mongo store gets from a filtered
   * `findOneAndDelete`. A surviving row could never be re-claimed, because
   * `link` writes with `$setOnInsert`.
   *
   * `admin` skips the holder comparison rather than passing it, which is the
   * point: a staff detach overrides the holder, so there is no `owned-elsewhere`
   * it can receive. The deleted row is returned so the caller learns the former
   * holder and the tenancy's start without a second read.
   */
  release(fleetId: string, by: FleetReleaseAuthorisation): Promise<FleetReleaseResult> {
    const held = this.links.get(fleetId);
    if (held === undefined) return Promise.resolve({ claim: 'not-linked' });
    if (by.kind === 'holder' && held.accountId !== by.accountId) {
      return Promise.resolve({ claim: 'owned-elsewhere' });
    }
    this.links.delete(fleetId);
    return Promise.resolve({
      claim: 'released',
      accountId: held.accountId,
      linkedAt: held.linkedAt,
    });
  }

  accountFor(fleetId: string): Promise<string | null> {
    return this.holderOf(fleetId).then((holder) => holder?.accountId ?? null);
  }

  /**
   * The live row, copied out rather than handed over.
   *
   * A caller mutating the returned object would otherwise be editing the store's
   * own map entry — the memory adapter's standing hazard, and here it would move
   * a `linkedAt` the port documents as never moving.
   */
  holderOf(fleetId: string): Promise<FleetLinkHolder | null> {
    const held = this.links.get(fleetId);
    if (held === undefined) return Promise.resolve(null);
    return Promise.resolve({ accountId: held.accountId, linkedAt: held.linkedAt });
  }

  fleetsForAccount(accountId: string): Promise<string[]> {
    return Promise.resolve(
      [...this.links.entries()]
        .filter(([, held]) => held.accountId === accountId)
        .map(([fleetId]) => fleetId),
    );
  }
}

/**
 * Tenancies that have ended, in memory.
 *
 * An array rather than a Map keyed by anything: a fleet held and released twice
 * by one account is two tenancies, and a key that collapsed them would erase the
 * history — the same reason the Mongo store inserts rather than upserts.
 *
 * There is deliberately no method here that answers who holds a fleet now.
 */
export class MemoryFleetTenancyStore implements FleetTenancyStore {
  private readonly rows: FleetTenancy[] = [];

  record(tenancy: FleetTenancy): Promise<void> {
    this.rows.push({ ...tenancy });
    return Promise.resolve();
  }

  forFleet(fleetId: string, limit: number): Promise<FleetTenancy[]> {
    return Promise.resolve(this.newestFirst((row) => row.fleetId === fleetId, limit));
  }

  forAccount(accountId: string, limit: number): Promise<FleetTenancy[]> {
    return Promise.resolve(this.newestFirst((row) => row.accountId === accountId, limit));
  }

  private newestFirst(match: (row: FleetTenancy) => boolean, limit: number): FleetTenancy[] {
    return this.rows
      .filter(match)
      .sort((left, right) => right.releasedAt - left.releasedAt)
      .slice(0, limit)
      .map((row) => ({ ...row }));
  }
}

export class MemoryWebhookEventLog implements WebhookEventLog {
  private readonly seen = new Set<string>();

  claim(source: EntitlementSource, eventId: string): Promise<boolean> {
    const composite = key(source, eventId);
    if (this.seen.has(composite)) return Promise.resolve(false);
    this.seen.add(composite);
    return Promise.resolve(true);
  }
}
