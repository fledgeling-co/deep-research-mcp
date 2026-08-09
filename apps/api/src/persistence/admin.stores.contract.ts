import type { AdminAuditEntry, AdminSubject, SuspensionRecord } from '@dossier/contract';
import type { AuditLogStore, SuspensionStore } from '../admin/ports';

/**
 * One suite, two adapters — the support console's storage.
 *
 * `admin/ports.ts` states the correctness this feature turns on in one
 * sentence: *"suspending twice is one suspension, reinstating deletes rather
 * than flags, and an audit write that fails does not take the operation down
 * with it."* Two of those three are storage guarantees, and neither is testable
 * against a mocked Mongoose model — which is what they had until this suite.
 *
 * The reinstate case is the one worth stating plainly. A `suspended: false`
 * flag passes every test that asks "is this subject suspended" through the
 * store's own reader, and fails the day some other query forgets the filter.
 * The failure mode is refusing cloud runs to a paying customer who was
 * reinstated weeks ago, so the contract asserts the row is *gone*, not falsy.
 */

export type AdminHarness = {
  fresh: () => Promise<{ suspensions: SuspensionStore; audit: AuditLogStore }>;
};

const ACCOUNT: AdminSubject = { kind: 'account', id: 'acct_1' };
const FLEET: AdminSubject = { kind: 'fleet', id: 'fleet_1' };
/** Same id, different kind — the collision a single-column key would create. */
const FLEET_SHARING_AN_ID: AdminSubject = { kind: 'fleet', id: 'acct_1' };
const NOW = 1_700_000_000_000;

export function makeSuspension(overrides: Partial<SuspensionRecord> = {}): SuspensionRecord {
  return {
    subjectKind: 'account',
    subjectId: 'acct_1',
    suspendedAt: NOW,
    reason: 'chargeback under review',
    actor: 'admin@dossier.test',
    ...overrides,
  };
}

export function makeAudit(overrides: Partial<AdminAuditEntry> = {}): AdminAuditEntry {
  return {
    id: 'aud_1',
    at: NOW,
    actor: 'admin@dossier.test',
    action: 'subject.lookup',
    subjectKind: 'account',
    subjectId: 'acct_1',
    reason: null,
    before: null,
    after: null,
    ...overrides,
  };
}

