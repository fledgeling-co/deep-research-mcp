/**
 * Sealing a provider key so the server holds a box it cannot open.
 *
 * ## Why the key is not derived from the account
 *
 * Sign-in is an emailed one-time code (`apps/web/lib/auth-server.ts`). Anyone
 * who controls the mailbox can obtain a session. If the sealing key came from
 * the account, the session or anything the server can mint, an email compromise
 * would yield four plaintext provider keys — which are money.
 *
 * So the key comes from a **sync passphrase** the user sets when enabling sync,
 * and the server never sees it or anything derived from it. What the server
 * stores is a nonce, a salt, an iteration count and ciphertext.
 *
 * The cost is stated to the user before they commit, on the sheet, in
 * `SYNC_PASSPHRASE_WARNING`: a forgotten passphrase is not recoverable. That is
 * the correct trade for key material, and a server-recoverable escrow is
 * precisely the thing the passphrase exists to avoid.
 *
 * ## Why the parameters are bound into the tag
 *
 * `iterations` and `salt` travel in the clear beside the box, because a second
 * Mac needs them to derive the same key. That makes them attacker-reachable if
 * the server is hostile or compromised: hand the client back an envelope
 * claiming `iterations: 1` and it would derive a key anyone could brute-force,
 * having noticed nothing.
 *
 * They are therefore the AEAD's additional authenticated data. A rewritten
 * parameter changes the AAD, the tag no longer verifies, and `open` fails
 * instead of succeeding weakly. This is the difference between a downgrade
 * being detected and being invisible.
 *
 * The Swift mirror is `packages/dossier-kit/Sources/DossierKit/SyncSeal.swift`,
 * and both sides read `sync.fixtures.json` so they are pinned to each other
 * rather than each to itself (CP §6.10).
 */

import {
  createCipheriv,
  createDecipheriv,
  pbkdf2Sync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  SEALED_KDF,
  SEALED_KDF_ITERATIONS,
  SEALED_NONCE_BYTES,
  SEALED_SALT_BYTES,
  SEALED_SECRET_VERSION,
  type SealedSecret,
} from './sync';

const KEY_BYTES = 32; // AES-256
const TAG_BYTES = 16; // GCM

/** base64url without padding, matching `Buffer`'s own `base64url` encoding. */
export const b64u = (bytes: Buffer): string => bytes.toString('base64url');
export const unb64u = (text: string): Buffer => Buffer.from(text, 'base64url');

export function newSalt(): string {
  return b64u(randomBytes(SEALED_SALT_BYTES));
}

/**
 * Passphrase + salt -> the 32-byte AES key.
 *
 * Exported so a caller derives ONCE and seals four keys with the result. 600k
 * PBKDF2 iterations is ~0.4s of CPU; doing it per provider would make enabling
 * sync feel broken, and re-deriving per write would do it on every settings
 * change.
 */
export function deriveKey(passphrase: string, saltB64u: string, iterations = SEALED_KDF_ITERATIONS): Buffer {
  if (passphrase.length === 0) throw new Error('A sync passphrase is required');
  return pbkdf2Sync(
    Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
    unb64u(saltB64u),
    iterations,
    KEY_BYTES,
    'sha256',
  );
}

/**
 * The additional authenticated data: every parameter a hostile server could
 * rewrite, in a fixed order, as UTF-8.
 *
 * Byte-identical in `SyncSeal.swift`. If the two ever disagree the fixture test
 * fails on both sides, which is the point of there being a fixture.
 */
export function sealAad(secret: Pick<SealedSecret, 'v' | 'kdf' | 'iterations' | 'salt'>): Buffer {
  return Buffer.from(`${secret.v}|${secret.kdf}|${secret.iterations}|${secret.salt}`, 'utf8');
}

export type SealOptions = {
  /** Injectable so the fixture is reproducible. Never supplied by the app. */
  nonce?: Buffer;
  iterations?: number;
};

/**
 * Seal a plaintext secret. The return type has no plaintext field, so the
 * caller cannot accidentally keep one alongside the box.
 */
export function seal(
  plaintext: string,
  key: Buffer,
  saltB64u: string,
  options: SealOptions = {},
): SealedSecret {
  if (key.length !== KEY_BYTES) throw new Error('A sealing key must be 32 bytes');
  const nonce = options.nonce ?? randomBytes(SEALED_NONCE_BYTES);
  if (nonce.length !== SEALED_NONCE_BYTES) throw new Error('A nonce must be 12 bytes');

  const header = {
    v: SEALED_SECRET_VERSION,
    kdf: SEALED_KDF,
    iterations: options.iterations ?? SEALED_KDF_ITERATIONS,
    salt: saltB64u,
  } as const;

  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(sealAad(header));
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);

  return {
    ...header,
    nonce: b64u(nonce),
    // Tag appended rather than carried separately: one field cannot be
    // reassembled in the wrong order, and it matches how CryptoKit's
    // `AES.GCM.SealedBox.combined` lays a box out.
    box: b64u(Buffer.concat([body, cipher.getAuthTag()])),
  };
}

export type OpenResult = { ok: true; plaintext: string } | { ok: false; reason: 'bad-key-or-tampered' };

/**
 * Open a sealed secret, or say it could not be opened.
 *
 * A union rather than a throw-or-null: a wrong passphrase and a tampered box are
 * indistinguishable by design — GCM cannot tell you which — and a `null` would
 * invite a caller to treat "could not open" as "no key set". Those are different
 * facts and the second one silently re-enters a first-run state.
 *
 * **Nothing partial is ever returned.** `decipher.final()` is what verifies the
 * tag, so the plaintext is only built after it has passed.
 */
export function open(secret: SealedSecret, key: Buffer): OpenResult {
  if (key.length !== KEY_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };

  const combined = unb64u(secret.box);
  // `<`, not `<=`. A box of EXACTLY the tag length is a valid empty ciphertext
  // with a full tag, and `<=` reported it as tampered — an off-by-one that
  // would make a legitimately-empty secret permanently unopenable while
  // blaming the user's passphrase for it.
  if (combined.length < TAG_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };

  const body = combined.subarray(0, combined.length - TAG_BYTES);
  const tag = combined.subarray(combined.length - TAG_BYTES);
  const nonce = unb64u(secret.nonce);
  if (nonce.length !== SEALED_NONCE_BYTES) return { ok: false, reason: 'bad-key-or-tampered' };

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(sealAad(secret));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    return { ok: true, plaintext: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'bad-key-or-tampered' };
  }
}

/**
 * Constant-time comparison, for the one place a caller wants to know whether
 * two sealed boxes hold the same secret without opening either.
 *
 * Length is compared first because `timingSafeEqual` throws on a mismatch
 * (CP §4 A02).
 */
export function sameBox(a: SealedSecret, b: SealedSecret): boolean {
  const left = unb64u(a.box);
  const right = unb64u(b.box);
  return left.length === right.length && timingSafeEqual(left, right);
}
