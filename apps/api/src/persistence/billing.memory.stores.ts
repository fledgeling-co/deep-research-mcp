import type { EntitlementSource, FleetLinkClaim } from '@dossier/contract';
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
    let adopted = 0;
    for (const [rowKey, row] of this.rows) {
      // `accountId === null` is the whole guard: a record already bound to
      // another account is another account's subscription, and re-binding it
      // would be exactly the IDOR this flow is shaped to avoid.
      if (row.fleetId !== fleetId || row.accountId !== null) continue;
      this.rows.set(rowKey, { ...row, accountId, updatedAt: Date.now() });
      adopted += 1;
    }
    return Promise.resolve(adopted);
  }
}

export class MemoryFleetLinkStore implements FleetLinkStore {
  private readonly links = new Map<string, string>();

  link(fleetId: string, accountId: string): Promise<FleetLinkClaim> {
    // First writer wins, and the incumbent is never overwritten — the same
    // property `$setOnInsert` gives the Mongo store, so a test driving this one
    // exercises the rule rather than a friendlier stand-in for it.
    const held = this.links.get(fleetId);
    if (held === undefined) {
      this.links.set(fleetId, accountId);
      return Promise.resolve('linked');
    }
    return Promise.resolve(held === accountId ? 'already-linked' : 'owned-elsewhere');
  }

  accountFor(fleetId: string): Promise<string | null> {
    return Promise.resolve(this.links.get(fleetId) ?? null);
  }

  fleetsForAccount(accountId: string): Promise<string[]> {
    return Promise.resolve(
      [...this.links.entries()].filter(([, id]) => id === accountId).map(([fleetId]) => fleetId),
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
