import { Schema } from 'mongoose';
import { VAULT_RELEASE_OUTCOMES } from '@dossier/contract';

/**
 * The vault release log.
 *
 * Every row records that something read — or tried to read — a provider key.
 * The collection beside it, `vault_keys`, is the only one in the product that
 * stores something the server can turn back into a key; this one is the record
 * of every time it did.
 *
 * **No unique index and no TTL index**, both deliberately:
 *
 * - *Unique on what?* Two identical releases a millisecond apart are two real
 *   events. A uniqueness constraint here would silently drop the second, which
 *   is the one shape of data loss an append-only log must not have.
 * - *No TTL*, because a TTL index is a delete path that
 *   `VaultReleaseLogStore` deliberately does not expose — installed in the
 *   database, where no test asserting the port cannot delete would ever see it.
 *   Retention is stated in `docs/decisions/DR-0004-vault-release-log-retention.md`.
 *
 * The one index is the read the console makes: one key's rows, newest first.
 */
export const VAULT_RELEASE_LOG_MODEL = 'VaultReleaseLog';

export const vaultReleaseLogSchema = new Schema(
  {
    id: { type: String, required: true },
    at: { type: Number, required: true },
    fleetId: { type: String, required: true },
    provider: { type: String, required: true },
    runId: { type: String, required: true },
    executor: { type: String, required: true },
    // Derived from the contract's own constant rather than restated, per
    // CP §6.3: a jointly-read closed set spelled twice is a set that drifts.
    outcome: { type: String, required: true, enum: [...VAULT_RELEASE_OUTCOMES] },
  },
  { collection: 'vault_release_log', versionKey: false },
);

vaultReleaseLogSchema.index({ fleetId: 1, provider: 1, at: -1 });
