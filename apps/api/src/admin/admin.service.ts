import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  applySuspension,
  periodWindow,
  redactProviderRow,
  statusOf,
  strongestKeyState,
  type AdminAuditAction,
  type AdminAuditEntry,
  type AdminCredits,
  type AdminDeviceRow,
  type AdminEntitlementRow,
  type AdminLedgerRow,
  type AdminProviderRow,
  type AdminSubject,
  type AdminSubjectView,
  type AdminSuspensionSnapshot,
  type AdminUsageWindow,
  type CloudAccess,
  type FleetDetachOutcome,
  type FleetTenancy,
  type ProviderId,
  type SuspensionRecord,
} from '@dossier/contract';
import { BillingService } from '../billing/billing.service';
import {
  ENTITLEMENT_STORE,
  FLEET_LINK_STORE,
  FLEET_TENANCY_STORE,
  type EntitlementDoc,
  type EntitlementStore,
  type FleetLinkStore,
  type FleetTenancyStore,
} from '../billing/ports';
import { ACCOUNT_ZONE, BUDGET_STORE, USAGE_STORE, type AccountZonePort, type BudgetStore, type UsageStore } from '../budgets/ports';
import { CREDIT_STORE, type CreditStore } from '../credits/ports';
import { VAULT_STORE, type VaultStore } from '../vault/ports';
import { LEDGER_STORE, type LedgerDoc, type LedgerStore } from '../ledger/ports';
import { DEVICE_STORE, type DeviceStore } from '../pairing/ports';
import {
  AUDIT_LOG_STORE,
  MAX_AUDIT_RETURNED,
  MAX_LEDGER_RETURNED,
  MAX_TENANCIES_RETURNED,
  type AuditLogStore,
} from './ports';
import { SuspensionService } from './suspension.service';

export type SuspendInput = {
  subject: AdminSubject;
  reason: string;
  /** The acting admin's email, resolved by the console from its own session. */
  actor: string;
  now: number;
};

export type SuspensionOutcome = {
  suspension: SuspensionRecord | null;
  before: AdminSuspensionSnapshot;
  after: AdminSuspensionSnapshot;
};

