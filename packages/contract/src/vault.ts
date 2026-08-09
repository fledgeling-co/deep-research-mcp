/**
 * The key vault: a provider key the server **can** open, so a cloud run can
 * spend the user's own provider account.
 *
 * ## Why this is not sync, and can never be
 *
 * `sync.ts` seals a key so the server holds a box it cannot open. That is the
 * correct posture for sync and the exact opposite of what execution needs: a
 * Vercel Sandbox has to make the paid call, which means something server-side
 * has to hold a key in the clear at the moment of the call.
 *
 * The two cannot both be true of one copy, so there are **two copies**:
 *
 *   - the sealed one, put there by turning sync on, which we cannot read;
 *   - the held one, put there by one explicit deposit per key, which we can.
 *
 * The held copy is never derived from the sealed one, and that is provable
 * rather than promised — the server cannot open the sealed one, so no code path
 * could do it even if someone wrote it. A key reaches this vault only by being
 * sent to `PUT /v1/vault/:provider`.
 *
 * ## What this module does NOT own
 *
 * The encryption. `apps/api/src/vault/vault.crypto.ts` holds it, because it is
 * server-only: no client mirrors it, the Mac never opens a vault box, and this
 * barrel is imported by browser bundles. This module owns the **vocabulary and
 * the disclosure** — the words every surface renders and the states every
 * surface must distinguish.
 *
 * @see docs/specs/spec-DOS-key-vault.md
 */

import { z } from 'zod';
import { PROVIDER_IDS, type KeyStorageState } from './budget';

// ── the disclosure ───────────────────────────────────────────────────────────

/**
 * Bumped whenever the disclosure's *meaning* changes.
 *
 * The deposit route requires this exact value in the body, so a client that has
 * not rendered the current disclosure cannot deposit, and a change to what we
 * are telling people refuses stale clients until they update.
 *
 * It is not a security control — a literal in a request body is trivially
 * forged. It is a record, and it is the difference between four clients each
 * remembering to show a sheet and none of them being able to skip it.
 */
export const VAULT_DISCLOSURE_VERSION = 1;

export type VaultDisclosureEntry = {
  /** The sheet's row title. */
  label: string;
  /** The sentence under it. About consequence, not mechanism. */
  detail: string;
};

/**
 * What depositing a key actually means, itemised.
 *
 * Same discipline as `SYNC_SCOPE`: the sheet renders this array rather than a
 * hand-written paragraph, so a claim cannot drift from what the code does
 * without someone editing the claim.
 *
 * The third entry is the one people would rather not write. Envelope encryption
 * defends a database dump; it does not defend a compromise of the running
 * service, because the service must be able to decrypt — that is the whole
 * purpose. There is no arrangement in which a server executes with your key and
 * also cannot read it, and saying otherwise would be the comfortable lie this
 * feature exists to avoid.
 */
export const VAULT_DISCLOSURE: readonly VaultDisclosureEntry[] = [
  {
    label: 'We can read this key',
    detail:
      'A cloud run makes the paid call with it, so it is stored in a form we can open. This is the one place a key of yours leaves your machine in a form anybody but you can use.',
  },
  {
    label: 'It is encrypted at rest, under a key held outside the database',
    detail:
      'Somebody who takes a copy of the database gets ciphertext. Somebody who takes the running service gets what the service can reach, which is your key — encryption at rest cannot change that.',
  },
  {
    label: 'It pays for cloud runs, under the budget you already set',
    detail:
      'The per-key budget still applies and a breached budget still refuses the run. Holding a key here does not raise a ceiling.',
  },
  {
    label: 'You can revoke it at any time',
    detail:
      'Revoking destroys our copy immediately. Cloud runs naming that provider are refused from that moment.',
  },
];

/**
 * The relationship between the two copies, stated in the product.
 *
 * Rendered verbatim on the vault sheet **and** beside the sync disclosure. The
 * brief asked that if holding a key for execution is incompatible with the
 * privacy claim sync makes, the product says so rather than a comment. It is,
 * and this is where it says so.
 */
export const VAULT_VS_SYNC =
  'Sync seals your keys so we cannot open them. Holding a key for cloud runs is the opposite, and it is a separate copy: we can read that one, because a cloud sandbox has to make the paid call with it. Turning sync on never puts a key here.';

/**
 * What a deletion cannot do.
 *
 * Destroying our copy does not un-leak a key that may already have leaked, and
 * a revoke screen that implies otherwise leaves someone believing they are safe.
 */
export const VAULT_REVOKE_NOTE =
  'Rotate the key at the provider too. Deleting our copy stops us using it; it cannot undo any use that already happened.';

/** The sentence a run refused for a revoked key renders. */
export const VAULT_REVOKED_REFUSAL =
  'That key was revoked, so a cloud run cannot use it. Deposit it again, or run this on a Mac that has it.';

// ── the entry ────────────────────────────────────────────────────────────────

/**
 * `revoked` is a state, not the absence of one.
 *
 * "Revoked" and "never deposited" are different facts, and collapsing them
 * would silently return the row to a first-run state — the same mistake
 * `sync-crypto.ts`'s `open()` refuses when it returns a reason rather than
 * `null`. A person who revoked a key deliberately must not be shown "no key
 * set" and left to wonder whether it worked.
 */
