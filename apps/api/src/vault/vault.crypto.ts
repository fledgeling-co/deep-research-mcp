/**
 * Sealing a provider key so the **server can open it**, which is the whole
 * point and the exact opposite of `packages/contract/src/sync-crypto.ts`.
 *
 * Read those two files together. Sync derives its key from a passphrase that
 * never leaves the user's Mac, so the server holds a box it cannot open. A
 * cloud run needs the opposite: something server-side has to hold the key in
 * the clear at the instant it makes the paid call. The two cannot both be true
 * of one copy, so there are two copies, and this file is the one we can read.
 *
 * ## Why this is not in `@dossier/contract`
 *
 * Nothing mirrors it. The Mac never opens a vault box — it has its own Keychain
 * — and no client does either, so there is no cross-language fixture to pin and
 * no reason to put `node:crypto` anywhere near a barrel that browser bundles
 * import. `sync-crypto.ts` lives in the contract because both sides run it;
 * this runs in one place.
 *
 * ## Envelope, and what it actually buys
 *
 * A per-fleet **data key** seals the provider keys. The data key is itself
 * wrapped under a **key-encryption key** held outside the database
 * (`vault.keyring.ts`). So:
 *
 * - somebody who takes a copy of the database gets ciphertext and a wrapped
 *   data key, and neither opens without the KEK;
 * - somebody who takes the running service gets what the service can reach,
 *   which is the keys.
 *
 * The second sentence is not a gap to be closed later. A server that can
 * execute with your key can read your key; there is no arrangement in which
 * both are true. `VAULT_DISCLOSURE` says so to the user in those words, which
 * is the only honest place to put it.
 *
 * ## Why the context is bound into the tag
 *
 * `fleetId` and `provider` are the row's identity, not secrets. Binding them
 * into the AEAD's additional data means a ciphertext **moved between rows** —
 * fleet A's box written into fleet B's row, by a compromised operator or a bad
 * migration — fails to open rather than succeeding. Without it, B's cloud runs
 * would spend A's provider account under B's budget, and every layer above
 * would report success.
 *
 * `kekId` is bound for the reason `sync-crypto.ts` binds its iteration count:
 * a parameter that travels in the clear beside the box is a parameter an
 * attacker can rewrite, and a rewrite that changes which key is used must fail
 * loudly rather than quietly.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Bumped only for a change that existing ciphertext cannot survive. */
export const VAULT_SEAL_VERSION = 1;

export const VAULT_DEK_BYTES = 32; // AES-256
export const VAULT_NONCE_BYTES = 12; // GCM
const TAG_BYTES = 16;

export const b64u = (bytes: Buffer): string => bytes.toString('base64url');
export const unb64u = (text: string): Buffer => Buffer.from(text, 'base64url');

/**
 * The row's identity, bound into every tag.
 *
 * A named type rather than three loose strings, because the ONE thing that
 * must never happen here is a caller passing the arguments in a different
 * order at the seal site and the open site.
 */
export type VaultContext = {
  kekId: string;
  fleetId: string;
  provider: string;
};

export type VaultSealed = {
  v: number;
  /** base64url, 12 bytes, fresh per write. */
  nonce: string;
  /** base64url ciphertext with the GCM tag appended. */
  box: string;
};

export function newDataKey(): Buffer {
  return randomBytes(VAULT_DEK_BYTES);
}

/**
 * The additional authenticated data, in a fixed order.
 *
 * Not a function of the plaintext and not a secret — it is what the ciphertext
 * is *for*, made unforgeable.
 */
export function vaultAad(context: VaultContext): Buffer {
  return Buffer.from(
    `${VAULT_SEAL_VERSION}|${context.kekId}|${context.fleetId}|${context.provider}`,
    'utf8',
  );
}

export type VaultSealOptions = {
  /** Injectable so a test is reproducible. Never supplied by the service. */
  nonce?: Buffer;
};

export function sealForVault(
  plaintext: string,
  dataKey: Buffer,
  context: VaultContext,
  options: VaultSealOptions = {},
): VaultSealed {
  if (dataKey.length !== VAULT_DEK_BYTES) throw new Error('A vault data key must be 32 bytes');
  const nonce = options.nonce ?? randomBytes(VAULT_NONCE_BYTES);
  if (nonce.length !== VAULT_NONCE_BYTES) throw new Error('A vault nonce must be 12 bytes');

  const cipher = createCipheriv('aes-256-gcm', dataKey, nonce);
  cipher.setAAD(vaultAad(context));
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);

  return {
    v: VAULT_SEAL_VERSION,
    nonce: b64u(nonce),
    // Tag appended rather than carried separately, matching `sync-crypto.ts`:
    // one field cannot be reassembled in the wrong order.
    box: b64u(Buffer.concat([body, cipher.getAuthTag()])),
  };
}

