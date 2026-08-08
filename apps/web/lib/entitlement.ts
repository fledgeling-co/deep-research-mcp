import 'server-only';
import {
  purchaseOffer,
  reconcile,
  statusChip,
  type EntitlementRecord,
  type PurchaseOffer,
  type Reconciliation,
  type StatusChip,
} from '@dossier/contract';
import { db } from './db';
import { EntitlementModel } from './models';

/**
 * What this account is entitled to — read from the collection `apps/api` writes.
 *
 * Read-only, deliberately. Every entitlement in the system is created by a
 * webhook, and both webhooks land on `apps/api`; a second writer here would be
 * two services racing one collection, which is the shape CP §6.3 is about.
 *
 * The DECISIONS are the contract's, not this file's. Which record wins when both
 * tills are live, whether grace entitles, and whether a pricing surface may show
 * a Subscribe button are all answered by the same functions `apps/api` calls, so
 * the web and the API cannot disagree about who has paid.
 */

export type EntitlementView = {
  reconciliation: Reconciliation;
  offer: PurchaseOffer;
  chip: StatusChip;
};

function toRecord(doc: {
  source: string;
  sourceKey: string;
  planId: string;
  currentPeriodEnd: number;
  graceUntil: number | null;
  revokedAt: number | null;
  cancelAtPeriodEnd: boolean;
}): EntitlementRecord {
  // The schema's enums are the contract's own tuples, so these narrowings are
  // reading a closed set the database already enforced rather than asserting
  // over untrusted input.
  return {
    source: doc.source as EntitlementRecord['source'],
    sourceKey: doc.sourceKey,
    planId: doc.planId as EntitlementRecord['planId'],
    currentPeriodEnd: doc.currentPeriodEnd,
    graceUntil: doc.graceUntil,
    revokedAt: doc.revokedAt,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
  };
}

export async function entitlementFor(accountId: string, now = Date.now()): Promise<EntitlementView> {
  await db();
  const docs = await EntitlementModel.find({ accountId })
    .lean<
      {
        source: string;
        sourceKey: string;
        planId: string;
        currentPeriodEnd: number;
        graceUntil: number | null;
        revokedAt: number | null;
        cancelAtPeriodEnd: boolean;
      }[]
    >()
    .exec();

  return viewOf(docs.map(toRecord), now);
}

/** Pure, and exported so the page's states are testable without a database. */
export function viewOf(records: EntitlementRecord[], now: number): EntitlementView {
  const reconciliation = reconcile(records, now);
  return {
    reconciliation,
    // The web till, always. A browser cannot buy through StoreKit, so a web page
    // that priced at the App Store figures would be quoting a price nobody on
    // this surface can pay.
    offer: purchaseOffer(reconciliation, 'web'),
    chip: statusChip(reconciliation.entitlement),
  };
}
