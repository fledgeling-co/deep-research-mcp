import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  applySuspension,
  type AdminSubject,
  type CloudAccess,
  type SuspensionRecord,
} from '@dossier/contract';
import { FLEET_LINK_STORE, type FleetLinkStore } from '../billing/ports';
import { SUSPENSION_STORE, type SuspensionStore } from './ports';

/**
 * Suspension, in its own module — and this is the reason for that.
 *
 * Two callers need the same answer and must never be able to disagree about it.
 * `StoredEntitlements` folds a hold into the `CloudAccess` every client reads,
 * and `AdminService` shows the admin what that fold produced. If each computed
 * "which subjects hold this fleet" for itself, the console would eventually
 * show one thing while dispatch did another, and that is the class of bug a
 * support console exists to resolve rather than create.
 *
 * `BillingModule` and `AdminModule` both import this module; it imports
 * neither, so there is no cycle and no `forwardRef` (CP §2).
 */
@Injectable()
export class SuspensionService {
  private readonly logger = new Logger(SuspensionService.name);

  constructor(
    @Inject(SUSPENSION_STORE) private readonly store: SuspensionStore,
    @Inject(FLEET_LINK_STORE) private readonly links: FleetLinkStore,
  ) {}

  /**
   * Every subject whose hold reaches this fleet: the fleet itself, and the
   * account it belongs to.
   *
   * Both are needed. A suspension placed on an account must reach the Macs that
   * account paid for, or suspending the buyer would leave the machines running.
   * A fleet with no link only has its own, which is the free anonymous case the
   * fleet subject exists for.
   */
  async subjectsForFleet(fleetId: string): Promise<AdminSubject[]> {
    const subjects: AdminSubject[] = [{ kind: 'fleet', id: fleetId }];
    const accountId = await this.links.accountFor(fleetId);
    if (accountId !== null) subjects.push({ kind: 'account', id: accountId });
    return subjects;
  }

  /** One query, on the hot path of every dispatch (CP §6.14). */
  async isFleetSuspended(fleetId: string): Promise<boolean> {
    const held = await this.store.findMany(await this.subjectsForFleet(fleetId));
    return held.length > 0;
  }

  /**
   * The fold, in the one place both callers reach.
   *
   * **Fails open on a store error, deliberately.** A suspension store that is
   * down would otherwise refuse cloud runs to every paying customer at once. A
   * hold not applied for the minutes an outage lasts is a smaller harm than the
   * whole subscriber base losing execution, and the abuse this defends against
   * is measured in days of sandbox time rather than seconds. The failure is
   * logged rather than swallowed (CP §1), so an outage is visible even though
   * it is survivable.
   *
   * This is the opposite of the usual authorization rule, which fails closed —
   * and it is opposite because a suspension is a cost control, not an access
   * control. Nothing here decides whether a caller may see another user's data;
   * that decision is the admin allowlist, and it does fail closed.
   */
  async foldFleet(fleetId: string, cloud: CloudAccess): Promise<CloudAccess> {
    let suspended = false;
    try {
      suspended = await this.isFleetSuspended(fleetId);
    } catch (error: unknown) {
      this.logger.error(
        `Suspension lookup failed for a fleet; cloud access left as the entitlement decided it: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return cloud;
    }
    return applySuspension(cloud, suspended);
  }

  find(subject: AdminSubject): Promise<SuspensionRecord | null> {
    return this.store.find(subject);
  }

  suspend(record: SuspensionRecord): Promise<SuspensionRecord> {
    return this.store.suspend(record);
  }

  reinstate(subject: AdminSubject): Promise<boolean> {
    return this.store.reinstate(subject);
  }

  list(limit: number): Promise<SuspensionRecord[]> {
    return this.store.list(limit);
  }
}
