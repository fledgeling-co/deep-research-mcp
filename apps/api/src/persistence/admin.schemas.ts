import { Schema } from 'mongoose';
import { ADMIN_AUDIT_ACTIONS, ADMIN_SUBJECT_KINDS, ADMIN_SUSPENSION_SNAPSHOTS } from '@dossier/contract';

/**
 * The admin collections.
 *
 * Three indexes, all load-bearing:
 *
 * - `{ subjectKind, subjectId }` is UNIQUE on suspensions. That is what makes
 *   `suspend` idempotent rather than merely usually idempotent: a second insert
 *   is refused by the database, not by a prior read (CP §6.3). Two admins
 *   acting on one abuse report at the same time is the ordinary case here, not
 *   an exotic one.
 * - `{ at: -1 }` on audit serves the global feed.
 * - `{ subjectKind, subjectId, at: -1 }` on audit serves the per-subject
 *   timeline. BP §12 asks for both.
 *
 * The enums come from the contract's own `as const` tuples rather than being
 * retyped (CP §6.3). An action added there and not here would be silently
 * rejected at write time by a schema nobody thought to update — and the symptom
 * would be a privileged action that happened and was not recorded, which is the
 * one failure this collection exists to prevent.
 */

export const SUSPENSION_MODEL = 'Suspension';
export const ADMIN_AUDIT_MODEL = 'AdminAudit';

export const suspensionSchema = new Schema(
  {
    subjectKind: { type: String, required: true, enum: [...ADMIN_SUBJECT_KINDS] },
    subjectId: { type: String, required: true },
    suspendedAt: { type: Number, required: true },
    reason: { type: String, required: true },
    /** The acting admin's email. Required — an anonymous hold is not one. */
    actor: { type: String, required: true },
  },
  { versionKey: false },
);

suspensionSchema.index({ subjectKind: 1, subjectId: 1 }, { unique: true });
suspensionSchema.index({ suspendedAt: -1 });

export const adminAuditSchema = new Schema(
  {
    id: { type: String, required: true },
    at: { type: Number, required: true },
    actor: { type: String, required: true },
    action: { type: String, required: true, enum: [...ADMIN_AUDIT_ACTIONS] },
    subjectKind: { type: String, required: true, enum: [...ADMIN_SUBJECT_KINDS] },
    subjectId: { type: String, required: true },
    reason: { type: String, default: null },
    before: { type: String, default: null, enum: [...ADMIN_SUSPENSION_SNAPSHOTS, null] },
    after: { type: String, default: null, enum: [...ADMIN_SUSPENSION_SNAPSHOTS, null] },
  },
  { versionKey: false },
);

adminAuditSchema.index({ id: 1 }, { unique: true });
adminAuditSchema.index({ at: -1 });
adminAuditSchema.index({ subjectKind: 1, subjectId: 1, at: -1 });