/**
 * The support console's read and its two writes.
 *
 * Everything it shows is composed from stores that other features own; it
 * defines no model of its own beyond the suspension, and it changes nothing it
 * reads. That is deliberate — a console that could edit budgets, keys or
 * reports would be a second write path into five features, each with its own
 * rules about ordering, idempotency and money.
 *
 * The two writes are `suspend` and `reinstate`. Neither touches an entitlement:
 * a refund, a cancellation or a plan change is visible to a customer's bank and
 * belongs at the till, where the customer can see it happen.
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly billing: BillingService,
    private readonly suspensions: SuspensionService,
    @Inject(AUDIT_LOG_STORE) private readonly audit: AuditLogStore,
    @Inject(ENTITLEMENT_STORE) private readonly entitlements: EntitlementStore,
    @Inject(FLEET_LINK_STORE) private readonly links: FleetLinkStore,
    // Read-only here. The console renders who held a fleet before; the WRITE
    // goes through `BillingService`, which is the only thing that ends a
    // tenancy — a console that recorded its own history rows could describe a
    // detach that never happened.
    @Inject(FLEET_TENANCY_STORE) private readonly tenancies: FleetTenancyStore,
    @Inject(BUDGET_STORE) private readonly budgets: BudgetStore,
    @Inject(USAGE_STORE) private readonly usage: UsageStore,
    @Inject(LEDGER_STORE) private readonly ledger: LedgerStore,
    @Inject(CREDIT_STORE) private readonly credits: CreditStore,
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    @Inject(ACCOUNT_ZONE) private readonly zones: AccountZonePort,
    // Read-only, like every other store here. Admin needs it because the key
    // state it renders is DERIVED from the vault since `DOS-key-vault`, and a
    // console that showed `held-locally` for a key we actually hold would be
    // wrong about the one thing an abuse investigation most needs to know.
    @Inject(VAULT_STORE) private readonly vault: VaultStore,
  ) {}

  // ── read ───────────────────────────────────────────────────────────────────

  /**
   * Everything an admin may see about one subject.
   *
   * `email` is passed in rather than looked up: `apps/web` owns the account
   * directory, and an API that kept its own copy of an email address would be
   * the second account table this repo has already learned not to build. The
   * console resolves it there and hands it back so the view reads as one page.
   */
  async subjectView(input: {
    subject: AdminSubject;
    email: string | null;
    actor: string;
    now: number;
  }): Promise<AdminSubjectView> {
    const { subject, now } = input;
    const fleetIds = await this.fleetIdsFor(subject);
    const suspension = await this.suspensions.find(subject);
    // Only a fleet has a holder to name. An account holds its own fleets and
    // `fleetIds` already lists them, so asking would be asking a question the
    // page has already answered.
    const heldBy = subject.kind === 'fleet' ? await this.links.holderOf(subject.id) : null;

    // The records this holder would leave behind if detached now — read BEFORE
    // the detach, where `FleetDetachOutcome.stranded` reports the same number
    // only afterwards. It is a question about a PARTICULAR pairing of fleet and
    // account, so an unheld fleet has nothing to be undecided between and an
    // account subject is not the axis it is counted on.
    const unstampedRecords =
      heldBy === null
        ? 0
        : await this.entitlements.countUnstampedRecords(subject.id, heldBy.accountId);

    const entitlementDocs = await this.entitlementDocsFor(subject, fleetIds);
    const cloud = await this.cloudFor(subject, suspension !== null, now);

    const [usage, providers, ledger, credits, devices, tenancies, audit] = await Promise.all([
      this.usageWindows(fleetIds, now),
      this.providerRows(fleetIds, now),
      this.ledgerRows(fleetIds, now),
      this.creditTotals(fleetIds),
      this.deviceRows(fleetIds),
      this.tenancyRows(subject),
      this.audit.forSubject(subject, MAX_AUDIT_RETURNED),
    ]);

    // Recorded AFTER the read rather than before it: an audit row for a lookup
    // that failed would say somebody saw data they never saw.
    this.recordAudit({
      action: 'subject.lookup',
      subject,
      actor: input.actor,
      at: now,
      reason: null,
      before: null,
      after: null,
    });

    return {
      subject,
      email: input.email,
      fleetIds,
      heldBy,
      suspension,
      cloudAvailable: cloud.available,
      cloudReason: cloud.unavailableReason,
      entitlements: entitlementDocs.map(toEntitlementRow(now)),
      // `alsoActive` is the reconciliation's own word for it: more than one
      // record entitling right now means the user is paying twice, which is the
      // support ticket this console most often exists to answer.
      payingTwice: this.countEntitling(entitlementDocs, now) > 1,
      usage,
      providers,
      credits,
      ledger,
      devices,
      tenancies,
      unstampedRecords,
      audit,
      readAt: now,
      readFrom: ['api'],
    };
  }

  recentAudit(limit: number): Promise<AdminAuditEntry[]> {
    return this.audit.recent(Math.min(Math.max(1, limit), MAX_AUDIT_RETURNED));
  }

  listSuspensions(limit: number): Promise<SuspensionRecord[]> {
    return this.suspensions.list(limit);
  }

  // ── write ──────────────────────────────────────────────────────────────────

  async suspend(input: SuspendInput): Promise<SuspensionOutcome> {
    const existing = await this.suspensions.find(input.subject);
    const suspension = await this.suspensions.suspend({
      subjectKind: input.subject.kind,
      subjectId: input.subject.id,
      suspendedAt: input.now,
      reason: input.reason,
      actor: input.actor,
    });
    const before: AdminSuspensionSnapshot = existing === null ? 'clear' : 'suspended';
    this.recordAudit({
      action: 'subject.suspend',
      subject: input.subject,
      actor: input.actor,
      at: input.now,
      reason: input.reason,
      before,
      after: 'suspended',
    });
    return { suspension, before, after: 'suspended' };
  }

  async reinstate(input: {
    subject: AdminSubject;
    reason: string | null;
    actor: string;
    now: number;
  }): Promise<SuspensionOutcome> {
    const existed = await this.suspensions.reinstate(input.subject);
    const before: AdminSuspensionSnapshot = existed ? 'suspended' : 'clear';
    this.recordAudit({
      action: 'subject.reinstate',
      subject: input.subject,
      actor: input.actor,
      at: input.now,
      reason: input.reason,
      before,
      after: 'clear',
    });
    return { suspension: null, before, after: 'clear' };
  }

  /**
   * Detach a fleet from the account holding it. **The console's one action on
   * somebody else's machines.**
   *
   * It is the only path in the product that overrides a holder, so the audit row
   * is not a by-product of the feature — it is the feature. The reason is
   * required for the same purpose a suspension's is: somebody reviewing this in
   * a year needs to read why, and "a user emailed" is not why.
   *
   * The link row is not touched here. `BillingService.detachFleet` is the same
   * writer the holder's own release goes through, with a different
   * authorisation, because two writers to one link row is what
   * `DOS-fleet-account-link` removed — and the one without a holder check is the
   * one a later refactor would generalise.
   *
   * There is no impersonation in this: it detaches, and it cannot attach.
   * Attaching a fleet to an account would be minting a link with no proof of
   * either identity, which is the act-as `spec-DOS-admin` §9 answered "no" to.
   */
  async detachFleet(input: {
    fleetId: string;
    reason: string;
    actor: string;
    now: number;
  }): Promise<FleetDetachOutcome> {
    const outcome = await this.billing.detachFleet(input.fleetId, input.actor);

    // Recorded whichever way it went. "An admin tried to detach a fleet that
    // nobody held" is a real thing to have done and a real thing to have looked
    // for, and a log that recorded only the successes would hide the search.
    this.recordAudit({
      action: 'fleet.detach',
      subject: { kind: 'fleet', id: input.fleetId },
      actor: input.actor,
      at: input.now,
      reason: input.reason,
      before: null,
      after: null,
    });
    return outcome;
  }

  /**
   * Fire the audit write and do not wait on it.
   *
   * CP §6.8: an audit failure must not propagate. The alternative — failing the
   * suspension because the log was briefly unavailable — leaves the abuse
   * running and the admin with nothing to retry against, and the record is
   * reconstructible from the suspension row itself.
   *
   * `void` marks the fire-and-forget as intentional (CP §1: no floating
   * promises), and the `.catch` logs the entry's shape without its reason —
   * that text is free-form and occasionally about a third party.
   */
  private recordAudit(input: {
    action: AdminAuditAction;
    subject: AdminSubject;
    actor: string;
    at: number;
    reason: string | null;
    before: AdminSuspensionSnapshot | null;
    after: AdminSuspensionSnapshot | null;
  }): void {
    const entry: AdminAuditEntry = {
      id: randomUUID(),
      at: input.at,
      actor: input.actor,
      action: input.action,
      subjectKind: input.subject.kind,
      subjectId: input.subject.id,
      reason: input.reason,
      before: input.before,
      after: input.after,
    };
    void this.audit.record(entry).catch((error: unknown) => {
      this.logger.error(
        `Audit write failed for ${input.action} on ${input.subject.kind}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    });
  }

  // ── composition ────────────────────────────────────────────────────────────

  /**
   * Which fleets a subject covers.
   *
   * An account's fleets are the ones linked to it; a fleet subject is itself.
   * Everything usage-shaped in this product is keyed by fleet — budgets, the
   * ledger, credits, devices — because that is where a run executes, so this
   * is the join every panel below goes through.
   */
  private async fleetIdsFor(subject: AdminSubject): Promise<string[]> {
    if (subject.kind === 'fleet') return [subject.id];
    return this.links.fleetsForAccount(subject.id);
  }

  /**
   * Who held this fleet before, or which fleets this account used to hold.
   *
   * The same evidence read from whichever side the support email arrived on,
   * which is why one field carries both rather than two fields carrying one
   * each. Bounded, because this collection grows for ever by design.
   */
  private async tenancyRows(subject: AdminSubject): Promise<FleetTenancy[]> {
    return subject.kind === 'fleet'
      ? this.tenancies.forFleet(subject.id, MAX_TENANCIES_RETURNED)
      : this.tenancies.forAccount(subject.id, MAX_TENANCIES_RETURNED);
  }

  private async entitlementDocsFor(
    subject: AdminSubject,
    fleetIds: string[],
  ): Promise<EntitlementDoc[]> {
    const docs =
      subject.kind === 'account'
        ? await this.entitlements.listForAccount(subject.id)
        : [];
    // A fleet-bound purchase — StoreKit before sign-in — belongs to the fleet
    // until an account adopts it, so an account view that read only its own
    // rows would miss a subscription its user is paying for.
    for (const fleetId of fleetIds) {
      docs.push(...(await this.entitlements.listForFleet(fleetId)));
    }
    const seen = new Set<string>();
    return docs.filter((doc) => {
      const key = `${doc.source}:${doc.sourceKey}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private countEntitling(docs: EntitlementDoc[], now: number): number {
    return docs.filter((doc) => {
      const status = statusOf(
        {
          source: doc.source,
          sourceKey: doc.sourceKey,
          planId: doc.planId,
          currentPeriodEnd: doc.currentPeriodEnd,
          graceUntil: doc.graceUntil,
          revokedAt: doc.revokedAt,
          cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
        },
        now,
      );
      return status === 'active' || status === 'grace';
    }).length;
  }

  /**
   * What a client would be told right now — including the hold.
   *
   * The base answer comes from `reconcile()` through `BillingService`, and the
   * hold is folded with the contract's own `applySuspension`. For a fleet the
   * fold goes through `SuspensionService`, which is the same call
   * `StoredEntitlements` makes, so the console cannot show one thing while
   * dispatch does another.
   */
  private async cloudFor(
    subject: AdminSubject,
    subjectSuspended: boolean,
    now: number,
  ): Promise<CloudAccess> {
    if (subject.kind === 'fleet') {
      return this.suspensions.foldFleet(
        subject.id,
        await this.billing.cloudAccessForFleet(subject.id, now),
      );
    }
    const view = await this.billing.viewForAccount(subject.id, 'web', now);
    return applySuspension(view.reconciliation.cloud, subjectSuspended);
  }

  /**
   * This period and last period.
   *
   * Two windows rather than one, because a single number cannot show a change
   * in slope — and a change in slope is what the brief means by *runaway usage
   * needs to be visible before it is a bill*. Across every fleet the subject
   * covers, summed, because an account with three Macs spends as one customer.
   */
  private async usageWindows(fleetIds: string[], now: number): Promise<AdminUsageWindow[]> {
    if (fleetIds.length === 0) return [];
    const zone = await this.zones.forFleet(fleetIds[0]!);
    const current = periodWindow('calendar-month', now, zone);
    // One millisecond before this period opened is inside the previous one,
    // whatever its length — which is what makes this correct across a month
    // boundary and a DST shift alike.
    const previous = periodWindow('calendar-month', current.start - 1, zone);

    const windows: AdminUsageWindow[] = [];
    for (const window of [current, previous]) {
      let totalCents = 0;
      let runCount = 0;
      for (const fleetId of fleetIds) {
        const totals = await this.ledger.summarise({
          fleetId,
          periodStart: window.start,
          periodEnd: window.end,
        });
        totalCents += totals.totalCents;
        runCount += totals.runCount;
      }
      windows.push({
        label: window.longLabel,
        periodStart: window.start,
        periodEnd: window.end,
        totalCents,
        runCount,
      });
    }
    return windows;
  }

  /**
   * Per-provider position, with the key material removed.
   *
   * `redactProviderRow` is the only mapper, and it names every field rather
   * than spreading — so `BudgetDoc.maskedKey` has nowhere to land. That is the
   * brief's fourth acceptance criterion, made a property of the code rather
   * than a rule to remember.
   */
  private async providerRows(fleetIds: string[], now: number): Promise<AdminProviderRow[]> {
    const rows: AdminProviderRow[] = [];
    for (const fleetId of fleetIds) {
      const zone = await this.zones.forFleet(fleetId);
      const docs = await this.budgets.listByFleet(fleetId);
      if (docs.length === 0) continue;
      const held = new Set(
        (await this.vault.listByFleet(fleetId))
          .filter((entry) => entry.state === 'held')
          .map((entry) => entry.provider),
      );
      const periodStarts = new Map<ProviderId, number>();
      for (const doc of docs) {
        periodStarts.set(doc.provider, periodWindow(doc.period, now, zone).start);
      }
      const usageRows = await this.usage.listByFleetForPeriod(fleetId, periodStarts);
      const usageByProvider = new Map(usageRows.map((row) => [row.provider, row]));
      for (const doc of docs) {
        const used = usageByProvider.get(doc.provider);
        rows.push(
          redactProviderRow({
            provider: doc.provider,
            // Derived, exactly as `BudgetsService.rowsFor` derives it, so the
            // console and the user's own screen never disagree about where a
            // key is.
            keyState: strongestKeyState(
              doc.keyState,
              held.has(doc.provider) ? 'held-in-cloud' : 'absent',
            ),
            limitCents: doc.limitCents,
            period: doc.period,
            settledCents: used?.settledCents ?? 0,
            committedCents: used?.committedCents ?? 0,
            periodStart: periodStarts.get(doc.provider) ?? 0,
          }),
        );
      }
    }
    return rows;
  }

  /**
   * The most recent rows, each carrying its label.
   *
   * DESIGN.md §7: a bare amount and a timestamp is not an acceptable row, and
   * that does not relax because the reader is an admin — a support engineer
   * reading an unlabelled debit is the person who most needs to know what it
   * bought.
   */
  private async ledgerRows(fleetIds: string[], now: number): Promise<AdminLedgerRow[]> {
    const rows: AdminLedgerRow[] = [];
    for (const fleetId of fleetIds) {
      const zone = await this.zones.forFleet(fleetId);
      const window = periodWindow('calendar-month', now, zone);
      const docs = await this.ledger.page({
        fleetId,
        periodStart: window.start,
        periodEnd: window.end,
        after: null,
        limit: MAX_LEDGER_RETURNED,
      });
      rows.push(...docs.map(toLedgerRow));
    }
    return rows
      .sort((left, right) => right.at - left.at || right.entryId.localeCompare(left.entryId))
      .slice(0, MAX_LEDGER_RETURNED);
  }

  private async creditTotals(fleetIds: string[]): Promise<AdminCredits | null> {
    let found = false;
    const totals: AdminCredits = { grantedCents: 0, settledCents: 0, committedCents: 0 };
    for (const fleetId of fleetIds) {
      const doc = await this.credits.find(fleetId);
      if (doc === null) continue;
      found = true;
      totals.grantedCents += doc.grantedCents;
      totals.settledCents += doc.settledCents;
      totals.committedCents += doc.committedCents;
    }
    return found ? totals : null;
  }

  private async deviceRows(fleetIds: string[]): Promise<AdminDeviceRow[]> {
    const rows: AdminDeviceRow[] = [];
    for (const fleetId of fleetIds) {
      for (const doc of await this.devices.listByFleet(fleetId)) {
        // Explicit rather than spread (CP §1): `DeviceDoc` carries
        // `credentialHmac`, and a spread would publish it to a console.
        rows.push({
          id: doc.id,
          name: doc.name,
          pairedAt: doc.pairedAt,
          lastSeenAt: doc.lastSeenAt,
          runningCount: doc.runningCount,
          keyCount: doc.keyCount,
        });
      }
    }
    return rows;
  }
}

function toEntitlementRow(now: number) {
  return (doc: EntitlementDoc): AdminEntitlementRow => ({
    source: doc.source,
    sourceKey: doc.sourceKey,
    planId: doc.planId,
    status: statusOf(
      {
        source: doc.source,
        sourceKey: doc.sourceKey,
        planId: doc.planId,
        currentPeriodEnd: doc.currentPeriodEnd,
        graceUntil: doc.graceUntil,
        revokedAt: doc.revokedAt,
        cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
      },
      now,
    ),
    currentPeriodEnd: doc.currentPeriodEnd,
    graceUntil: doc.graceUntil,
    revokedAt: doc.revokedAt,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
    boundTo:
      doc.accountId !== null
        ? { kind: 'account', id: doc.accountId }
        : doc.fleetId !== null
          ? { kind: 'fleet', id: doc.fleetId }
          : null,
  });
}

/**
 * The stored ledger row, projected.
 *
 * A `switch` over the discriminant rather than a spread, for the reason
 * `LedgerService.toEntry` gives: the document carries `fleetId` and
 * `periodStart`, neither of which is a reader's business, and the
 * exhaustiveness `default` fails the compile rather than the runtime if a third
 * kind is ever added.
 */
function toLedgerRow(doc: LedgerDoc): AdminLedgerRow {
  const base = {
    entryId: doc.entryId,
    label: { title: doc.title, summary: doc.summary, provenance: doc.provenance },
    amountCents: doc.amountCents,
    at: doc.at,
  };
  switch (doc.kind) {
    case 'run':
      return { ...base, kind: 'run', state: doc.state };
    case 'credit-purchase':
      return { ...base, kind: 'credit-purchase', state: doc.state };
    default: {
      const _exhaustive: never = doc;
      return _exhaustive;
    }
  }
}
