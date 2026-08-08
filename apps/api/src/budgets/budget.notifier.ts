import { Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AccountZonePort, BudgetNotification, BudgetNotifierPort } from './ports';

/**
 * Budget notices, delivered by the web app.
 *
 * Both channels the brief requires already live in `apps/web`: Resend with its
 * React Email templates (BP §8) and APNs with the device push-token registry
 * that `POST /api/me/push-token` fills. Re-implementing either here would be
 * the duplication CP §6.10 exists to prevent, and the push one would also need
 * a second copy of the token registry — which is the shape that goes stale.
 *
 * So the API owns the ledger and the decision, and posts the notice across.
 * The hop is signed rather than trusted: a route that sends mail on request is
 * a spam relay unless the caller is authenticated, and the notice carries a
 * fleet id it would otherwise let anyone choose.
 */
@Injectable()
export class HttpBudgetNotifier implements BudgetNotifierPort {
  private readonly logger = new Logger(HttpBudgetNotifier.name);

  async send(notification: BudgetNotification): Promise<void> {
    const url = process.env.WEB_INTERNAL_URL;
    const secret = process.env.INTERNAL_NOTIFY_SECRET;
    if (url === undefined || secret === undefined) {
      // Unconfigured in dev and CI. Logged at warn so the gap is visible rather
      // than looking like a working notifier that nobody ever receives from.
      this.logger.warn(
        `budget ${notification.kind} notice for ${notification.provider} not delivered: ` +
          'WEB_INTERNAL_URL / INTERNAL_NOTIFY_SECRET are unset',
      );
      return;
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
      throw new Error(`budget notice rejected with ${response.status}`);
    }
  }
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
