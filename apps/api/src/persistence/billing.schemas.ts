import { Schema } from 'mongoose';
import { ENTITLEMENT_SOURCES, PLAN_IDS } from '@dossier/contract';

/**
 * The billing collections.
 *
 * Three indexes, all load-bearing:
 *
 * - `{ source, sourceKey }` is UNIQUE on entitlements. That is what makes
 *   `upsert` idempotent under concurrent webhook retries rather than merely
 *   usually idempotent: the second insert is refused by the database, not by a
 *   prior read (CP §6.3). Both tills retry, so this is the ordinary case.
 * - `{ accountId }` and `{ fleetId }` serve the only two reads there are.
 * - `{ fleetId }` is UNIQUE on links — a fleet belongs to one account.
 *
 * The enums are derived from the contract's own `as const` tuples rather than
 * retyped (CP §6.3): a plan added there and not here would be silently rejected
 * at write time by a schema nobody thought to update — and the symptom would be
 * a customer who paid and did not get access.
 */

export const ENTITLEMENT_MODEL = 'Entitlement';
export const FLEET_LINK_MODEL = 'FleetLink';

export const entitlementSchema = new Schema(
  {
    source: { type: String, required: true, enum: [...ENTITLEMENT_SOURCES] },
    sourceKey: { type: String, required: true },
    /** Nullable, and at least one of these two is set. See `billing/ports.ts`. */
    accountId: { type: String, default: null },
    fleetId: { type: String, default: null },
    planId: { type: String, required: true, enum: [...PLAN_IDS] },
    currentPeriodEnd: { type: Number, required: true },
    graceUntil: { type: Number, default: null },
    revokedAt: { type: Number, default: null },
    cancelAtPeriodEnd: { type: Boolean, required: true, default: false },
    /** The till's own ordering clock, so a late delivery is recognisable. */
    sequence: { type: Number, required: true },
    /**
     * When an account adopted this fleet-bound record. See `billing/ports.ts` —
     * it is what makes release the exact inverse of adoption rather than an
     * inference from `{fleetId, accountId}`, which a record can carry without
     * adoption having touched it.
     */
    adoptedAt: { type: Number, default: null },
    updatedAt: { type: Number, required: true },
  },
  { versionKey: false },
);

entitlementSchema.index({ source: 1, sourceKey: 1 }, { unique: true });
entitlementSchema.index({ accountId: 1 });
entitlementSchema.index({ fleetId: 1 });

export const fleetLinkSchema = new Schema(
  {
    fleetId: { type: String, required: true },
    accountId: { type: String, required: true },
    linkedAt: { type: Number, required: true },
  },
  { versionKey: false },
);

fleetLinkSchema.index({ fleetId: 1 }, { unique: true });
// The other direction, for `fleetsForAccount`: the support console looks an
// account up and every usage-shaped collection is keyed by fleet. Without this
// that read is a collection scan on the one screen somebody is waiting on.
fleetLinkSchema.index({ accountId: 1 });
