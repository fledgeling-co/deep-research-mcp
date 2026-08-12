import { SELECTABLE_BUDGET_PERIODS } from '@dossier/contract';
import { Schema } from 'mongoose';

/**
 * The budget and usage collections.
 *
 * Two indexes are load-bearing:
 *
 * - `{ fleetId, provider }` on budgets is unique, so the upsert that sets a
 *   limit resolves against exactly one document.
 * - `{ fleetId, provider, periodStart }` on usage is unique, which is what makes
 *   a period rollover an INSERT rather than a reset. Last month's ledger
 *   survives untouched — `DOS-ledger` reads it, and "the position reset but the
 *   history did not" becomes true by construction rather than by a careful
 *   update.
 *
 * Note what is absent from `budgets`: any field a provider key could occupy.
 * The collection holds a ceiling, a period and a masked display string. A
 * database leak here yields someone's spending limits, not their keys.
 */

export const BUDGET_MODEL = 'Budget';
export const USAGE_MODEL = 'Usage';

export const budgetSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    provider: { type: String, required: true },
    limitCents: { type: Number, required: true, min: 0 },
    period: {
      type: String,
      required: true,
      default: 'calendar-month',
      /**
       * The SELECTABLE set, not the decode vocabulary — and the difference is
       * the whole point of this line.
       *
       * Every read path calls `periodWindow(doc.period, …)` on **stored** data
       * (`budgets.service.ts:100,266,340,446`, `admin.service.ts:480`), and
       * `periodWindow` throws for any period it cannot label. So the throw's
       * reachability set is the database, not just the request body: one
       * document carrying `rolling-30d` makes every subsequent read of the
       * whole board answer 500, for every provider at once. That shipped once
       * already, and closing the HTTP write door alone left this layer able to
       * reintroduce it — a migration or a partially-rolled-out writer needs no
       * request to put a value here.
       *
       * Constraining it here means bad data is refused where it is written,
       * with a field name and a document, rather than surfacing as a 500 on an
       * unrelated read. `spec-DOS-budget-period-picker` §5.
       */
      enum: [...SELECTABLE_BUDGET_PERIODS],
    },
    warnThreshold: { type: Number, required: true, default: 0.8 },
    keyState: { type: String, required: true, default: 'absent' },
    maskedKey: { type: String, default: null },
    updatedAt: { type: Number, required: true },
  },
  { collection: 'budgets', versionKey: false },
);

budgetSchema.index({ fleetId: 1, provider: 1 }, { unique: true });

export const usageSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    provider: { type: String, required: true },
    periodStart: { type: Number, required: true },
    settledCents: { type: Number, required: true, default: 0, min: 0 },
    committedCents: { type: Number, required: true, default: 0, min: 0 },
    openRuns: {
      type: [{ _id: false, runId: { type: String, required: true }, cents: { type: Number, required: true } }],
      default: [],
    },
    warnedAt: { type: Number, default: null },
    breachedAt: { type: Number, default: null },
  },
  { collection: 'usage', versionKey: false },
);

usageSchema.index({ fleetId: 1, provider: 1, periodStart: 1 }, { unique: true });

/**
 * The rows that are holding money right now.
 *
 * Partial rather than plain: the reconciliation in `DOS-stranded-reservations`
 * asks "which rows still hold an open reservation", and almost no row does once
 * its runs have settled. A partial index indexes only the ones that match, so it
 * stays small however large the collection gets, and the scan reads the holding
 * rows instead of the collection (CP §6.14).
 */
usageSchema.index(
  { 'openRuns.0': 1 },
  { partialFilterExpression: { 'openRuns.0': { $exists: true } } },
);
