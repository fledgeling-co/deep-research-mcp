import { describe, expect, it } from 'vitest';
import { isDeviceId } from '@dossier/contract';
import { artifactPathname, devicePrefix, isOwnArtifactPathname } from './paths';
import { isBlobUrl } from './blob';
import { ownedBy, readableByFleet } from './store';

// The two pure guards that carry the feature's authorisation and its SSRF
// defence. Both are one regex-ish decision each, and both fail open in the
// obvious wrong implementations, so they are worth pinning hard.

// Real ids from `@dossier/contract` — `dev_` plus 16 base64url chars, the shape
// apps/api mints at redemption. The ownership check interpolates the id into a
// regex, so testing it with ids of any other shape would test nothing that runs.
const DEVICE_A = 'dev_AAAAAAAAAAAAAAAA';
const DEVICE_B = 'dev_BBBBBBBBBBBBBBBB';
const UPLOAD = 'u1234567890abcdefghijk'; // 22 chars

describe('blob pathname ownership (the register-time authorisation check)', () => {
  it('uses ids the contract itself recognises', () => {
    // If this fails, every other case below is passing for the wrong reason.
    expect(isDeviceId(DEVICE_A)).toBe(true);
    expect(isDeviceId(DEVICE_B)).toBe(true);
  });

  it('builds a pathname under the device prefix', () => {
    expect(devicePrefix(DEVICE_A)).toBe(`reports/${DEVICE_A}/`);
    expect(artifactPathname(DEVICE_A, UPLOAD, 'source')).toBe(
      `reports/${DEVICE_A}/${UPLOAD}/source.md`,
    );
    expect(artifactPathname(DEVICE_A, UPLOAD, 'html')).toBe(
      `reports/${DEVICE_A}/${UPLOAD}/html.html`,
    );
  });

  it('accepts the pathnames it generates, for every kind', () => {
    for (const kind of ['source', 'distilled', 'html'] as const) {
      expect(isOwnArtifactPathname(artifactPathname(DEVICE_A, UPLOAD, kind), DEVICE_A)).toBe(true);
    }
  });

  it("accepts Vercel Blob's random suffix, which is appended after the token is minted", () => {
    // addRandomSuffix rewrites the final segment, so the pathname the register
    // call sees is not the one the token was minted for. If this were pinned
    // exactly, every real upload would be rejected as foreign.
    expect(isOwnArtifactPathname(`reports/${DEVICE_A}/${UPLOAD}/distilled-Xy7a1b.md`, DEVICE_A)).toBe(
      true,
    );
    expect(isOwnArtifactPathname(`reports/${DEVICE_A}/${UPLOAD}/html-9f2c.html`, DEVICE_A)).toBe(true);
  });

  it("rejects another device's blob — the check that stops report theft", () => {
    const theirs = artifactPathname(DEVICE_B, UPLOAD, 'source');
    expect(isOwnArtifactPathname(theirs, DEVICE_A)).toBe(false);
  });

  it('rejects a prefix that merely starts with the device id', () => {
    // A `startsWith` implementation would pass this and hand device A every
    // blob belonging to a device whose id begins with A's.
    expect(isOwnArtifactPathname(`reports/${DEVICE_A}X/${UPLOAD}/source.md`, DEVICE_A)).toBe(false);
  });

  it('rejects traversal, absolute paths and nesting outside the shape', () => {
    for (const bad of [
      `reports/${DEVICE_A}/../${DEVICE_B}/${UPLOAD}/source.md`,
      `/reports/${DEVICE_A}/${UPLOAD}/source.md`,
      `reports/${DEVICE_A}/${UPLOAD}/deeper/source.md`,
      `reports/${DEVICE_A}/${UPLOAD}/source.md/x`,
      `x/reports/${DEVICE_A}/${UPLOAD}/source.md`,
      `reports/${DEVICE_A}/${UPLOAD}/source.exe`,
      `reports/${DEVICE_A}/short/source.md`,
      `reports/${DEVICE_A}/${UPLOAD}/notakind.md`,
      '',
    ]) {
      expect(isOwnArtifactPathname(bad, DEVICE_A)).toBe(false);
    }
  });

  it('rejects a device id that is not itself a well-formed id', () => {
    // Otherwise a caller controlling the id could inject regex metacharacters.
    expect(isOwnArtifactPathname('reports/.*/u/source.md', '.*')).toBe(false);
    expect(isOwnArtifactPathname(`reports//${UPLOAD}/source.md`, '')).toBe(false);
    // The pre-arbitration id shape — 22 bare base64url chars, no `dev_` prefix.
    // It is no longer an id this product mints, and it must not be honoured.
    expect(isOwnArtifactPathname(`reports/AAAAAAAAAAAAAAAAAAAAAA/${UPLOAD}/source.md`, 'AAAAAAAAAAAAAAAAAAAAAA')).toBe(
      false,
    );
  });
});

