import { SUSPENSION_NOTE, adminSubjectViewSchema } from '@dossier/contract';
import { AdminService } from './admin.service';
import { SuspensionService } from './suspension.service';
import { BillingService } from '../billing/billing.service';
import { StoredEntitlements } from '../billing/billing.adapters';
import type {
  BillingEvent,
  Checkout,
  CheckoutSession,
  EntitlementDoc,
  PortalSession,
  PortalSessions,
} from '../billing/ports';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryFleetTenancyStore,
  MemoryWebhookEventLog,
} from '../persistence/billing.memory.stores';
import { MemoryAuditLogStore, MemorySuspensionStore } from '../persistence/admin.memory.stores';
import { MemoryBudgetStore, MemoryUsageStore } from '../persistence/budget.memory.stores';
import { MemoryLedgerStore } from '../persistence/ledger.memory.store';
import { MemoryCreditStore } from '../persistence/credit.memory.stores';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import { ConfiguredAccountZone } from '../budgets/budget.notifier';
import { MemoryVaultStore } from '../persistence/vault.memory.store';

const NOW = 1_786_233_600_000; // 2026-08-09T00:00:00Z
const MONTH = 30 * 24 * 60 * 60 * 1000;
const ACTOR = 'ops@example.com';

class NoPortal implements PortalSessions {
  create(): Promise<PortalSession> {
    return Promise.reject(new Error('the console never opens a billing portal'));
  }
}

class NoCheckout implements Checkout {
  create(): Promise<CheckoutSession> {
    return Promise.resolve({ url: 'https://checkout.stripe.com/c/pay/cs_test' });
  }
}

function appleEvent(over: Partial<BillingEvent> = {}): BillingEvent {
  return {
    source: 'apple',
    eventId: 'ntf-1',
    sequence: NOW,
    sourceKey: '2000000011111111',
    accountId: 'acct_1',
    planId: 'monthly',
    currentPeriodEnd: NOW + MONTH,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    ...over,
  };
}

/**
 * Constructed against the real in-memory stores rather than mocks, as
 * `billing.service.spec.ts` is. The properties under test — that no key
 * material reaches the view, that a suspended fleet is refused, that an audit
 * failure does not fail the operation — are properties of the composition, and
 * a mocked store would assert only that a method was called.
 */