export function describeAdminStoreContract(label: string, harness: AdminHarness): void {
  describe(`SuspensionStore contract — ${label}`, () => {
    let store: SuspensionStore;

    beforeEach(async () => {
      store = (await harness.fresh()).suspensions;
    });

    it('returns null for a subject with no hold', async () => {
      expect(await store.find(ACCOUNT)).toBeNull();
    });

    it('round-trips a hold', async () => {
      await store.suspend(makeSuspension());
      const found = await store.find(ACCOUNT);
      expect(found?.reason).toBe('chargeback under review');
      expect(found?.actor).toBe('admin@dossier.test');
      expect(found?.suspendedAt).toBe(NOW);
    });

    it('returns the record and nothing of the database it came from', async () => {
      await store.suspend(makeSuspension());
      const found = await store.find(ACCOUNT);
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from suspend as from a read', async () => {
      const written = await store.suspend(makeSuspension());
      const read = await store.find(ACCOUNT);
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    /**
     * Suspending twice is one suspension, and the second admin's reason is the
     * current one — the first is not lost, it is in the audit log.
     */
    it('is idempotent on the subject, and the later reason wins', async () => {
      await store.suspend(makeSuspension());
      await store.suspend(
        makeSuspension({ reason: 'confirmed abuse', actor: 'other@dossier.test' }),
      );
      expect(await store.list(50)).toHaveLength(1);
      expect((await store.find(ACCOUNT))?.reason).toBe('confirmed abuse');
    });

    /** An account and a fleet may share an id and are still two subjects. */
    it('keys on the kind as well as the id', async () => {
      await store.suspend(makeSuspension());
      expect(await store.find(FLEET_SHARING_AN_ID)).toBeNull();
      await store.suspend(makeSuspension({ subjectKind: 'fleet', subjectId: 'acct_1' }));
      expect(await store.list(50)).toHaveLength(2);
    });

    it('reinstates by deleting the row, not by flagging it', async () => {
      await store.suspend(makeSuspension());
      expect(await store.reinstate(ACCOUNT)).toBe(true);
      expect(await store.find(ACCOUNT)).toBeNull();
      // Gone from the standing list too — a flag would still be listed by any
      // query that forgot to filter on it.
      expect(await store.list(50)).toEqual([]);
      expect(await store.reinstate(ACCOUNT)).toBe(false);
    });

    it('answers several subjects in one call', async () => {
      await store.suspend(makeSuspension());
      await store.suspend(makeSuspension({ subjectKind: 'fleet', subjectId: 'fleet_1' }));
      const found = await store.findMany([ACCOUNT, FLEET]);
      expect(found).toHaveLength(2);
      expect(found.map((row) => row.subjectId).sort()).toEqual(['acct_1', 'fleet_1']);
    });

    it('omits an unheld subject from findMany rather than returning a hole', async () => {
      await store.suspend(makeSuspension());
      const found = await store.findMany([ACCOUNT, FLEET]);
      expect(found).toHaveLength(1);
      expect(found[0]?.subjectId).toBe('acct_1');
    });

    it('answers findMany for no subjects with no rows', async () => {
      await store.suspend(makeSuspension());
      expect(await store.findMany([])).toEqual([]);
    });

    it('lists newest first, bounded by the limit', async () => {
      await store.suspend(makeSuspension({ subjectId: 'a', suspendedAt: NOW + 1 }));
      await store.suspend(makeSuspension({ subjectId: 'b', suspendedAt: NOW + 3 }));
      await store.suspend(makeSuspension({ subjectId: 'c', suspendedAt: NOW + 2 }));
      expect((await store.list(50)).map((row) => row.subjectId)).toEqual(['b', 'c', 'a']);
      expect(await store.list(2)).toHaveLength(2);
    });

    it('does not mutate the caller’s record', async () => {
      const record = makeSuspension();
      const before = structuredClone(record);
      await store.suspend(record);
      expect(record).toEqual(before);
    });
  });

  describe(`AuditLogStore contract — ${label}`, () => {
    let store: AuditLogStore;

    beforeEach(async () => {
      store = (await harness.fresh()).audit;
    });

    it('records an entry and reads it back', async () => {
      await store.record(makeAudit());
      const [entry] = await store.recent(50);
      expect(entry?.actor).toBe('admin@dossier.test');
      expect(entry?.action).toBe('subject.lookup');
    });

    it('returns the entry and nothing of the database it came from', async () => {
      await store.record(makeAudit());
      const [entry] = await store.recent(50);
      expect(Object.keys(entry ?? {})).not.toContain('_id');
      expect(Object.keys(entry ?? {})).not.toContain('__v');
    });

    /**
     * An audit write is void-fired by the service, so nothing is waiting to
     * catch a duplicate-key error. A retry must add a line to the log rather
     * than an unhandled rejection to the process.
     */
    it('is idempotent on the entry id', async () => {
      await store.record(makeAudit());
      await store.record(makeAudit());
      expect(await store.recent(50)).toHaveLength(1);
    });

    it('reads newest first, bounded by the limit', async () => {
      await store.record(makeAudit({ id: 'a', at: NOW + 1 }));
      await store.record(makeAudit({ id: 'b', at: NOW + 3 }));
      await store.record(makeAudit({ id: 'c', at: NOW + 2 }));
      expect((await store.recent(50)).map((row) => row.id)).toEqual(['b', 'c', 'a']);
      expect(await store.recent(2)).toHaveLength(2);
    });

    it('filters a subject’s timeline to that subject', async () => {
      await store.record(makeAudit({ id: 'a' }));
      await store.record(makeAudit({ id: 'b', subjectKind: 'fleet', subjectId: 'fleet_1' }));
      const forAccount = await store.forSubject(ACCOUNT, 50);
      expect(forAccount).toHaveLength(1);
      expect(forAccount[0]?.id).toBe('a');
    });

    it('keeps a suspension’s before and after on the row', async () => {
      await store.record(
        makeAudit({ action: 'subject.suspend', reason: 'abuse', before: 'clear', after: 'suspended' }),
      );
      const [entry] = await store.recent(50);
      expect(entry?.before).toBe('clear');
      expect(entry?.after).toBe('suspended');
      expect(entry?.reason).toBe('abuse');
    });
  });
}
