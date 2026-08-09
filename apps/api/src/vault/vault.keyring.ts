/**
 * Where the key-encryption key comes from, and what happens when it does not.
 *
 * A port, because the KEK is the one thing in this design that ought to live
 * somewhere this process cannot fully control — a KMS, an HSM, a secrets
 * manager. `EnvVaultKeyring` reads an environment variable, which is what a
 * repo with no cloud account can actually do today; a real KMS drops in behind
 * the same three methods without the vault changing.
 *
 * **Absent KEK fails closed.** With no `DOSSIER_VAULT_KEK` the vault accepts no
 * deposits and says why. It does not fall back to a hard-coded key, to
 * plaintext, or to a development variant — BP §26 and the same reasoning
 * `PersistenceModule` applies to `MONGODB_URI` in production. A vault that
 * silently degrades is worse than no vault at all, because the disclosure keeps
 * promising protection that stopped existing and the user has no way to know.
 */

import { Injectable, Logger } from '@nestjs/common';
import { VAULT_DEK_BYTES, unb64u, unwrapDataKey, wrapDataKey } from './vault.crypto';

export const VAULT_KEYRING = Symbol('VaultKeyring');

export type WrappedDataKey = { kekId: string; wrapped: string };

export interface VaultKeyringPort {
  /**
   * Whether this deployment can hold keys at all.
   *
   * Read by the status route so the UI states the situation rather than
   * offering a deposit control that will fail — DESIGN.md §7's "unavailable
   * stays visible with the reason stated", applied to a whole capability.
   */
  readonly available: boolean;

  /**
   * Wrap a data key, returning the id it was wrapped under.
   *
   * The id comes back with the wrap rather than from a separate `activeKekId()`
   * accessor. Two calls would let a caller wrap under one key and record
   * another — which is the shape of bug that survives every test and surfaces
   * the day somebody rotates.
   */
  wrap(dataKey: Buffer): WrappedDataKey;

  /** `null` when the KEK for that id is not held, or the wrapped key is damaged. */
  unwrap(key: WrappedDataKey): Buffer | null;
}

/**
 * The KEK from the environment.
 *
 * One key, one id. Rotation is a real story and it is not this class's: the id
 * travels with every wrapped data key so a future keyring can hold several and
 * re-wrap without touching a single provider ciphertext, which is the property
 * that makes rotation cheap when somebody builds it.
 */
@Injectable()
export class EnvVaultKeyring implements VaultKeyringPort {
  private readonly logger = new Logger(EnvVaultKeyring.name);
  private readonly kek: Buffer | null;
  private readonly kekIdValue: string;

  /**
   * `null` for "no key", not `undefined`.
   *
   * A default parameter swallows an explicitly-passed `undefined`, so a caller
   * writing `new EnvVaultKeyring(undefined)` to mean "no key configured" would
   * silently get `process.env.DOSSIER_VAULT_KEK` instead. A test written that
   * way passes on a machine where the variable is unset and asserts the
   * opposite of itself on one where it is set. `null` is not the default value,
   * so it cannot be confused with absence.
   */
  constructor(raw: string | null = process.env.DOSSIER_VAULT_KEK ?? null) {
    this.kekIdValue = process.env.DOSSIER_VAULT_KEK_ID ?? 'env-1';
    this.kek = decodeKek(raw);
    if (this.kek === null) {
      // A warning rather than a boot failure. `apps/api` runs in a free-tier
      // configuration where no key is ever held — a Mac talking to a phone —
      // and refusing to start would take pairing, budgets and runs down with a
      // capability nobody in that configuration uses. What must not happen is
      // accepting a key and pretending it is protected, and that is refused.
      this.logger.warn(
        'DOSSIER_VAULT_KEK is unset or malformed — the key vault will refuse every deposit. Cloud runs can use credits, or run on a paired Mac.',
      );
    }
  }

  get available(): boolean {
    return this.kek !== null;
  }

  wrap(dataKey: Buffer): WrappedDataKey {
    if (this.kek === null) throw new VaultUnavailableError();
    return { kekId: this.kekIdValue, wrapped: wrapDataKey(dataKey, this.kek, this.kekIdValue) };
  }

  unwrap(key: WrappedDataKey): Buffer | null {
    if (this.kek === null) return null;
    // A wrap made under a different KEK id cannot be opened by this one, and
    // saying so here is what makes a rotation a visible failure rather than a
    // silent decrypt into rubbish.
    if (key.kekId !== this.kekIdValue) return null;
    return unwrapDataKey(key.wrapped, this.kek, key.kekId);
  }
}

/** Thrown only where a caller has already been told the vault is unavailable. */
export class VaultUnavailableError extends Error {
  constructor() {
    super('The key vault has no encryption key configured');
    this.name = 'VaultUnavailableError';
  }
}

/**
 * A KEK is 32 bytes, base64url.
 *
 * Anything else is treated as absent rather than padded, truncated or hashed
 * into shape. A silently-corrected key is a key nobody can reproduce, and the
 * first time it mattered would be the day a ciphertext could not be opened.
 */
function decodeKek(raw: string | null): Buffer | null {
  if (raw === null || raw.trim().length === 0) return null;
  try {
    const bytes = unb64u(raw.trim());
    return bytes.length === VAULT_DEK_BYTES ? bytes : null;
  } catch {
    return null;
  }
}