describe('AdminService', () => {
  let admin: AdminService;
  let billing: BillingService;
  let suspensions: SuspensionService;
  let suspensionStore: MemorySuspensionStore;
  let audit: MemoryAuditLogStore;
  let entitlements: MemoryEntitlementStore;
  let links: MemoryFleetLinkStore;
  let tenancies: MemoryFleetTenancyStore;
  let budgets: MemoryBudgetStore;
  let usage: MemoryUsageStore;
  let ledger: MemoryLedgerStore;
  let credits: MemoryCreditStore;
  let devices: MemoryDeviceStore;
  let vault: MemoryVaultStore;

  beforeEach(() => {
    entitlements = new MemoryEntitlementStore();
    links = new MemoryFleetLinkStore();
    suspensionStore = new MemorySuspensionStore();
    audit = new MemoryAuditLogStore();
    budgets = new MemoryBudgetStore();
    usage = new MemoryUsageStore();
    ledger = new MemoryLedgerStore();
    credits = new MemoryCreditStore();
    devices = new MemoryDeviceStore();
    vault = new MemoryVaultStore();

    tenancies = new MemoryFleetTenancyStore();
    billing = new BillingService(
      entitlements,
      links,
      tenancies,
      new MemoryWebhookEventLog(),
      new NoCheckout(),
      new NoPortal(),
    );
    suspensions = new SuspensionService(suspensionStore, links);
    admin = new AdminService(
      billing,
      suspensions,
      audit,
      entitlements,
      links,
      tenancies,
      budgets,
      usage,
      ledger,
      credits,
      devices,
      new ConfiguredAccountZone(),
      vault,
    );
  });

  const lookup = (kind: 'account' | 'fleet', id: string) =>
    admin.subjectView({ subject: { kind, id }, email: null, actor: ACTOR, now: NOW });

  describe('the view', () => {
    it('parses against the contract schema', async () => {
      const view = await lookup('fleet', 'flt_1');
      const parsed = adminSubjectViewSchema.safeParse(view);
      expect(parsed.success).toBe(true);
    });

    it('shows a subscription bought at either till', async () => {
      await billing.apply(appleEvent());
      await billing.apply(appleEvent({ source: 'stripe', eventId: 'evt-1', sourceKey: 'sub_1' }));
      const view = await lookup('account', 'acct_1');
      expect(view.entitlements.map((row) => row.source).sort()).toEqual(['apple', 'stripe']);
      expect(view.entitlements.every((row) => row.status === 'active')).toBe(true);
    });

    it('flags a user paying at both tills at once', async () => {
      // `reconcile` already carries this as `alsoActive` because somebody
      // paying twice has a right to be told; this is the support ticket it is
      // most often the answer to.
      await billing.apply(appleEvent());
      await billing.apply(appleEvent({ source: 'stripe', eventId: 'evt-1', sourceKey: 'sub_1' }));
      expect((await lookup('account', 'acct_1')).payingTwice).toBe(true);
    });

    it('does not flag a single subscription as paying twice', async () => {
      await billing.apply(appleEvent());
      expect((await lookup('account', 'acct_1')).payingTwice).toBe(false);
    });

    it('still shows a lapsed record, which is what support is usually asked about', async () => {
      await billing.apply(appleEvent({ currentPeriodEnd: NOW - MONTH }));
      const view = await lookup('account', 'acct_1');
      expect(view.entitlements).toHaveLength(1);
      expect(view.entitlements[0]?.status).toBe('lapsed');
      expect(view.cloudAvailable).toBe(false);
    });

    it('finds a StoreKit purchase still bound to a fleet', async () => {
      // Bought on the phone before sign-in. An account view reading only its
      // own rows would miss a subscription its user is paying for.
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_1');
      await links.link('flt_1', 'acct_1');
      const view = await lookup('account', 'acct_1');
      expect(view.entitlements).toHaveLength(1);
      expect(view.entitlements[0]?.boundTo).toEqual({ kind: 'fleet', id: 'flt_1' });
    });

    it('resolves an account to every fleet it owns', async () => {
      await links.link('flt_1', 'acct_1');
      await links.link('flt_2', 'acct_1');
      await links.link('flt_other', 'acct_2');
      expect((await lookup('account', 'acct_1')).fleetIds.sort()).toEqual(['flt_1', 'flt_2']);
    });
  });

  describe('no key material, even to an admin', () => {
    beforeEach(async () => {
      await budgets.upsert({
        fleetId: 'flt_1',
        provider: 'gemini',
        limitCents: 5000,
        period: 'calendar-month',
        warnThreshold: 0.8,
        keyState: 'held-locally',
        maskedKey: 'sk-••••••••••••••••3f9a',
        updatedAt: NOW,
      });
    });

    it('renders the key state and never the key', async () => {
      const view = await lookup('fleet', 'flt_1');
      expect(view.providers).toHaveLength(1);
      expect(view.providers[0]?.keyState).toBe('held-locally');
      expect(Object.keys(view.providers[0] ?? {})).not.toContain('maskedKey');
    });

    it('carries no fragment of the key anywhere in the serialised view', async () => {
      // The whole view, not only the provider row — a masked key reaching any
      // panel by some other route would fail this.
      const view = await lookup('fleet', 'flt_1');
      expect(JSON.stringify(view)).not.toContain('3f9a');
      expect(JSON.stringify(view)).not.toContain('••••');
    });

    it('carries no device credential', async () => {
      await devices.insert({
        id: 'dev_1',
        fleetId: 'flt_1',
        kind: 'mac',
        name: 'Studio',
        credentialHmac: 'a-secret-hmac-value',
        pairedAt: NOW,
        lastSeenAt: NOW,
        keyCount: 2,
        signedInRunners: 1,
        runningCount: 0,
      });
      const view = await lookup('fleet', 'flt_1');
      expect(view.devices).toHaveLength(1);
      expect(JSON.stringify(view)).not.toContain('a-secret-hmac-value');
    });
  });

  describe('sandbox usage', () => {
    it('reports this period and last period, so a change in slope is visible', async () => {
      const view = await lookup('fleet', 'flt_1');
      expect(view.usage).toHaveLength(2);
      expect(view.usage[0]!.periodStart).toBeGreaterThan(view.usage[1]!.periodStart);
      expect(view.usage[1]!.periodEnd).toBe(view.usage[0]!.periodStart);
    });

    it('sums the ledger across every fleet an account owns', async () => {
      await links.link('flt_1', 'acct_1');
      await links.link('flt_2', 'acct_1');
      for (const fleetId of ['flt_1', 'flt_2']) {
        await ledger.record({
          kind: 'run',
          fleetId,
          entryId: `run_${fleetId}`,
          title: 'Vector database memory claims',
          summary: 'Nine products, what each claims about 10M vectors',
          provenance: 'generated',
          amountCents: 410,
          at: NOW,
          periodStart: view0Start(),
          state: 'settled',
          engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
          panel: null,
          charges: [{ provider: 'gemini', cents: 410 }],
        });
      }
      const view = await lookup('account', 'acct_1');
      expect(view.usage[0]?.totalCents).toBe(820);
      expect(view.usage[0]?.runCount).toBe(2);
    });

    it('labels every ledger row it shows', async () => {
      // DESIGN.md §7: a bare amount and a timestamp is not an acceptable row,
      // and that does not relax because the reader is an admin.
      await ledger.record({
        kind: 'run',
        fleetId: 'flt_1',
        entryId: 'run_1',
        title: 'Vector database memory claims',
        summary: 'Nine products, what each claims about 10M vectors',
        provenance: 'generated',
        amountCents: 410,
        at: NOW,
        periodStart: view0Start(),
        state: 'settled',
        engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
        panel: null,
        charges: [{ provider: 'gemini', cents: 410 }],
      });
      const view = await lookup('fleet', 'flt_1');
      expect(view.ledger).toHaveLength(1);
      expect(view.ledger[0]?.label.title.length).toBeGreaterThan(0);
      expect(view.ledger[0]?.label.summary.length).toBeGreaterThan(0);
    });
  });

  describe('suspension', () => {
    it('withholds cloud with the reason stated, and shows it on the view', async () => {
      await billing.apply(appleEvent());
      await links.link('flt_1', 'acct_1');
      expect((await lookup('fleet', 'flt_1')).cloudAvailable).toBe(true);

      await admin.suspend({ subject: { kind: 'account', id: 'acct_1' }, reason: '40x plan usage', actor: ACTOR, now: NOW });

      const after = await lookup('fleet', 'flt_1');
      expect(after.cloudAvailable).toBe(false);
      expect(after.cloudReason).toBe(SUSPENSION_NOTE);
    });

    it('leaves the entitlement record untouched', async () => {
      // A suspended subscriber is still a subscriber. The till knows nothing
      // about it and reinstating needs no re-purchase.
      await billing.apply(appleEvent());
      await admin.suspend({ subject: { kind: 'account', id: 'acct_1' }, reason: 'abuse', actor: ACTOR, now: NOW });
      const stored = await entitlements.find('apple', '2000000011111111');
      expect(stored?.revokedAt).toBeNull();
      expect(stored?.currentPeriodEnd).toBe(NOW + MONTH);
      expect((await lookup('account', 'acct_1')).entitlements[0]?.status).toBe('active');
    });

    it('restores access on reinstate', async () => {
      await billing.apply(appleEvent());
      await links.link('flt_1', 'acct_1');
      await admin.suspend({ subject: { kind: 'account', id: 'acct_1' }, reason: 'abuse', actor: ACTOR, now: NOW });
      await admin.reinstate({ subject: { kind: 'account', id: 'acct_1' }, reason: null, actor: ACTOR, now: NOW });
      expect((await lookup('fleet', 'flt_1')).cloudAvailable).toBe(true);
    });

    it('reports an accurate before-snapshot on a repeated suspension', async () => {
      const first = await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'a', actor: ACTOR, now: NOW });
      const second = await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'b', actor: ACTOR, now: NOW });
      expect(first.before).toBe('clear');
      expect(second.before).toBe('suspended');
    });
  });

  describe('the audit log', () => {
    it('records a lookup, because a read of somebody’s account is an action', async () => {
      await lookup('fleet', 'flt_1');
      const entries = await admin.recentAudit(10);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.action).toBe('subject.lookup');
      expect(entries[0]?.actor).toBe(ACTOR);
    });

    it('names the acting admin on every mutation', async () => {
      await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'abuse', actor: ACTOR, now: NOW });
      await admin.reinstate({ subject: { kind: 'fleet', id: 'flt_1' }, reason: null, actor: 'other@example.com', now: NOW + 1 });
      const entries = await admin.recentAudit(10);
      expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
        ['subject.reinstate', 'other@example.com'],
        ['subject.suspend', ACTOR],
      ]);
    });

    it('records the reason and both snapshots on a suspension', async () => {
      await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: '40x plan usage', actor: ACTOR, now: NOW });
      const [entry] = await admin.recentAudit(1);
      expect(entry?.reason).toBe('40x plan usage');
      expect(entry?.before).toBe('clear');
      expect(entry?.after).toBe('suspended');
    });

    it('does not fail the suspension when the audit store is down', async () => {
      // CP §6.8: audit failure must not propagate. Failing the suspension
      // leaves the abuse running and the admin with nothing to retry against.
      audit.failNext = true;
      await expect(
        admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'abuse', actor: ACTOR, now: NOW }),
      ).resolves.toMatchObject({ after: 'suspended' });
      expect(await suspensionStore.find({ kind: 'fleet', id: 'flt_1' })).not.toBeNull();
    });

    it('scopes the per-subject timeline to that subject', async () => {
      await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'a', actor: ACTOR, now: NOW });
      await admin.suspend({ subject: { kind: 'fleet', id: 'flt_2' }, reason: 'b', actor: ACTOR, now: NOW });
      const view = await lookup('fleet', 'flt_1');
      expect(view.audit.every((entry) => entry.subjectId === 'flt_1')).toBe(true);
    });
  });

  /**
   * `DOS-admin-fleet-detach` — the console's one action on somebody else's
   * machines.
   *
   * The mechanism is `BillingService`'s and is proved there; what these cases
   * are about is the half that belongs to the console — that the row naming who
   * did it and why is written, and written whichever way the detach went.
   */
  describe('the forced detach', () => {
    it('detaches a fleet held by an account nobody can reach (D1)', async () => {
      await links.link('flt_1', 'acct_gone');

      expect(
        await admin.detachFleet({ fleetId: 'flt_1', reason: 'holder account closed', actor: ACTOR, now: NOW }),
      ).toEqual({ kind: 'detached', formerAccountId: 'acct_gone', restored: 0, stranded: 0 });

      expect(await links.accountFor('flt_1')).toBeNull();
    });

    /** The audit row IS the feature — it is the only path that overrides a holder. */
    it('records who did it, to what, and why (D4)', async () => {
      await links.link('flt_1', 'acct_gone');
      await admin.detachFleet({
        fleetId: 'flt_1',
        reason: 'inherited Mac, ticket 4181',
        actor: ACTOR,
        now: NOW,
      });

      const [entry] = await admin.recentAudit(10);
      expect(entry).toMatchObject({
        action: 'fleet.detach',
        subjectKind: 'fleet',
        subjectId: 'flt_1',
        actor: ACTOR,
        reason: 'inherited Mac, ticket 4181',
        // A link is a different axis from a hold, so the suspension snapshots
        // stay null rather than being widened to describe one.
        before: null,
        after: null,
      });
    });

    /**
     * Recorded whichever way it went. "An admin tried to detach a fleet nobody
     * held" is a real thing to have done and a real thing to have looked for,
     * and a log that recorded only successes would hide the search.
     */
    it('records the attempt even when there was nothing to detach', async () => {
      expect(
        await admin.detachFleet({ fleetId: 'flt_nobody', reason: 'checking', actor: ACTOR, now: NOW }),
      ).toEqual({ kind: 'not-linked' });

      const [entry] = await admin.recentAudit(10);
      expect(entry?.action).toBe('fleet.detach');
    });

    it('does not fail the detach when the audit store is down', async () => {
      // CP §6.8: an audit hiccup must not leave a stranded user still stranded.
      // The tenancy row is written to a different collection by a different
      // call, so the evidence survives this.
      audit.failNext = true;
      await links.link('flt_1', 'acct_gone');

      expect(
        await admin.detachFleet({ fleetId: 'flt_1', reason: 'holder gone', actor: ACTOR, now: NOW }),
      ).toMatchObject({ kind: 'detached' });
    });

    it('shows the tenancy on the fleet it ended, and on the account (D8)', async () => {
      await links.link('flt_1', 'acct_gone');
      await admin.detachFleet({ fleetId: 'flt_1', reason: 'holder gone', actor: ACTOR, now: NOW });

      const fleetView = await lookup('fleet', 'flt_1');
      expect(fleetView.tenancies).toMatchObject([
        { accountId: 'acct_gone', endedBy: 'admin', actor: ACTOR },
      ]);
      // `heldBy` is what the page uses to decide whether to offer a detach at
      // all, and after one there is nothing left to detach.
      expect(fleetView.heldBy).toBeNull();

      const accountView = await lookup('account', 'acct_gone');
      expect(accountView.tenancies.map((row) => row.fleetId)).toEqual(['flt_1']);
      // An account holds its own fleets; there is no third party holding it.
      expect(accountView.heldBy).toBeNull();
    });

    it('names the account holding a fleet, and when it took it', async () => {
      await links.link('flt_1', 'acct_1');
      expect((await lookup('fleet', 'flt_1')).heldBy).toEqual({
        accountId: 'acct_1',
        linkedAt: expect.any(Number) as number,
      });
      expect((await lookup('fleet', 'flt_unheld')).heldBy).toBeNull();
    });

    /**
     * The live holder and the ended tenancies are two shapes, and neither can
     * be mistaken for the other: a holder has no `releasedAt` to leave blank,
     * and a tenancy cannot omit the one it has. That is what stops a released
     * row reading as a claim about who holds the fleet now.
     */
    it('keeps the live holder and the ended tenancies apart by shape', async () => {
      await links.link('flt_1', 'acct_gone');
      await admin.detachFleet({ fleetId: 'flt_1', reason: 'holder gone', actor: ACTOR, now: NOW });
      await links.link('flt_1', 'acct_new');

      const view = await lookup('fleet', 'flt_1');

      expect(view.heldBy?.accountId).toBe('acct_new');
      expect(view.heldBy).not.toHaveProperty('releasedAt');
      // The account that let it go is in the history and is NOT the holder.
      expect(view.tenancies.map((row) => row.accountId)).toEqual(['acct_gone']);
      for (const tenancy of view.tenancies) {
        expect(typeof tenancy.releasedAt).toBe('number');
      }
    });

    /**
     * The count `FleetDetachOutcome` reports only after a detach, readable
     * before one. Zero unless a fleet is held, because it is a question about a
     * particular pairing rather than about a fleet on its own.
     */
    it('counts the records a detach could not decide about, before the detach', async () => {
      // The row a pre-`adoptedAt` version of this app wrote: no such key at all,
      // which is what `countUnstampedRecords` discriminates on. Planted the way
      // `billing.stores.contract.ts` plants one, because no current write path
      // can produce it — that is the whole reason it cannot be decided about.
      const legacy: Omit<EntitlementDoc, 'adoptedAt'> = {
        source: 'app-store',
        sourceKey: 'sub_legacy',
        accountId: 'acct_1',
        fleetId: 'flt_1',
        planId: 'monthly',
        currentPeriodEnd: NOW + 86_400_000,
        graceUntil: null,
        revokedAt: null,
        cancelAtPeriodEnd: false,
        sequence: 1,
        updatedAt: NOW,
      };
      await entitlements.upsert(legacy as EntitlementDoc);

      await links.link('flt_1', 'acct_1');
      expect((await lookup('fleet', 'flt_1')).unstampedRecords).toBe(1);

      // No holder, nothing to be undecided between.
      expect((await lookup('fleet', 'flt_unheld')).unstampedRecords).toBe(0);
      expect((await lookup('account', 'acct_1')).unstampedRecords).toBe(0);
    });
  });

  describe('StoredEntitlements — the one enforcement point', () => {
    it('refuses a suspended fleet through the port every consumer reads', async () => {
      // DevicesService, the dispatch guard and CreditsService all read cloud
      // access through this binding. Enforcing in the three consumers instead
      // would be three chances to add a fourth and forget.
      await billing.apply(appleEvent());
      await links.link('flt_1', 'acct_1');
      const port = new StoredEntitlements(billing, suspensions);
      expect((await port.forFleet('flt_1')).available).toBe(true);

      await admin.suspend({ subject: { kind: 'fleet', id: 'flt_1' }, reason: 'abuse', actor: ACTOR, now: NOW });
      const refused = await port.forFleet('flt_1');
      expect(refused.available).toBe(false);
      expect(refused.unavailableReason).toBe(SUSPENSION_NOTE);
    });
  });
});

/**
 * The current calendar month's start, in the zone `ConfiguredAccountZone`
 * reports. Computed the way the service does rather than hardcoded, so the
 * fixture does not silently fall out of the window on 1 September.
 */
function view0Start(): number {
  const date = new Date(NOW);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}
