import type { EntitlementSource, FleetLinkClaim, FleetReleaseClaim } from '@dossier/contract';
import type {
  EntitlementDoc,
  EntitlementStore,
  FleetLinkStore,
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
      if (row.fleetId !== fleetId || row.accountId !== accountId || row.adoptedAt === null) continue;
      this.rows.set(rowKey, { ...row, accountId: null, adoptedAt: null, updatedAt: now });
      restored += 1;
    }
    return Promise.resolve(restored);
  }
}

export class MemoryFleetLinkStore implements FleetLinkStore {
  // `linkedAt` is held even though nothing reads it through the port, so the
  // shared store-contract suite can assert that a relink after a release is a
  // NEW attachment against BOTH stores rather than only against a real mongod.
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
   * Only the holder may release, and the row is deleted rather than emptied —
   * the same two properties the Mongo store gets from a filtered
   * `findOneAndDelete`. A surviving row could never be re-claimed, because
   * `link` writes with `$setOnInsert`.
   */
  release(fleetId: string, accountId: string): Promise<FleetReleaseClaim> {
    const held = this.links.get(fleetId);
    if (held === undefined) return Promise.resolve('not-linked');
    if (held.accountId !== accountId) return Promise.resolve('owned-elsewhere');
    this.links.delete(fleetId);
    return Promise.resolve('released');
  }

  accountFor(fleetId: string): Promise<string | null> {
    return Promise.resolve(this.links.get(fleetId)?.accountId ?? null);
  }

  fleetsForAccount(accountId: string): Promise<string[]> {
    return Promise.resolve(
      [...this.links.entries()]
        .filter(([, held]) => held.accountId === accountId)
        .map(([fleetId]) => fleetId),
    );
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