export const VAULT_ENTRY_STATES = ['absent', 'held', 'revoked'] as const;
export const vaultEntryStateSchema = z.enum(VAULT_ENTRY_STATES);
export type VaultEntryState = z.infer<typeof vaultEntryStateSchema>;

/**
 * One provider's position in the vault, as every client reads it.
 *
 * **There is no field here a plaintext could occupy**, which is the property
 * that makes "no read path returns key material" checkable rather than a
 * promise. `maskedKey` is a constant-width display string; the real key is only
 * ever reachable through `VaultService.release`, which no controller exposes.
 */
export const vaultEntrySchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    state: vaultEntryStateSchema,
    /** `sk-••••••••••••••••3f9a`, or null. NEVER the key. */
    maskedKey: z.string().max(64).nullable(),
    depositedAt: z.number().int().nullable(),
    revokedAt: z.number().int().nullable(),
    revokedReason: z.string().max(200).nullable(),
    /**
     * When a cloud run last read this key.
     *
     * The fact that makes the disclosure checkable by the person who accepted
     * it. "We can read this" is a claim; "a run read it at 14:02" is evidence.
     */
    lastReleasedAt: z.number().int().nullable(),
    lastReleasedRunId: z.string().max(64).nullable(),
    releaseCount: z.number().int().min(0),
  })
  .strict();
export type VaultEntry = z.infer<typeof vaultEntrySchema>;

export const vaultStatusResponseSchema = z
  .object({
    entries: z.array(vaultEntrySchema).max(32),
    /** Whether this deployment can accept a deposit at all — see `VaultKeyringPort`. */
    acceptingDeposits: z.boolean(),
    /** Why not, when it is not. Never blank while `acceptingDeposits` is false. */
    unavailableReason: z.string().max(200).nullable(),
    now: z.number().int(),
  })
  .strict();
export type VaultStatusResponse = z.infer<typeof vaultStatusResponseSchema>;

/** The stated reason a deployment with no key-encryption key refuses deposits. */
export const VAULT_UNCONFIGURED_REASON =
  'This deployment has no vault key configured, so it cannot hold provider keys. Cloud runs can use credits, or run on one of your Macs.';

// ── the one request that carries a secret ────────────────────────────────────

/**
 * Deposit a provider key.
 *
 * **This is the only schema in `@dossier/contract` with a field a secret can
 * occupy, and that is deliberate.** `setProviderKeyRequestSchema` has none and
 * keeps none; sealed secrets travel as ciphertext. Concentrating the one
 * plaintext path in one named schema means the reviewer looking for "where can
 * a key be sent" has exactly one answer.
 *
 * `acknowledgedDisclosure` is a literal of the current version, so a client
 * that has not rendered the current disclosure cannot deposit. That is the
 * brief's "explicit, disclosed action" made a property of the wire rather than
 * a habit four clients each have to keep.
 */
export const depositKeyRequestSchema = z
  .object({
    /**
     * The provider key, in the clear.
     *
     * Bounded, like every user-controlled string (CP §1). 400 is comfortably
     * above every provider's key length and far below a payload worth storing
     * by accident.
     */
    key: z.string().min(8).max(400),
    acknowledgedDisclosure: z.literal(VAULT_DISCLOSURE_VERSION),
  })
  .strict();
export type DepositKeyRequest = z.infer<typeof depositKeyRequestSchema>;

export const revokeKeyRequestSchema = z
  .object({ reason: z.string().max(200).optional() })
  .strict();
export type RevokeKeyRequest = z.infer<typeof revokeKeyRequestSchema>;

/** The reason recorded when a person revokes a key themselves. */
export const VAULT_REVOKED_BY_OWNER = 'Revoked from your account';

// ── precedence ───────────────────────────────────────────────────────────────

/**
 * Where a key ranks when it is in more than one place at once.
 *
 * A key can sit in a Mac's Keychain, sealed in the sync envelope, and in the
 * vault, all three at the same time. `keyStorageState` is one enum, so it
 * answers one question, and the question it answers is **the most consequential
 * place money can be spent from**.
 *
 * `held-in-cloud` outranks `synced` because it is the state that changes what
 * can happen to the user's money while they are not present. Showing the weaker
 * fact when the stronger one is true is the mislabel `DOS-cloud-sync`'s D2
 * exists to prevent, inverted — there the risk was calling a sealed key
 * available to the cloud; here it is calling an available key sealed.
 *
 * The ranking is not a claim that the other copies do not exist. `keyStateDetail`
 * names them.
 */
const KEY_STATE_RANK: Record<KeyStorageState, number> = {
  absent: 0,
  'held-locally': 1,
  synced: 2,
  'held-in-cloud': 3,
};

export function strongestKeyState(...states: KeyStorageState[]): KeyStorageState {
  let best: KeyStorageState = 'absent';
  for (const state of states) {
    if (KEY_STATE_RANK[state] > KEY_STATE_RANK[best]) best = state;
  }
  return best;
}
