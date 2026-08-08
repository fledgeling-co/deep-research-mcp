import { Schema } from 'mongoose';
import { LABEL_PROVENANCES, LEDGER_ENTRY_KINDS, LEDGER_STATES } from '@dossier/contract';

/**
 * The ledger collection — one document per run that cost, or committed to cost,
 * anything, and one per credit purchase.
 *
 * Two indexes, both load-bearing:
 *
 * - `{ fleetId, entryId }` is UNIQUE. That is what makes `record` idempotent
 *   under a retry rather than merely usually idempotent: the second insert is
 *   refused by the database, not by a prior read (CP §6.3). It is what makes a
 *   payment webhook delivered four times grant once.
 * - `{ fleetId, periodStart, at: -1, entryId: -1 }` serves both reads this
 *   feature has — the keyset page and the period summary — and its sort
 *   direction matches `MemoryLedgerStore.newestFirst` exactly. Two stores
 *   ordering ties differently would make the cursor skip a row in production
 *   and pass every test.
 *
 * `engine` is required for a run and absent for a purchase, so it cannot be
 * `required: true` at the schema level. The invariant it used to carry now
 * lives in the discriminated union at the boundary (`ledgerEntrySchema`) and in
 * `LedgerDoc`, both of which refuse a purchase carrying an engine outright.
 *
 * The enums are derived from the contract's own `as const` tuples rather than
 * retyped (CP §6.3): a state added there and not here would be silently
 * rejected at write time by a schema nobody thought to update.
 */

export const LEDGER_MODEL = 'LedgerEntry';

const chargeSchema = new Schema(
  {
    provider: { type: String, required: true },
    cents: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const engineSchema = new Schema(
  {
    kind: { type: String, required: true, enum: ['provider', 'free-panel'] },
    provider: { type: String, default: undefined },
    tier: { type: String, enum: ['fast', 'max'], default: undefined },
  },
  { _id: false },
);

const panelSchema = new Schema(
  {
    kind: { type: String, required: true, enum: ['providers', 'clis'] },
    count: { type: Number, required: true, min: 2 },
  },
  { _id: false },
);

export const ledgerSchema = new Schema(
  {
    fleetId: { type: String, required: true, index: true },
    /** The run id, or the payment id. See `LedgerDoc` for why it is not `runId`. */
    entryId: { type: String, required: true },
    kind: { type: String, required: true, enum: [...LEDGER_ENTRY_KINDS] },

    // `required: true` on both, which is the database's half of "no row is ever
    // unlabelled". The contract refuses a blank label at the boundary; this
    // refuses a missing one at rest, so a future write path that skipped the
    // DTO could not create the bare row either.
    title: { type: String, required: true, maxlength: 300 },
    summary: { type: String, required: true, maxlength: 600 },
    provenance: { type: String, required: true, enum: [...LABEL_PROVENANCES] },

    amountCents: { type: Number, required: true, min: 0 },
    state: { type: String, required: true, enum: [...LEDGER_STATES] },
    at: { type: Number, required: true },
    periodStart: { type: Number, required: true },

    engine: { type: engineSchema, default: undefined },
    panel: { type: panelSchema, default: null },
    charges: { type: [chargeSchema], default: [] },
  },
  { collection: 'ledger', versionKey: false },
);

ledgerSchema.index({ fleetId: 1, entryId: 1 }, { unique: true });
ledgerSchema.index({ fleetId: 1, periodStart: 1, at: -1, entryId: -1 });
