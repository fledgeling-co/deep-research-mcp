import { Inject, Injectable, Logger } from '@nestjs/common';
import { mergeDelivery, tallyDelivery, type PushDelivery } from '@dossier/contract';
import type { BudgetNotification, BudgetNotifierPort } from '../budgets/ports';
import { HttpBudgetNotifier } from '../budgets/budget.notifier';
import { FLEET_LINK_STORE, type FleetLinkStore } from '../billing/ports';
import { NoticeOutbox } from './notice.outbox';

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
    private readonly outbox: NoticeOutbox,
    private readonly email: HttpBudgetNotifier,
    @Inject(FLEET_LINK_STORE) private readonly links: FleetLinkStore,
  ) {}

  async send(notification: BudgetNotification): Promise<void> {
    // The account this fleet belongs to, resolved once and attached to the
    // notice. This is the half `DOS-fleet-account-link` adds: email could only
    // ever reach an account that had claimed a report, so a fleet that had
    // claimed nothing was unaddressable no matter how much it was paying.
    const addressed = await this.withAccount(notification);

    // Push first, and its failure must not cost the email. These are two
    // independent channels: a person whose device token has died should still
    // get the mail, which is the same rule `deliverBudgetNotice` already applies
    // in the other direction.
    const pushed = await this.pushNotice(addressed);
    const emailed = await this.emailNotice(addressed);
    const delivery = mergeDelivery(pushed, emailed);

    if (delivery.unaddressable) {
      // Still not a delivery, and still said so.
      this.logger.warn(
        `budget ${notification.kind} notice for ${notification.provider} reached nobody: ` +
          `fleet ${notification.fleetId} has no push-registered device, no linked account ` +
          'and no claiming account',
      );
    }
  }

  /**
   * A link the store could not answer for must not take the notice down.
   *
   * Losing the account degrades delivery to what it was before this item — push,
   * plus whoever claimed a report — which is strictly better than a budget
   * breach going unsent because a lookup failed.
   */
  private async withAccount(notification: BudgetNotification): Promise<BudgetNotification> {
    try {
      const accountId = await this.links.accountFor(notification.fleetId);
      return accountId === null ? notification : { ...notification, accountId };
    } catch (error) {
      this.logger.warn(`could not resolve the account for a fleet: ${describe(error)}`);
      return notification;
    }
  }

  /**
   * The push leg, through the outbox rather than straight at the transport.
   *
   * `DOS-apns-resilience` §8.1 filed the gap this closes: a budget notice got
   * the transport's three attempts over seconds and none of the store-and-
   * forward that run notices got, so a process that died mid-send lost a breach
   * outright — on the one path where somebody is spending money.
   *
   * The **email leg is deliberately NOT stored** (spec §5). The outbox retries a
   * whole notice, and a retried budget notice would re-send an email that
   * already arrived; a duplicate breach email is a worse defect than a missed
   * one, because the person has already been told and the second copy reads as a
   * second breach. `decideNoticeOutcome` is also a function of a `PushDelivery`
   * whose vocabulary is APNs' — an email outcome folded into it would make "APNs
   * refused" and "SMTP refused" one reason.
   *
   * What comes back is the INLINE attempt's delivery, which is what keeps
   * `mergeDelivery` below meaning what it always meant. A later retry by the
   * drain is invisible here, and correctly so: `unaddressable` is a statement
   * about this moment.
   */
  private async pushNotice(notification: BudgetNotification): Promise<PushDelivery> {
    try {
      return await this.outbox.enqueue({
        channel: 'budget',
        fleetId: notification.fleetId,
        kind: notification.kind,
        title: notification.title,
        body: notification.body,
        payload: { provider: notification.provider },
        createdAt: Date.now(),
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
          // No linked account and nobody has claimed a report from this fleet,
          // so there is no address. Exactly the state `DOS-keys-budgets`
          // reported, kept intact rather than absorbed — it is now one channel's
          // answer instead of the whole system's, and after
          // `DOS-fleet-account-link` a fleet whose owner signed in is no longer
          // in this branch.
          return { sent: 0, dead: 0, rejected: 0, failed: 0, unconfigured: 0, unaddressable: true };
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
