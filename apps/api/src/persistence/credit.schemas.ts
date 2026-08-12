import { Schema } from 'mongoose';

/**
 * The credit balance collection — **one document per fleet, not per period.**
 *
 * A budget is a ceiling that resets each month; a credit balance is money that
 * was bought and stays bought until it is spent. Keying this by period, as
 * `usage` is keyed, would silently expire a balance at every month boundary —
 * the opposite of the decision recorded in `spec-DOS-credits` §8, and a
 * decision nobody would have made on purpose.
 *
 * `appliedPayments` is the idempotency ledger for grants and is indexed with
 * the fleet, because "has this payment already been applied" is asked on every
 * webhook delivery and a payment provider retries generously.
 */

export const CREDIT_MODEL = 'CreditBalance';

export const creditSchema = new Schema(
  {
    fleetId: { type: String, required: true },
    // Only ever incremented, and only by `grant`. There is no route that sets
    // it, which is what makes a balance impossible to mint without a payment.
    grantedCents: { type: Number, required: true, default: 0, min: 0 },
    settledCents: { type: Number, required: true, default: 0, min: 0 },
    committedCents: { type: Number, required: true, default: 0, min: 0 },
    openRuns: {
      type: [
        {
          _id: false,
          runId: { type: String, required: true },
          cents: { type: Number, required: true },
        },
      ],
      default: [],
    },
    appliedPayments: { type: [String], default: [] },
  },
  { collection: 'credits', versionKey: false },
);

creditSchema.index({ fleetId: 1 }, { unique: true });
creditSchema.index({ fleetId: 1, appliedPayments: 1 });

/**
 * The balances holding money right now — the credit twin of `usage`'s partial
 * index, for the same reconciliation and the same reason: index only the rows
 * that match, so the sweep reads holders rather than the collection.
 */
creditSchema.index(
  { 'openRuns.0': 1 },
  { partialFilterExpression: { 'openRuns.0': { $exists: true } } },
);
