import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Resend } from 'resend';
import { BudgetWarningEmail } from '@/emails/budget-warning';
import { db } from '@/lib/db';
import { ReportModel, UserModel } from '@/lib/models';
import { sendPushToDevice } from '@/lib/push';

/**
 * Budget notices, delivered.
 *
 * `apps/api` owns the ledger and decides that a notice is owed; this module
 * owns delivery, because both channels already live here — Resend with its
 * React Email templates (BP §8) and APNs with the push-token registry that
 * `POST /api/me/push-token` fills. A second copy of a token registry is the
 * shape that goes stale (CP §6.10).
 */

export type BudgetNotice = {
  fleetId: string;
  provider: string;
  kind: 'warn' | 'breach';
  title: string;
  body: string;
};

/**
 * HMAC over the exact bytes received.
 *
 * Verified before parsing, and over the raw body rather than a re-serialised
 * object: two JSON encoders order keys differently and a signature computed
 * over a re-serialisation intermittently fails to verify (CP §4 A08).
 */
export function verifyNoticeSignature(rawBody: string, signature: string): boolean {
  const secret = process.env.INTERNAL_NOTIFY_SECRET;
  if (secret === undefined || secret.length === 0) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  // Length first, then constant-time — `timingSafeEqual` throws on a mismatch.
  if (expected.length !== signature.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export type DeliveryResult = {
  emailed: number;
  pushed: number;
  /** Stated when nobody could be addressed, rather than reported as a success. */
  unaddressable: boolean;
};

/**
 * Resolve a fleet to the people who should hear about it, and tell them.
 *
 * The fleet-to-account link is currently indirect: an account that has claimed
 * reports from a fleet is the only account this app knows about for it.
 * `DOS-auth-billing` owns the direct link, and until it lands a fleet that has
 * claimed nothing has no addressable owner — which is reported as
 * `unaddressable` rather than as a delivered notice, because a notification
 * system that silently reaches nobody looks identical to one that works.
 */
export async function deliverBudgetNotice(notice: BudgetNotice): Promise<DeliveryResult> {
  await db();

  const claimed = await ReportModel.find({ fleetId: notice.fleetId, userId: { $ne: null } })
    .select('userId')
    .distinct('userId');

  if (claimed.length === 0) return { emailed: 0, pushed: 0, unaddressable: true };

  const users = await UserModel.find({ _id: { $in: claimed } })
    .select('+pushTokens email')
    .lean();

  const budgetsUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.dossier.fledgeling.app'}/budgets`;
  let emailed = 0;
  let pushed = 0;

  for (const user of users) {
    if (typeof user.email === 'string' && user.email.length > 0) {
      try {
        await resend().emails.send({
          from: process.env.RESEND_FROM_EMAIL ?? 'Dossier <onboarding@resend.dev>',
          to: user.email,
          subject: notice.title,
          react: BudgetWarningEmail({
            title: notice.title,
            body: notice.body,
            kind: notice.kind,
            budgetsUrl,
          }),
        });
        emailed += 1;
      } catch {
        // One channel failing must not take the other down: a person whose
        // email bounces should still get the push.
      }
    }

    for (const token of user.pushTokens ?? []) {
      const result = await sendPushToDevice(token, { title: notice.title, body: notice.body });
      if (result.outcome === 'sent') pushed += 1;
      if (result.outcome === 'dead') {
        await UserModel.updateOne({ _id: user._id }, { $pull: { pushTokens: token } });
      }
    }
  }

  return { emailed, pushed, unaddressable: false };
}

function resend(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  return new Resend(key);
}
