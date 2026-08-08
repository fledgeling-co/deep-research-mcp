import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BUDGET_CONFLICT_RULE,
  SEALED_KDF,
  SEALED_KDF_ITERATIONS,
  SEALED_SECRET_VERSION,
  SYNC_CONFLICT_RULE,
  SYNC_EXCLUSIONS,
  SYNC_PASSPHRASE_WARNING,
  SYNC_SCOPE,
  sealedSecretSchema,
} from './sync';
import { b64u, deriveKey, newSalt, open, sameBox, seal, sealAad, unb64u } from './sync-crypto';

// A fixed salt, nonce and passphrase so the fixture is reproducible and the
// Swift side has something to open. Never used by the app.
const PASSPHRASE = 'correct horse battery staple';
const SALT = b64u(Buffer.alloc(32, 7));
const NONCE = Buffer.alloc(12, 3);
const PLAINTEXT = 'sk-proj-0123456789abcdef0123456789abcdef';

// The real iteration count costs ~0.4s per derivation. Tests that only exercise
// the AEAD use a low count; the two that assert the shipped parameters use the
// real one.
const FAST = 1_000;

const key = (iterations = FAST, passphrase = PASSPHRASE, salt = SALT) =>
  deriveKey(passphrase, salt, iterations);

describe('deriveKey', () => {
  it('is deterministic for the same passphrase and salt', () => {
    expect(key().equals(key())).toBe(true);
  });

  it('gives a different key for a different salt', () => {
    // The salt is what stops one rainbow table covering every user.
    expect(key(FAST, PASSPHRASE, b64u(Buffer.alloc(32, 9))).equals(key())).toBe(false);
  });

  it('gives a different key for a different iteration count', () => {
    expect(key(FAST + 1).equals(key())).toBe(false);
  });

  it('normalises the passphrase, so a composed and decomposed é agree', () => {
    // Typed on a Mac and typed on a phone can differ by Unicode normalisation
    // alone. Without NFKC the same passphrase produces two different keys and
    // the second device reports the box as tampered.
    const composed = deriveKey('café', SALT, FAST);
    const decomposed = deriveKey('café', SALT, FAST);
    expect(composed.equals(decomposed)).toBe(true);
  });

  it('refuses an empty passphrase rather than deriving from nothing', () => {
    expect(() => deriveKey('', SALT, FAST)).toThrow(/passphrase/i);
  });

  it('produces a 32-byte key', () => {
    expect(key()).toHaveLength(32);
  });
});

describe('seal / open', () => {
  it('round-trips', () => {
    const k = key();
    const result = open(seal(PLAINTEXT, k, SALT, { iterations: FAST }), k);
    expect(result).toEqual({ ok: true, plaintext: PLAINTEXT });
  });

  it('produces a box the schema accepts and that carries no plaintext', () => {
    const sealed = seal(PLAINTEXT, key(), SALT, { iterations: FAST });
    expect(sealedSecretSchema.safeParse(sealed).success).toBe(true);
    // The literal check, because a type is only as good as what is serialised.
    expect(JSON.stringify(sealed)).not.toContain(PLAINTEXT);
    expect(JSON.stringify(sealed)).not.toContain('sk-proj');
  });

  it('produces a different box each time for the same plaintext', () => {
    const k = key();
    const a = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    const b = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    // A deterministic box would leak that two devices hold the same key, and
    // GCM with a repeated nonce is catastrophic rather than merely leaky.
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.box).not.toBe(b.box);
  });

  it('fails on the wrong passphrase', () => {
    const sealed = seal(PLAINTEXT, key(), SALT, { iterations: FAST });
    expect(open(sealed, deriveKey('wrong passphrase', SALT, FAST))).toEqual({
      ok: false,
      reason: 'bad-key-or-tampered',
    });
  });

  it('fails on a flipped ciphertext byte', () => {
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    const bytes = unb64u(sealed.box);
    bytes.writeUInt8(bytes.readUInt8(0) ^ 0xff, 0);
    expect(open({ ...sealed, box: b64u(bytes) }, k).ok).toBe(false);
  });

  it('fails on a flipped tag byte', () => {
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    const bytes = unb64u(sealed.box);
    const last = bytes.length - 1;
    bytes.writeUInt8(bytes.readUInt8(last) ^ 0xff, last);
    expect(open({ ...sealed, box: b64u(bytes) }, k).ok).toBe(false);
  });

  it('fails on a downgraded iteration count — the parameters are in the tag', () => {
    // The attack this defends against: a hostile or compromised server hands
    // back an envelope claiming one iteration. Without the AAD binding, the
    // client would derive a trivially brute-forceable key and notice nothing.
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    expect(open({ ...sealed, iterations: 1 }, k).ok).toBe(false);
  });

  it('fails on a swapped salt, for the same reason', () => {
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    expect(open({ ...sealed, salt: b64u(Buffer.alloc(32, 8)) }, k).ok).toBe(false);
  });

  it('fails on a truncated box rather than returning a partial plaintext', () => {
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    const bytes = unb64u(sealed.box);
    const result = open({ ...sealed, box: b64u(bytes.subarray(0, 8)) }, k);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('plaintext');
  });

  it('fails on a nonce of the wrong length', () => {
    const k = key();
    const sealed = seal(PLAINTEXT, k, SALT, { iterations: FAST });
    expect(open({ ...sealed, nonce: b64u(Buffer.alloc(8, 1)) }, k).ok).toBe(false);
  });

  it('refuses to seal with a key of the wrong length', () => {
    expect(() => seal(PLAINTEXT, Buffer.alloc(16), SALT)).toThrow(/32 bytes/);
  });

  it('refuses a nonce of the wrong length', () => {
    expect(() => seal(PLAINTEXT, key(), SALT, { nonce: Buffer.alloc(8) })).toThrow(/12 bytes/);
  });

  it('round-trips an empty secret without claiming success on a bad key', () => {
    const k = key();
    const sealed = seal('', k, SALT, { iterations: FAST });
    expect(open(sealed, k)).toEqual({ ok: true, plaintext: '' });
    expect(open(sealed, deriveKey('other', SALT, FAST)).ok).toBe(false);
  });
});

