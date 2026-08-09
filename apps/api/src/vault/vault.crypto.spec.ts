import { randomBytes } from 'node:crypto';
import { EnvVaultKeyring, VaultUnavailableError } from './vault.keyring';
import {
  VAULT_DEK_BYTES,
  b64u,
  newDataKey,
  openFromVault,
  sealForVault,
  unwrapDataKey,
  wrapDataKey,
  type VaultContext,
} from './vault.crypto';

const context: VaultContext = { kekId: 'env-1', fleetId: 'fleet_a', provider: 'gemini' };
const KEY = 'AIzaSyPretendThisIsARealGeminiKey';

describe('sealing a key the server can open', () => {
  it('round-trips', () => {
    const dek = newDataKey();
    const sealed = sealForVault(KEY, dek, context);
    const opened = openFromVault(sealed, dek, context);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('unreachable');
    expect(opened.plaintext).toBe(KEY);
  });

  it('never carries the plaintext in the sealed shape', () => {
    const sealed = sealForVault(KEY, newDataKey(), context);
    expect(Object.keys(sealed).sort()).toEqual(['box', 'nonce', 'v']);
    expect(JSON.stringify(sealed)).not.toContain(KEY);
    expect(JSON.stringify(sealed)).not.toContain('AIzaSy');
  });

  it('uses a fresh nonce per write, so two seals of one key differ', () => {
    const dek = newDataKey();
    const a = sealForVault(KEY, dek, context);
    const b = sealForVault(KEY, dek, context);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.box).not.toBe(b.box);
  });

  it('opens an empty secret rather than blaming a length check', () => {
    // `sync-crypto.ts` shipped this off-by-one: a box of exactly the tag length
    // is a valid empty ciphertext, and `<=` reported it as tampered.
    const dek = newDataKey();
    const opened = openFromVault(sealForVault('', dek, context), dek, context);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('unreachable');
    expect(opened.plaintext).toBe('');
  });
});

describe('the context is bound into the tag', () => {
  const dek = newDataKey();
  const sealed = sealForVault(KEY, dek, context);

  it('NEGATIVE CONTROL: the opener can succeed', () => {
    // Every case below asserts a failure. Without this line they would all pass
    // against an `openFromVault` that returned `ok: false` unconditionally.
    expect(openFromVault(sealed, dek, context).ok).toBe(true);
  });

  it('refuses a box moved into another fleet’s row', () => {
    // The attack this exists for: fleet A's ciphertext written into fleet B's
    // row by a compromised operator or a bad migration. Without the binding it
    // would open, and B's cloud runs would spend A's provider account under B's
    // budget, with every layer above reporting success.
    const moved = openFromVault(sealed, dek, { ...context, fleetId: 'fleet_b' });
    expect(moved.ok).toBe(false);
    if (moved.ok) throw new Error('unreachable');
    expect(moved.reason).toBe('bad-key-or-tampered');
  });

  it('refuses a box moved to another provider in the same fleet', () => {
    expect(openFromVault(sealed, dek, { ...context, provider: 'openai' }).ok).toBe(false);
  });

  it('refuses a box whose claimed KEK id was rewritten', () => {
    expect(openFromVault(sealed, dek, { ...context, kekId: 'env-2' }).ok).toBe(false);
  });

  it('refuses a different data key', () => {
    expect(openFromVault(sealed, newDataKey(), context).ok).toBe(false);
  });

  it('refuses a tampered box, a tampered nonce and a bumped version', () => {
    const flipped = Buffer.from(sealed.box, 'base64url');
    flipped[0] = (flipped[0]! ^ 0xff) & 0xff;
    expect(openFromVault({ ...sealed, box: b64u(flipped) }, dek, context).ok).toBe(false);
    expect(openFromVault({ ...sealed, nonce: b64u(randomBytes(12)) }, dek, context).ok).toBe(false);
    expect(openFromVault({ ...sealed, v: 2 }, dek, context).ok).toBe(false);
    expect(openFromVault({ ...sealed, box: b64u(Buffer.alloc(4)) }, dek, context).ok).toBe(false);
  });
});

describe('wrapping the data key', () => {
  const kek = randomBytes(VAULT_DEK_BYTES);

  it('round-trips', () => {
    const dek = newDataKey();
    const wrapped = wrapDataKey(dek, kek, 'env-1');
    expect(unwrapDataKey(wrapped, kek, 'env-1')?.equals(dek)).toBe(true);
  });

  it('refuses a wrapped key under the wrong KEK or the wrong id', () => {
    const wrapped = wrapDataKey(newDataKey(), kek, 'env-1');
    expect(unwrapDataKey(wrapped, randomBytes(VAULT_DEK_BYTES), 'env-1')).toBeNull();
    // A rotation must fail loudly. Unwrapping under a mismatched id and getting
    // 32 bytes of nonsense would then "decrypt" a provider key into rubbish and
    // hand it to a paid API call.
    expect(unwrapDataKey(wrapped, kek, 'env-2')).toBeNull();
  });

  it('refuses a truncated or altered wrapped key', () => {
    const wrapped = wrapDataKey(newDataKey(), kek, 'env-1');
    expect(unwrapDataKey(wrapped.slice(0, 8), kek, 'env-1')).toBeNull();
    const bytes = Buffer.from(wrapped, 'base64url');
    bytes[bytes.length - 1] = (bytes[bytes.length - 1]! ^ 0xff) & 0xff;
    expect(unwrapDataKey(b64u(bytes), kek, 'env-1')).toBeNull();
  });
});

describe('the keyring fails closed', () => {
  const good = b64u(randomBytes(VAULT_DEK_BYTES));

  it('is available with a well-formed key, and round-trips through it', () => {
    const keyring = new EnvVaultKeyring(good);
    expect(keyring.available).toBe(true);
    const dek = newDataKey();
    expect(keyring.unwrap(keyring.wrap(dek))?.equals(dek)).toBe(true);
  });

  it('is unavailable for an absent, blank, short or malformed key', () => {
    for (const raw of [undefined, '', '   ', b64u(randomBytes(16)), '!!!not base64!!!']) {
      const keyring = new EnvVaultKeyring(raw);
      expect(keyring.available).toBe(false);
      // Silently padding or hashing a malformed key into shape would produce a
      // key nobody can reproduce, and the first time it mattered would be the
      // day a ciphertext could not be opened.
      expect(() => keyring.wrap(newDataKey())).toThrow(VaultUnavailableError);
      expect(keyring.unwrap({ kekId: 'env-1', wrapped: 'x' })).toBeNull();
    }
  });

  it('cannot unwrap what another keyring wrapped', () => {
    const dek = newDataKey();
    const wrapped = new EnvVaultKeyring(good).wrap(dek);
    const other = new EnvVaultKeyring(b64u(randomBytes(VAULT_DEK_BYTES)));
    expect(other.unwrap(wrapped)).toBeNull();
  });
});
