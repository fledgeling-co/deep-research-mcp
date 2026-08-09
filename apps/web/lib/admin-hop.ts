import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Types } from 'mongoose';
import { db } from './db';
import { ReportModel, UserModel } from './models';

/**
 * The one thing the support console needs from this app: an email.
 *
 * `apps/web` owns the account directory. `apps/api` owns entitlements, budgets,
 * the ledger, credits and devices, and it has no email column by design — an
 * API that kept its own copy would be the second account table this repo has
 * already learned not to build (ORCHESTRATOR.md § ARBITRATION). So the console
 * resolves an email here and asks the API about everything else.
 *
 * **A fourth secret, and again not one of the three that exist** (BP §9.5).
 * `INTERNAL_NOTIFY_SECRET` sends email api → web; `INTERNAL_BILLING_SECRET`
 * mints entitlements web → api; `ADMIN_API_SECRET` suspends accounts
 * admin → api. This one, `ADMIN_WEB_SECRET`, reads the account directory
 * admin → web. Sharing one between admin → api and admin → web would mean a
 * compromise of this process could suspend accounts, and these are separate
 * deployables.
 */

export function verifyAdminSignature(rawBody: string, signature: string): boolean {
  const secret = process.env.ADMIN_WEB_SECRET;
  if (secret === undefined || secret.length === 0) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  // Length first, then constant-time — `timingSafeEqual` throws on a mismatch,
  // which would turn a 401 into a 500 for anyone sending a short signature.
  if (expected.length !== signature.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export type AdminAccountLookup =
  | { found: false }
  | {
      found: true;
      accountId: string;
      email: string;
      createdAt: number;
      /** Devices whose anonymous reports this account has claimed. */
      claimedDeviceIds: string[];
      reportCount: number;
    };

/**
 * Resolve an email to the account the console will then ask the API about.
 *
 * **Projected explicitly, never a raw `UserDoc`** (CP §1). The projection is
 * what keeps a field this read has no business returning out of it by
 * construction, rather than by a schema option nobody re-checks — which is why
 * it survives `pushTokens` being deleted from the model entirely
 * (DOS-push-transport §2): the rule was never about that one field.
 *
 * `found: false` for an unknown address, with no distinction between "no such
 * account" and "typo". There is nothing to protect against enumeration here —
 * the caller is already an authenticated admin — but there is also nothing to
 * gain from a second code path.
 */
export async function lookupAccountByEmail(email: string): Promise<AdminAccountLookup> {
  await db();
  const normalized = email.trim().toLowerCase();
  const user = await UserModel.findOne({ email: normalized })
    .select('_id email claimedDeviceIds createdAt')
    .lean<{ _id: Types.ObjectId; email: string; claimedDeviceIds?: string[]; createdAt?: Date }>();
  if (user === null) return { found: false };

  const accountId = String(user._id);
  const reportCount = await ReportModel.countDocuments({ userId: user._id });

  return {
    found: true,
    accountId,
    email: user.email,
    createdAt: user.createdAt?.getTime() ?? 0,
    claimedDeviceIds: user.claimedDeviceIds ?? [],
    reportCount,
  };
}
