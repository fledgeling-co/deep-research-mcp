import { Injectable, Logger } from '@nestjs/common';
import { mergeDelivery, tallyDelivery, type PushDelivery } from '@dossier/contract';
import type { BudgetNotification, BudgetNotifierPort } from '../budgets/ports';
import { HttpBudgetNotifier } from '../budgets/budget.notifier';
import { PushService } from './push.service';

/**
 * A budget notice, over both channels, each addressed the way it can be.
 *
 * `DOS-keys-budgets` posted the whole notice to `apps/web`, which resolves
 * recipients through claimed reports and answers `unaddressable: true` when
 * there are none. That honesty was correct and it was also a feature that did
 * not work, and the reason is a key rather than a missing link:
 *
 * - **Email is addressed to an ACCOUNT.** Only `apps/web` has the account, the
 *   address and the React Email templates. It keeps that job.
 * - **Push is addressed to a DEVICE.** Only this API has the device registry,
 *   and accounts are an upgrade rather than a precondition (APPS-00) — so the
 *   most common user of this product, a phone paired to their own Mac with no
 *   account at all, is reachable by push and by nothing else.
 *
 * The two are therefore split by what each one can address, not duplicated.
 * `unaddressable` survives only when **both** reached nobody, which is what
 * makes it keep meaning what it said (spec §2, acceptance A2).
 */
@Injectable()
export class PushAndEmailBudgetNotifier implements BudgetNotifierPort {
  private readonly logger = new Logger(PushAndEmailBudgetNotifier.name);

  constructor(
    private readonly push: PushService,
    private readonly email: HttpBudgetNotifier,
  ) {}

  async send(notification: BudgetNotification): Promise<void> {
    // Push first, and its failure must not cost the email. These are two
    // independent channels: a person whose device token has died should still
    // get the mail, which is the same rule `deliverBudgetNotice` already applies
    // in the other direction.
    const pushed = await this.pushNotice(notification);
    const emailed = await this.emailNotice(notification);
    const delivery = mergeDelivery(pushed, emailed);

    if (delivery.unaddressable) {
      // Still not a delivery, and still said so. The difference from before is
      // that a fleet with a paired phone is no longer in this branch.
      this.logger.warn(
        `budget ${notification.kind} notice for ${notification.provider} reached nobody: ` +
          `fleet ${notification.fleetId} has no push-registered device and no claiming account`,
      );
    }
  }

  private async pushNotice(notification: BudgetNotification): Promise<PushDelivery> {
    try {
      return await this.push.alertDevices({
        fleetId: notification.fleetId,
        // Every device in the fleet. A budget belongs to the fleet rather than
        // to the machine that happened to configure it, and the brief puts the
        // position "on all three clients, not only where it was configured".
        title: notification.title,
        body: notification.body,
        data: { kind: `budget:${notification.kind}`, provider: notification.provider },
        // One live notice per provider per kind: a warn that re-fires as spend
        // creeps up replaces its banner rather than stacking.
        collapseId: `budget:${notification.provider}:${notification.kind}`,
      });
    } catch (error) {
      this.logger.warn(`budget notice push failed: ${describe(error)}`);
      return tallyDelivery(['failed']);
    }
  }

  private async emailNotice(notification: BudgetNotification): Promise<PushDelivery> {
    try {
      const result = await this.email.deliver(notification);
      switch (result.outcome) {
        case 'sent':
          return tallyDelivery(Array.from({ length: result.emailed }, () => 'sent' as const));
        case 'unaddressable':
          // Nobody has claimed a report from this fleet, so there is no address.
          // Exactly the state `DOS-keys-budgets` reported, kept intact rather
          // than absorbed — it is now one channel's answer instead of the whole
          // system's.
          return { sent: 0, dead: 0, failed: 0, unconfigured: 0, unaddressable: true };
        case 'unconfigured':
          return tallyDelivery(['unconfigured']);
        case 'failed':
          this.logger.warn(`budget notice email failed: ${result.reason}`);
          return tallyDelivery(['failed']);
      }
    } catch (error) {
      this.logger.warn(`budget notice email failed: ${describe(error)}`);
      return tallyDelivery(['failed']);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
