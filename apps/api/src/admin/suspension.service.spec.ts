import { CLOUD_UNAVAILABLE_NOTE, SUSPENSION_NOTE } from '@dossier/contract';
import { SuspensionService } from './suspension.service';
import { MemorySuspensionStore } from '../persistence/admin.memory.stores';
import { MemoryFleetLinkStore } from '../persistence/billing.memory.stores';
import type { SuspensionStore } from './ports';

const NOW = 1_786_233_600_000;

function hold(kind: 'account' | 'fleet', id: string) {
  return { subjectKind: kind, subjectId: id, suspendedAt: NOW, reason: 'runaway sandbox', actor: 'ops@example.com' } as const;
}

describe('SuspensionService', () => {
  let store: MemorySuspensionStore;
  let links: MemoryFleetLinkStore;
  let service: SuspensionService;

  beforeEach(() => {
    store = new MemorySuspensionStore();
    links = new MemoryFleetLinkStore();
    service = new SuspensionService(store, links);
  });

  describe('which subjects reach a fleet', () => {
    it('is the fleet alone when it belongs to no account', async () => {
      // The free anonymous case, and the whole reason a fleet is a subject: an
      // abuser who never made an account is still an abuser.
      expect(await service.subjectsForFleet('flt_1')).toEqual([{ kind: 'fleet', id: 'flt_1' }]);
    });

    it('is the fleet and its account once linked', async () => {
      await links.link('flt_1', 'acct_1');
      expect(await service.subjectsForFleet('flt_1')).toEqual([
        { kind: 'fleet', id: 'flt_1' },
        { kind: 'account', id: 'acct_1' },
      ]);
    });
  });

  describe('isFleetSuspended', () => {
    it('is false with no hold anywhere', async () => {
      await links.link('flt_1', 'acct_1');
      expect(await service.isFleetSuspended('flt_1')).toBe(false);
    });

    it('is true on the fleet’s own hold', async () => {
      await store.suspend(hold('fleet', 'flt_1'));
      expect(await service.isFleetSuspended('flt_1')).toBe(true);
    });

    it('is true on the account’s hold', async () => {
      // Suspending the buyer must reach the Macs the buyer paid for, or the
      // machines keep running on a suspended account.
      await links.link('flt_1', 'acct_1');
      await store.suspend(hold('account', 'acct_1'));
      expect(await service.isFleetSuspended('flt_1')).toBe(true);
    });

    it('does not leak another account’s hold to an unlinked fleet', async () => {
      await store.suspend(hold('account', 'acct_other'));
      expect(await service.isFleetSuspended('flt_1')).toBe(false);
    });

    it('does not confuse an account id with an identical fleet id', async () => {
      // Both are opaque strings from different issuers, so a collision is
      // possible and must not resolve to the same subject.
      await store.suspend(hold('account', 'x'));
      expect(await service.isFleetSuspended('x')).toBe(false);
    });
  });

  describe('foldFleet', () => {
    const available = { available: true, unavailableReason: null };

    it('withholds cloud with the reason stated', async () => {
      await store.suspend(hold('fleet', 'flt_1'));
      const result = await service.foldFleet('flt_1', available);
      expect(result).toEqual({ available: false, unavailableReason: SUSPENSION_NOTE });
    });

    it('leaves an unheld fleet alone', async () => {
      expect(await service.foldFleet('flt_1', available)).toEqual(available);
    });

    it('does not tell an unsubscribed user they were suspended', async () => {
      await store.suspend(hold('fleet', 'flt_1'));
      const unsubscribed = { available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE };
      const result = await service.foldFleet('flt_1', unsubscribed);
      expect(result.unavailableReason).toBe(CLOUD_UNAVAILABLE_NOTE);
    });

    it('fails OPEN when the store is down, and says so in the log', async () => {
      // The trade is stated in the service: a suspension store that is down
      // would otherwise refuse cloud runs to every paying customer at once. A
      // hold not applied for the minutes an outage lasts is the smaller harm.
      const broken: SuspensionStore = {
        find: () => Promise.reject(new Error('down')),
        findMany: () => Promise.reject(new Error('down')),
        suspend: () => Promise.reject(new Error('down')),
        reinstate: () => Promise.reject(new Error('down')),
        list: () => Promise.reject(new Error('down')),
      };
      const failing = new SuspensionService(broken, links);
      expect(await failing.foldFleet('flt_1', available)).toEqual(available);
    });
  });

  describe('reinstate', () => {
    it('deletes rather than flags, so no stale row can refuse a paying customer', async () => {
      await store.suspend(hold('fleet', 'flt_1'));
      expect(await service.reinstate({ kind: 'fleet', id: 'flt_1' })).toBe(true);
      expect(await service.find({ kind: 'fleet', id: 'flt_1' })).toBeNull();
      expect(await service.list(10)).toEqual([]);
    });

    it('reports that nothing was held, so the audit before-snapshot is accurate', async () => {
      expect(await service.reinstate({ kind: 'fleet', id: 'flt_1' })).toBe(false);
    });
  });

  describe('suspend', () => {
    it('is idempotent on the subject — two admins, one hold', async () => {
      await service.suspend(hold('fleet', 'flt_1'));
      await service.suspend({ ...hold('fleet', 'flt_1'), actor: 'other@example.com', reason: 'second' });
      const live = await service.list(10);
      expect(live).toHaveLength(1);
      // The second admin's reason is the current one; the first is not lost,
      // it is in the audit log.
      expect(live[0]?.reason).toBe('second');
    });
  });
});