describe('blob host check (the SSRF guard)', () => {
  it('accepts a real Vercel Blob URL', () => {
    expect(isBlobUrl('https://abc123.public.blob.vercel-storage.com/reports/x/y/source.md')).toBe(
      true,
    );
  });

  it('rejects a lookalike host that merely contains the suffix', () => {
    // The `includes` implementation of this check passes every one of these.
    for (const bad of [
      'https://evil.com/?x=.blob.vercel-storage.com',
      'https://evil.com/.blob.vercel-storage.com',
      'https://x.blob.vercel-storage.com.evil.com/a',
      'https://notblob.vercel-storage.com/a',
      'https://blob.vercel-storage.com.attacker.test/a',
    ]) {
      expect(isBlobUrl(bad)).toBe(false);
    }
  });

  it('rejects non-https schemes, including the ones that reach internal services', () => {
    for (const bad of [
      'http://abc.public.blob.vercel-storage.com/a',
      'file:///etc/passwd',
      'ftp://abc.public.blob.vercel-storage.com/a',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:6379/',
      'not a url',
      '',
    ]) {
      expect(isBlobUrl(bad)).toBe(false);
    }
  });
});

// The two read predicates, and the difference between them. This is the whole
// authorisation model of `DOS-api-report-body` reduced to two object literals,
// which is why they are named functions rather than inline filter fragments —
// an inline `{ deviceId, fleetId }` inside a Mongoose call is not assertable
// without a database, and this difference is too important to review by eye.
describe('the read predicates', () => {
  const OWNER = { id: DEVICE_A, fleetId: 'flt_1234567890abcdef' } as const;

  it('scopes an owner action to the device AND the fleet', () => {
    // Unchanged behaviour, pinned here because a body route now sits beside it
    // with a looser rule. If a future change widens this one, every write,
    // delete and claim in the store widens with it.
    expect(ownedBy(OWNER)).toEqual({ deviceId: DEVICE_A, fleetId: 'flt_1234567890abcdef' });
  });

  it('scopes a fleet read to the fleet ALONE, with no device key at all', () => {
    const predicate = readableByFleet('flt_1234567890abcdef');
    expect(predicate).toEqual({ fleetId: 'flt_1234567890abcdef' });
    // Asserted as an absent KEY rather than an undefined value: Mongo treats
    // `{ deviceId: undefined }` as a real equality condition on some driver
    // paths, so a predicate carrying the key at all could silently match
    // nothing and make every sibling's report look like a 404.
    expect(Object.keys(predicate)).toEqual(['fleetId']);
    expect('deviceId' in predicate).toBe(false);
  });

  it('is a widening: every report the owner predicate matches, the fleet one also matches', () => {
    // The property that makes the body route strictly additive. A device can
    // still read everything it could read before; it can now also read what its
    // siblings published.
    const owned = ownedBy(OWNER);
    const fleet = readableByFleet(OWNER.fleetId);
    for (const [key, value] of Object.entries(fleet)) {
      expect(owned[key as keyof typeof owned]).toBe(value);
    }
  });
});
