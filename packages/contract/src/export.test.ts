import { describe, expect, it } from 'vitest';
import fixtureData from './export.fixtures.json';
import * as exportModule from './export';
import {
  ARTIFACT_KINDS,
  BUNDLE_ENTRIES,
  CORROBORATION_NOTE,
  LIVE_CAVEAT,
  bundleDirectory,
  bundleEntryFilename,
  bundleEntryPath,
  bundleFilename,
  formatLongDateUTC,
  formatShortDateUTC,
  isArtifactKind,
  isBundleSlug,
  recipientFromAccount,
  recipientFromSession,
  registryCell,
  renderSourceRegistry,
  type BundleEntry,
  type SourceRegistryInput,
} from './export';

type Fixtures = {
  bundle: {
    slug: string;
    directory: string;
    filename: string;
    entries: { entry: BundleEntry; filename: string; path: string }[];
  };
  badSlugs: string[];
  registries: {
    name: string;
    input: Omit<SourceRegistryInput, 'publishedAt' | 'citationsCheckedAt'> & {
      publishedAt: string;
      citationsCheckedAt: string | null;
    };
    expected: string[];
  }[];
};

// Imported rather than read off disk: the package emits CommonJS, so
// `import.meta.url` is not available to a path-resolving read, and the sibling
// fixture suites already take this shape.
const fixtures = fixtureData as unknown as Fixtures;

describe('the artifact vocabulary', () => {
  it('is the three files a published report is made of, and no fourth', () => {
    expect([...ARTIFACT_KINDS]).toEqual(['source', 'distilled', 'html']);
  });

  it('rejects a kind that is not in the closed set', () => {
    expect(isArtifactKind('source')).toBe(true);
    expect(isArtifactKind('sources')).toBe(false);
    expect(isArtifactKind('zip')).toBe(false);
    expect(isArtifactKind(null)).toBe(false);
  });
});

describe('the bundle', () => {
  const { bundle } = fixtures;

  it('names its directory and archive from the slug', () => {
    expect(bundleDirectory(bundle.slug)).toBe(bundle.directory);
    expect(bundleFilename(bundle.slug)).toBe(bundle.filename);
  });

  it('carries four entries — the three artifacts plus the rendered registry', () => {
    expect([...BUNDLE_ENTRIES]).toEqual(bundle.entries.map((e) => e.entry));
    expect(BUNDLE_ENTRIES).toHaveLength(4);
  });

  it('places every entry under the one directory', () => {
    for (const entry of bundle.entries) {
      expect(bundleEntryFilename(entry.entry)).toBe(entry.filename);
      expect(bundleEntryPath(bundle.slug, entry.entry)).toBe(entry.path);
      expect(entry.path.startsWith(`${bundle.directory}/`)).toBe(true);
    }
  });

  it('throws on a slug that failed the guard rather than sanitising it', () => {
    // A sanitised filename hides the upstream bug; this string reaches a
    // Content-Disposition header and a zip entry name.
    for (const bad of fixtures.badSlugs) {
      expect(isBundleSlug(bad)).toBe(false);
      expect(() => bundleDirectory(bad)).toThrow(/slug guard/);
      expect(() => bundleFilename(bad)).toThrow(/slug guard/);
    }
    expect(isBundleSlug(fixtures.bundle.slug)).toBe(true);
  });
});

describe('the recipient', () => {
  it('is constructible from a session and from a claimed account, and from nothing else', () => {
    const fromSession = recipientFromSession({ email: 'reader@example.com' });
    expect(fromSession?.address).toBe('reader@example.com');
    expect(fromSession?.provenance).toBe('session');

    const fromAccount = recipientFromAccount({ email: 'owner@example.com' });
    expect(fromAccount?.address).toBe('owner@example.com');
    expect(fromAccount?.provenance).toBe('claimed-account');
  });

  it('yields null rather than an empty address, so nobody-to-send-to cannot read as sent', () => {
    expect(recipientFromAccount(null)).toBeNull();
    expect(recipientFromAccount(undefined)).toBeNull();
    expect(recipientFromAccount({})).toBeNull();
    expect(recipientFromAccount({ email: null })).toBeNull();
    expect(recipientFromAccount({ email: '   ' })).toBeNull();
    expect(recipientFromSession({ email: '' })).toBeNull();
  });

  it('exports exactly two constructors — the brand is only as good as that list', () => {
    // The type stops a string being assignable; this stops a third constructor
    // appearing without anyone noticing. Both are needed: a brand is not a
    // capability, and the guarantee this feature sells is the call-site list.
    const constructors = Object.keys(exportModule)
      .filter((name) => name.startsWith('recipient'))
      .sort();
    expect(constructors).toEqual(['recipientFromAccount', 'recipientFromSession']);
  });
});