export type VaultOpenResult =
  | { ok: true; plaintext: string }
  | { ok: false; reason: 'bad-key-or-tampered' };

/**
 * Open a vault box, or say it could not be opened.
 *
 * A union rather than a throw-or-null, for the reason `sync-crypto.ts` gives:
 * `null` invites a caller to treat "could not open" as "no key set", and those
 * are different facts — the second silently re-enters a first-run state.
 *
 * **One reason, not several.** A wrong data key, a tampered box and a box that
 * belongs to another row are indistinguishable to GCM, which verifies one tag
 * and reports one failure. Declaring a `wrong-context` reason would put a value
 * on this union that nothing could ever produce — the shape of defect this
 * whole item exists to close.
 */
export function openFromVault(
  sealed: VaultSealed,
  dataKey: Buffer,
  context: VaultContext,
): VaultOpenResult {
  if (dataKey.length !== VAULT_DEK_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };
  if (sealed.v !== VAULT_SEAL_VERSION) return { ok: false, reason: 'bad-key-or-tampered' };

  const combined = unb64u(sealed.box);
  // `<`, not `<=`: a box of exactly the tag length is a valid empty ciphertext
  // with a full tag. `sync-crypto.ts` shipped that off-by-one and it blamed the
  // user's passphrase for a length check.
  if (combined.length < TAG_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };

  const nonce = unb64u(sealed.nonce);
  if (nonce.length !== VAULT_NONCE_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };

  const body = combined.subarray(0, combined.length - TAG_BYTES);
  const tag = combined.subarray(combined.length - TAG_BYTES);

  try {
    const decipher = createDecipheriv('aes-256-gcm', dataKey, nonce);
    decipher.setAAD(vaultAad(context));
    decipher.setAuthTag(tag);
    // Nothing partial is ever returned: `final()` is what verifies the tag, so
    // the plaintext is only assembled after it has passed.
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    return { ok: true, plaintext: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'bad-key-or-tampered' };
  }
}

// ── wrapping the data key ────────────────────────────────────────────────────

/**
 * Wrap a data key under a key-encryption key.
 *
 * Its own AEAD rather than a raw XOR or a bare AES block, so a wrapped key that
 * has been altered fails to unwrap instead of yielding 32 bytes of nonsense
 * that would then be used to "decrypt" a provider key into rubbish.
 */
export function wrapDataKey(dataKey: Buffer, kek: Buffer, kekId: string): string {
  if (dataKey.length !== VAULT_DEK_BYTES) throw new Error('A vault data key must be 32 bytes');
  if (kek.length !== VAULT_DEK_BYTES) throw new Error('A vault KEK must be 32 bytes');
  const nonce = randomBytes(VAULT_NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', kek, nonce);
  cipher.setAAD(Buffer.from(`${VAULT_SEAL_VERSION}|${kekId}`, 'utf8'));
  const body = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return b64u(Buffer.concat([nonce, body, cipher.getAuthTag()]));
}

export function unwrapDataKey(wrapped: string, kek: Buffer, kekId: string): Buffer | null {
  if (kek.length !== VAULT_DEK_BYTES) return null;
  const raw = unb64u(wrapped);
  if (raw.length < VAULT_NONCE_BYTES + TAG_BYTES) return null;

  const nonce = raw.subarray(0, VAULT_NONCE_BYTES);
  const body = raw.subarray(VAULT_NONCE_BYTES, raw.length - TAG_BYTES);
  const tag = raw.subarray(raw.length - TAG_BYTES);

  try {
    const decipher = createDecipheriv('aes-256-gcm', kek, nonce);
    decipher.setAAD(Buffer.from(`${VAULT_SEAL_VERSION}|${kekId}`, 'utf8'));
    decipher.setAuthTag(tag);
    const key = Buffer.concat([decipher.update(body), decipher.final()]);
    return key.length === VAULT_DEK_BYTES ? key : null;
  } catch {
    return null;
  }
}