describe('sealAad', () => {
  it('is a stable, ordered encoding of every rewritable parameter', () => {
    // Byte-identical in SyncSeal.swift. Pinned here so a reordering shows up as
    // a failing assertion rather than as a Mac that cannot open the web's box.
    expect(sealAad({ v: 1, kdf: SEALED_KDF, iterations: 600_000, salt: 'AAAA' }).toString('utf8')).toBe(
      '1|pbkdf2-sha256|600000|AAAA',
    );
  });
});

describe('sameBox', () => {
  it('compares without opening, and length-checks before the constant-time compare', () => {
    const k = key();
    const a = seal(PLAINTEXT, k, SALT, { iterations: FAST, nonce: NONCE });
    const b = seal(PLAINTEXT, k, SALT, { iterations: FAST, nonce: NONCE });
    expect(sameBox(a, b)).toBe(true);
    expect(sameBox(a, seal('different', k, SALT, { iterations: FAST, nonce: NONCE }))).toBe(false);
  });
});

describe('newSalt', () => {
  it('is 32 fresh bytes', () => {
    expect(unb64u(newSalt())).toHaveLength(32);
    expect(newSalt()).not.toBe(newSalt());
  });
});

describe('the cross-language fixture', () => {
  // `packages/dossier-kit/Tests/DossierKitTests/SyncSealTests.swift` reads this
  // file. Two AEAD implementations that disagree by a byte produce a second Mac
  // that cannot open what the first one sealed, and neither suite would notice
  // on its own (CP §6.10).
  //
  // It is BUILT here rather than by a generator script, and the difference
  // matters twice. A script needs `tsx`, which is not in this workspace and
  // whose addition would touch `pnpm-lock.yaml` — the one file this fleet has
  // already recorded as a merge hazard. And a generator is run when someone
  // remembers; this way the fixture is regenerated under an env var and
  // otherwise ASSERTED, so a change to the sealing code fails the gate instead
  // of leaving a stale file that the Swift side keeps happily agreeing with.
  //
  // The iteration count is deliberately low: the fixture pins the AEAD and the
  // encoding across a language boundary, and four PBKDF2 derivations at the
  // shipped 600,000 would add seconds to every `swift test`. The shipped
  // constant is asserted separately below.
  const FIXTURE_PATH = join(__dirname, 'sync.fixtures.json');
  const FIXTURE_ITERATIONS = 1_000;

  const cases = [
    { name: 'a provider key', plaintext: PLAINTEXT, nonce: Buffer.alloc(12, 3) },
    { name: 'a short key', plaintext: 'pplx-abc', nonce: Buffer.alloc(12, 4) },
    // The empty case is the one that found the `<=` off-by-one in `open`: a box
    // of exactly the tag length is a valid empty ciphertext, and rejecting it
    // blamed the user's passphrase for a bug in the length guard.
    { name: 'an empty secret', plaintext: '', nonce: Buffer.alloc(12, 5) },
    { name: 'a non-ascii secret', plaintext: 'clé-café-🔐', nonce: Buffer.alloc(12, 6) },
  ];

  const fixtureKey = deriveKey(PASSPHRASE, SALT, FIXTURE_ITERATIONS);

  const built = {
    note: 'Built by sync-crypto.test.ts. Read by that suite and by SyncSealTests.swift. Regenerate with SYNC_FIXTURES_WRITE=1 pnpm --filter @dossier/contract test.',
    version: SEALED_SECRET_VERSION,
    kdf: SEALED_KDF,
    passphrase: PASSPHRASE,
    salt: SALT,
    iterations: FIXTURE_ITERATIONS,
    derivedKey: b64u(fixtureKey),
    aad: sealAad({
      v: SEALED_SECRET_VERSION,
      kdf: SEALED_KDF,
      iterations: FIXTURE_ITERATIONS,
      salt: SALT,
    }).toString('utf8'),
    // The disclosure list crosses the language boundary too, and it is the one
    // place a drift would be invisible: the Mac renders the sheet and the Mac
    // does the uploading, so a Swift list that fell behind this one would
    // disclose five things and upload six with nothing failing. D5's guarantee
    // is only as wide as the fixture that pins it.
    scope: SYNC_SCOPE.map((entry) => ({
      id: entry.id,
      label: entry.label,
      detail: entry.detail,
      sealed: entry.sealed,
    })),
    exclusions: [...SYNC_EXCLUSIONS],
    passphraseWarning: SYNC_PASSPHRASE_WARNING,
    conflictRule: SYNC_CONFLICT_RULE,
    budgetConflictRule: BUDGET_CONFLICT_RULE,
    cases: cases.map((c) => ({
      name: c.name,
      plaintext: c.plaintext,
      nonce: b64u(c.nonce),
      sealed: seal(c.plaintext, fixtureKey, SALT, { nonce: c.nonce, iterations: FIXTURE_ITERATIONS }),
    })),
  };

  if (process.env.SYNC_FIXTURES_WRITE === '1') {
    writeFileSync(FIXTURE_PATH, `${JSON.stringify(built, null, 2)}\n`);
  }

  const onDisk = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as typeof built;

  it('matches the committed fixture byte for byte', () => {
    // The assertion the Swift side depends on. If the sealing code changes and
    // this fails, the committed fixture is stale and the two languages are
    // about to disagree in production rather than here.
    expect(onDisk).toEqual(built);
  });

  it('records the derived key, so a KDF change cannot pass unnoticed', () => {
    expect(b64u(deriveKey(onDisk.passphrase, onDisk.salt, onDisk.iterations))).toBe(onDisk.derivedKey);
  });

  it('records the AAD both languages must build', () => {
    expect(
      sealAad({
        v: SEALED_SECRET_VERSION,
        kdf: SEALED_KDF,
        iterations: onDisk.iterations,
        salt: onDisk.salt,
      }).toString('utf8'),
    ).toBe(onDisk.aad);
  });

  it('opens every sealed box back to its plaintext', () => {
    const k = deriveKey(onDisk.passphrase, onDisk.salt, onDisk.iterations);
    for (const c of onDisk.cases) {
      expect(open(sealedSecretSchema.parse(c.sealed), k), c.name).toEqual({
        ok: true,
        plaintext: c.plaintext,
      });
    }
  });

  it('covers an empty, a short, a long and a non-ascii secret', () => {
    // A fixture of one happy case pins nothing about encoding. The non-ascii
    // case is what would catch a Swift side that decoded UTF-8 as Latin-1.
    expect(onDisk.cases.map((c) => c.name)).toEqual(cases.map((c) => c.name));
    expect(onDisk.cases.some((c) => c.plaintext === '')).toBe(true);
    expect(onDisk.cases.some((c) => /[^ -]/.test(c.plaintext))).toBe(true);
  });

  it('uses the shipped iteration count in the shipped path', () => {
    // The fixture runs a toy count so `swift test` stays fast. This asserts what
    // the app actually derives with, which the fixture cannot tell you.
    expect(SEALED_KDF_ITERATIONS).toBe(600_000);
    const k = deriveKey(PASSPHRASE, SALT);
    expect(open(seal(PLAINTEXT, k, SALT), k)).toEqual({ ok: true, plaintext: PLAINTEXT });
  });
});