describe('date formatting', () => {
  it('formats in UTC from an explicit table, not a locale API', () => {
    expect(formatLongDateUTC(new Date('2026-08-08T09:15:00Z'))).toBe('8 August 2026');
    expect(formatShortDateUTC(new Date('2026-08-08T09:15:00Z'))).toBe('8 Aug 2026');
    expect(formatLongDateUTC(new Date('2026-01-01T00:00:00Z'))).toBe('1 January 2026');
    expect(formatShortDateUTC(new Date('2026-12-31T23:59:59Z'))).toBe('31 Dec 2026');
  });

  it('reads the instant in UTC even when the host is not', () => {
    // 2026-08-08T23:30:00Z is already the 9th in Auckland. The registry states
    // one date whatever machine rendered it.
    expect(formatLongDateUTC(new Date('2026-08-08T23:30:00Z'))).toBe('8 August 2026');
  });
});

describe('registryCell', () => {
  it('escapes the two characters that would break a table row', () => {
    expect(registryCell('a|b')).toBe('a\\|b');
    expect(registryCell('a\\b')).toBe('a\\\\b');
  });

  it('collapses ASCII whitespace runs and trims the ends', () => {
    expect(registryCell('  a \t\n  b  ')).toBe('a b');
  });

  it('leaves a non-breaking space alone', () => {
    // JS `\s` and Swift's `isWhitespace` disagree about U+00A0, so a definition
    // that included it could not be pinned by the fixture.
    expect(registryCell('4 GB')).toBe('4 GB');
  });
});

describe('renderSourceRegistry', () => {
  for (const fixture of fixtures.registries) {
    it(fixture.name, () => {
      const rendered = renderSourceRegistry({
        ...fixture.input,
        publishedAt: new Date(fixture.input.publishedAt),
        citationsCheckedAt:
          fixture.input.citationsCheckedAt === null
            ? null
            : new Date(fixture.input.citationsCheckedAt),
      });
      expect(rendered).toBe(fixture.expected.join('\n'));
    });
  }

  it('always ends with a newline', () => {
    for (const fixture of fixtures.registries) {
      expect(fixture.expected.at(-1)).toBe('');
    }
  });

  it('states the independent-domain count before the source count, on every fixture', () => {
    // DESIGN.md §9: agreement is not corroboration. Leading with the raw source
    // count invites exactly the reading that rule exists to prevent.
    for (const fixture of fixtures.registries) {
      const text = fixture.expected.join('\n');
      expect(text.indexOf('- Independent domains:')).toBeGreaterThan(-1);
      expect(text.indexOf('- Independent domains:')).toBeLessThan(text.indexOf('- Sources:'));
    }
  });

  it('carries both honesty sentences on every fixture', () => {
    for (const fixture of fixtures.registries) {
      const text = fixture.expected.join('\n');
      expect(text).toContain(LIVE_CAVEAT);
      expect(text).toContain(CORROBORATION_NOTE);
    }
  });

  it('claims a dereference date only when there is a real one', () => {
    const withNoCheck = fixtures.registries.find((f) => f.input.citationsCheckedAt === null);
    expect(withNoCheck).toBeDefined();
    expect(withNoCheck?.expected.join('\n')).not.toContain('dereferenced');
  });

  it('says so in a sentence when there are no sources, rather than drawing an empty table', () => {
    const empty = fixtures.registries.find((f) => f.input.sources.length === 0);
    expect(empty).toBeDefined();
    const text = empty?.expected.join('\n') ?? '';
    expect(text).toContain('No source registry was published with this report.');
    expect(text).not.toContain('| # | Source |');
  });
});
