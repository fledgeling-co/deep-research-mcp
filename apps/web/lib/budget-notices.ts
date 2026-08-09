import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Resend } from 'resend';
import { BudgetWarningEmail } from '@/emails/budget-warning';
import { db } from '@/lib/db';
import { ReportModel, UserModel } from '@/lib/models';

/**
 * Budget notices, delivered by email.
 *
 * `apps/api` owns the ledger and decides that a notice is owed. This module
 * owns ONE of the two channels, and the split is by what each one can address
 * rather than by which app happened to have the code first:
 *
 * - **Email is addressed to an ACCOUNT.** Only this app has the account, the
 *   address and the React Email templates, so it keeps that job.
 * - **Push is addressed to a DEVICE**, and lives in `apps/api` — see
 *   `apps/api/src/push`. Accounts are an upgrade rather than a precondition
 *   (APPS-00), so the most common user of this product is a phone paired to
 *   their own Mac with no account at all: reachable by push and by nothing else.
 *
 * This module used to send push too, through `lib/push.ts` and the token
 * registry `POST /api/me/push-token` filled. Both are deleted (DOS-push-transport
 * §2, D1) for a reason worth keeping written down: **that registry was keyed on
 * an account and it had no caller.** Grepped across `apps/` and `packages/`,
 * nothing ever posted to that route — iOS talks to `apps/api` with a device
 * credential and has no web session to present — so the push arm here always
 * delivered to an empty set. A serverless function is also the wrong host for an
 * APNs provider: APNs allows one provider-token mint per minute per key, and a
 * JWT cached in a module variable is close to meaningless when every cold
 * invocation starts a new module.
 *
 * One registry after this change, where there were two before, and the deleted
 * one is the one nobody filled.
 */

export type BudgetNotice = {
  fleetId: string;
  provider: string;
  kind: 'warn' | 'breach';
  title: string;
  body: string;
  /**
   * The account `apps/api` resolved the fleet to, when there is one.
   *
   * The direct link `DOS-auth-billing` built and `DOS-fleet-account-link` gave a
   * screen to. Resolved there rather than here because the link lives in that
   * API's store; re-deriving it in this app would be a second account link.
   */
  accountId?: string;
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
  /**
   * Nobody could be addressed **by email**, rather than reported as a success.
   *
   * Note what this no longer claims. It used to mean "nobody at all"; it now
   * means "no account is linked to this fleet and none has claimed a report from
   * it", which is one channel's answer. `apps/api` merges it with the push
   * channel's — see `PushAndEmailBudgetNotifier` — and the merged
   * `unaddressable` survives only when BOTH reached nobody. That is what keeps
   * the field meaning exactly "there was nobody to send to" instead of quietly
   * absorbing "we tried".
   */
  unaddressable: boolean;
};

/**
 * Who should hear about this fleet, from the two ways an account can be known.
 *
 * Pure, and separate from the mailing, because the rule it encodes is the one
 * that silently goes wrong: `distinct('userId')` yields ObjectIds and the linked
 * account arrives over the wire as text, so a naive `includes` never matches and
 * the ordinary case — the same person linked their fleet *and* claimed their
 * reports — gets two identical emails about one budget.
 *
 * Ids are returned as strings, which is what `$in` matches on either way.
 */
export function budgetNoticeAudience(
  claimedUserIds: readonly unknown[],
  linkedAccountId: string | undefined,
): string[] {
  const audience = claimedUserIds.map((id) => String(id));
  if (linkedAccountId !== undefined && !audience.includes(linkedAccountId)) {
    audience.push(linkedAccountId);
  }
  return audience;
}

/**
 * Resolve a fleet to the accounts that should hear about it, and mail them.
 *
 * Two ways an account gets into the audience, and they are a union rather than
 * a fallback:
 *
 * - **The direct link.** `apps/api` attaches the account a fleet is linked to
 *   (`DOS-auth-billing` owns the link; `DOS-fleet-account-link` gave it a
 *   screen). This is the one that closes the hole — a fleet that had claimed no
 *   reports used to be `unaddressable` however many subscriptions it paid for.
 * - **A claimed report.** The old indirect route, kept. A fleet whose owner has
 *   claimed reports but never linked is addressable today, and this change must
 *   not take that away.
 *
 * `unaddressable` still means there was nobody at all, which is what keeps it
 * distinguishable from a delivery that failed.
 */
export async function deliverBudgetNotice(notice: BudgetNotice): Promise<DeliveryResult> {
  await db();

  const claimed = await ReportModel.find({ fleetId: notice.fleetId, userId: { $ne: null } })
    .select('userId')
    .distinct('userId');

  const audience = budgetNoticeAudience(claimed, notice.accountId);
  if (audience.length === 0) return { emailed: 0, unaddressable: true };

  const users = await UserModel.find({ _id: { $in: audience } })
    .select('email')
    .lean();

  const budgetsUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.dossier.fledgeling.app'}/budgets`;
  let emailed = 0;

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
        // One address failing must not take the rest down. The push channel is
        // independent of this whole function and unaffected either way.
      }
    }
  }

  // Reached an account, even if every send to it failed: an account exists and
  // is addressable, which is the distinction this flag carries. A send that
  // failed is a delivery problem; `unaddressable` is a "there is nobody" fact.
  return { emailed, unaddressable: false };
}

function resend(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  return new Resend(key);
}
