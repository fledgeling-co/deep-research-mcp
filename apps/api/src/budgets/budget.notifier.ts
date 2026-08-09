import { Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AccountZonePort, BudgetNotification, BudgetNotifierPort } from './ports';

/**
 * Budget notices, delivered by email through the web app.
 *
 * **Email only.** This class used to be the whole delivery path, on the
 * reasoning that both channels already lived in `apps/web` — Resend with its
 * React Email templates (BP §8) and APNs with the registry that
 * `POST /api/me/push-token` filled. Half of that was wrong: that registry was
 * keyed on an account, accounts are an upgrade rather than a precondition
 * (APPS-00), and nothing anywhere ever posted to the route that filled it. Push
 * now lives beside this service in `../push`, addressed to devices, and
 * `PushAndEmailBudgetNotifier` merges the two.
 *
 * Its own comment predicted the opposite — "re-implementing push here would need
 * a second copy of the token registry, which is the shape that goes stale". It
 * was right about the hazard and wrong about which copy was the spare. There is
 * one registry now where there were two.
 *
 * The hop is signed rather than trusted: a route that sends mail on request is
 * a spam relay unless the caller is authenticated, and the notice carries a
 * fleet id it would otherwise let anyone choose.
 */
/**
 * What the web hop actually did.
 *
 * `send` returns void because the port does, and that was fine while this was
 * the only channel. It is not fine now that a second channel merges with it:
 * `DOS-push-transport` combines push and email into one `unaddressable`, and a
 * channel that cannot say whether it delivered would make that field lie in the
 * safe-looking direction — reporting a reach where there was none.
 *
 * So the work moved into `deliver`, which reports, and `send` is the port's
 * void-returning face over it.
 */
export type EmailDelivery =
  | { outcome: 'sent'; emailed: number }
  /** The route answered 202: nobody has claimed a report from this fleet. */
  | { outcome: 'unaddressable' }
  | { outcome: 'unconfigured' }
  | { outcome: 'failed'; reason: string };

@Injectable()
export class HttpBudgetNotifier implements BudgetNotifierPort {
  private readonly logger = new Logger(HttpBudgetNotifier.name);

  async send(notification: BudgetNotification): Promise<void> {
    const result = await this.deliver(notification);
    if (result.outcome === 'failed') {
      throw new Error(result.reason);
    }
  }

  async deliver(notification: BudgetNotification): Promise<EmailDelivery> {
    const url = process.env.WEB_INTERNAL_URL;
    const secret = process.env.INTERNAL_NOTIFY_SECRET;
    if (url === undefined || secret === undefined) {
      // Unconfigured in dev and CI. Logged at warn so the gap is visible rather
      // than looking like a working notifier that nobody ever receives from.
      this.logger.warn(
        `budget ${notification.kind} notice for ${notification.provider} not delivered: ` +
          'WEB_INTERNAL_URL / INTERNAL_NOTIFY_SECRET are unset',
      );
      return { outcome: 'unconfigured' };
    }

    const body = JSON.stringify(notification);
    const response = await fetch(`${url.replace(/\/$/, '')}/api/internal/budget-notice`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dossier-signature': signNotice(body, secret),
      },
      body,
      // CP §6.12: every outbound server-to-server fetch sets an explicit
      // timeout, so a hung web app cannot stall a commit.
      signal: AbortSignal.timeout(5_000),
    });

    if (!response.ok) {
      return { outcome: 'failed', reason: `budget notice rejected with ${response.status}` };
    }

    // 202 is the route's own "there was nobody to send to" (see
    // `apps/web/app/api/internal/budget-notice/route.ts`), and reading it is
    // what keeps the merged `unaddressable` true rather than optimistic.
    if (response.status === 202) return { outcome: 'unaddressable' };

    const emailed = await readEmailedCount(response);
    return emailed === 0 ? { outcome: 'unaddressable' } : { outcome: 'sent', emailed };
  }
}

/**
 * The count, read defensively.
 *
 * A body that cannot be parsed is treated as a delivery rather than as nothing:
 * the route answered 200, which it only does when it reached somebody, and
 * inventing an `unaddressable` from an unreadable body would suppress a notice
 * that went out.
 */
async function readEmailedCount(response: Response): Promise<number> {
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === 'object' && parsed !== null && 'emailed' in parsed) {
      const emailed = (parsed as { emailed: unknown }).emailed;
      if (typeof emailed === 'number') return emailed;
    }
  } catch {
    // Fall through.
  }
  return 1;
}

/**
 * HMAC over the exact bytes sent.
 *
 * Over the raw body rather than a re-serialised object: two JSON encoders order
 * keys differently and a signature computed over a re-serialisation is a
 * signature that intermittently fails to verify (CP §4 A08).
 */
export function signNotice(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** Constant-time, and length-checked first (CP §4 A02). */
export function verifyNotice(rawBody: string, secret: string, signature: string): boolean {
  const expected = signNotice(rawBody, secret);
  if (expected.length !== signature.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

/**
 * The account's time zone for the calendar-month boundary.
 *
 * `DOS-cloud-sync` owns the account record this will read. Until then it is one
 * configured zone, stated rather than assumed: a budget that rolls over at UTC
 * midnight for a user in Auckland puts twelve hours of one month's spend into
 * the next, and defaulting silently to UTC is how that ships unnoticed.
 */
@Injectable()
export class ConfiguredAccountZone implements AccountZonePort {
  forFleet(): Promise<string> {
    return Promise.resolve(process.env.ACCOUNT_TIME_ZONE ?? 'UTC');
  }
}
