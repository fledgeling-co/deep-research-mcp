import { Schema } from 'mongoose';

/**
 * The fleet settings envelope collection.
 *
 * `envelope` is `Schema.Types.Mixed` because its shape is owned by
 * `syncEnvelopeSchema` in `@dossier/contract` and validated by it at the
 * controller. Restating the shape here would be a second, weaker copy of a
 * schema whose STRICTNESS is the security property — and a Mongoose schema that
 * drifted looser than the Zod one would be the place a plaintext could land.
 *
 * Note what has no field here, and cannot: a plaintext secret. The envelope's
 * `keys` map holds `SealedSecret` values — ciphertext, a nonce and KDF
 * parameters — and the server has no way to open one. A database leak yields
 * boxes whose passphrase never left the user's machine.
 */
export const SYNC_MODEL = 'SyncEnvelope';

export const syncSchema = new Schema(
  {
    fleetId: { type: String, required: true },
    envelope: { type: Schema.Types.Mixed, required: true },
    updatedAt: { type: Number, required: true },
  },
  { collection: 'sync_envelopes', versionKey: false },
);

// One envelope per fleet, enforced by the database rather than by the upsert
// happening to use the same filter everywhere.
syncSchema.index({ fleetId: 1 }, { unique: true });
