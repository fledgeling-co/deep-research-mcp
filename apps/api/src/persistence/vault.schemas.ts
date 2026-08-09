import { Schema } from 'mongoose';

/**
 * The held-key collection.
 *
 * **This is the only collection in the product that stores something the server
 * can turn back into a provider key**, and the schema says so where somebody
 * reading the database layer will find it. What is stored is ciphertext plus a
 * data key wrapped under a key-encryption key held outside this database
 * (`DOSSIER_VAULT_KEK`), so a dump of this collection opens nothing on its own.
 *
 * Contrast `sync.schemas.ts`, whose boxes cannot be opened by anyone here at
 * all. Both are correct; they are for different jobs, and the difference is
 * disclosed to the user rather than only recorded here.
 *
 * `sealed` is `Mixed` for the reason the sync envelope is: its shape is owned
 * by `vault.crypto.ts` and restating it here would be a second, weaker copy.
 */
export const VAULT_MODEL = 'VaultKey';

export const vaultSchema = new Schema(
  {
    fleetId: { type: String, required: true },
    provider: { type: String, required: true },
    // Mirrors `VaultDoc['state']` as an enum rather than a bare String, per
    // CP §6.3: a jointly-read closed set that is a free-form string in the
    // schema is where the two representations drift.
    state: { type: String, required: true, enum: ['held', 'revoked'] },
    // Null on a revoked document, which is the whole of what revocation does.
    sealed: { type: Schema.Types.Mixed, required: false, default: null },
    wrappedDek: { type: String, required: false, default: null },
    kekId: { type: String, required: false, default: null },
    maskedKey: { type: String, required: true },
    depositedAt: { type: Number, required: true },
    revokedAt: { type: Number, required: false, default: null },
    revokedReason: { type: String, required: false, default: null },
    lastReleasedAt: { type: Number, required: false, default: null },
    lastReleasedRunId: { type: String, required: false, default: null },
    releaseCount: { type: Number, required: true, default: 0 },
  },
  { collection: 'vault_keys', versionKey: false },
);

// One held key per provider per fleet, enforced by the database rather than by
// every upsert happening to use the same filter.
vaultSchema.index({ fleetId: 1, provider: 1 }, { unique: true });
