import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { crc32, dosDateTime, writeZip } from './zip';

// The writer is hand-rolled (see its header for why it is not a dependency), so
// the assertion that matters is NOT that our reader agrees with our writer.
// Every test below either checks a known answer from the format's own
// specification, or hands the bytes to `unzip(1)` — a program that has never
// seen this code.

const text = (s: string) => new TextEncoder().encode(s);

function hasUnzip(): boolean {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Read the archive back through the local headers, without trusting the writer's own state. */
function readEntries(zip: Buffer): { name: string; bytes: Buffer; method: number }[] {
  const entries: { name: string; bytes: Buffer; method: number }[] = [];
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = zip.subarray(nameStart, nameStart + nameLength).toString('utf8');
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    entries.push({ name, method, bytes: method === 8 ? inflateRawSync(raw) : Buffer.from(raw) });
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe('crc32', () => {
  it('matches the check value in the CRC-32 specification', () => {
    // "123456789" → 0xCBF43926. A known answer, not a round-trip against
    // ourselves — a table built wrong would still round-trip perfectly.
    expect(crc32(text('123456789')).toString(16)).toBe('cbf43926');
  });

  it('is zero for empty input and non-zero for a single byte', () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(text('a'))).toBe(0xe8b7be43);
  });
});

describe('dosDateTime', () => {
  it('encodes a date into the 16-bit fields the format defines', () => {
    // 2026-08-08 09:15:00Z → date ((2026-1980)<<9)|(8<<5)|8, time (9<<11)|(15<<5)
    const stamp = dosDateTime(new Date('2026-08-08T09:15:00Z'));
    expect(stamp.date).toBe(((2026 - 1980) << 9) | (8 << 5) | 8);
    expect(stamp.time).toBe((9 << 11) | (15 << 5) | 0);
  });

  it('clamps a pre-1980 instant rather than emitting a negative year field', () => {
    const stamp = dosDateTime(new Date(0));
    expect(stamp.date).toBe((1 << 5) | 1);
    expect(stamp.time).toBe(0);
  });

  it('reads the instant in UTC', () => {
    const stamp = dosDateTime(new Date('2026-08-08T23:30:00Z'));
    expect(stamp.date).toBe(((2026 - 1980) << 9) | (8 << 5) | 8);
  });
});

describe('writeZip', () => {
  const entries = [
    { name: 'dossier-abc/report.html', bytes: text('<!doctype html><p>report</p>') },
    { name: 'dossier-abc/source.md', bytes: text('# Source\n\n' + 'compressible '.repeat(400)) },
    { name: 'dossier-abc/distilled.md', bytes: text('# Distilled\n\nshort') },
    { name: 'dossier-abc/sources.md', bytes: text('| 04 | ANN-benchmarks | benchmark | Live |\n') },
  ];

  it('round-trips every entry, byte for byte', async () => {
    const zip = await writeZip(entries);
    const read = readEntries(zip);
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    for (const [index, entry] of entries.entries()) {
      expect(read[index]?.bytes.equals(Buffer.from(entry.bytes))).toBe(true);
    }
  });

  it('deflates what compresses and stores what does not', async () => {
    // Deterministic and genuinely incompressible: SHA-256 output has no
    // structure for deflate to find, and hashing a counter makes it the same
    // bytes on every run. An LCG's low byte looks random and is not — deflate
    // found its period on the first attempt at this test.
    const incompressible = Buffer.concat(
      Array.from({ length: 16 }, (_, i) => createHash('sha256').update(String(i)).digest()),
    );

    const zip = await writeZip([
      { name: 'compressible.txt', bytes: text('a'.repeat(2000)) },
      { name: 'noise.bin', bytes: incompressible },
    ]);
    const read = readEntries(zip);
    expect(read[0]?.method).toBe(8);
    // An already-compressed entry must not come out larger than it went in.
    expect(read[1]?.method).toBe(0);
    expect(read[1]?.bytes.equals(incompressible)).toBe(true);
  });

  it('is byte-identical for the same input, so the same report bundles the same', async () => {
    const at = new Date('2026-08-08T09:15:00Z');
    const first = await writeZip(entries, { modifiedAt: at });
    const second = await writeZip(entries, { modifiedAt: at });
    expect(first.equals(second)).toBe(true);
  });

  it('sets the UTF-8 language-encoding flag on every entry', async () => {
    const zip = await writeZip(entries);
    let offset = 0;
    let seen = 0;
    while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
      expect(zip.readUInt16LE(offset + 6) & 0x0800).toBe(0x0800);
      const compressedSize = zip.readUInt32LE(offset + 18);
      const nameLength = zip.readUInt16LE(offset + 26);
      const extraLength = zip.readUInt16LE(offset + 28);
      offset += 30 + nameLength + extraLength + compressedSize;
      seen += 1;
    }
    expect(seen).toBe(entries.length);
  });

  it('records the entry count in the end-of-central-directory record', async () => {
    const zip = await writeZip(entries);
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
    expect(zip.readUInt16LE(eocd + 8)).toBe(entries.length);
    expect(zip.readUInt16LE(eocd + 10)).toBe(entries.length);
  });

  it('refuses an empty archive and an unsafe entry name', async () => {
    await expect(writeZip([])).rejects.toThrow(/at least one entry/);
    await expect(writeZip([{ name: '', bytes: text('x') }])).rejects.toThrow(/may not be empty/);
    await expect(writeZip([{ name: '/etc/passwd', bytes: text('x') }])).rejects.toThrow(/unsafe/);
    await expect(writeZip([{ name: '../escape.md', bytes: text('x') }])).rejects.toThrow(/unsafe/);
    await expect(writeZip([{ name: 'a\\b.md', bytes: text('x') }])).rejects.toThrow(/unsafe/);
  });
});

describe('a third-party unzip', () => {
  // The whole point of this block: our reader agreeing with our writer proves
  // only that they were written by the same author.
  const available = hasUnzip();
  const maybe = available ? it : it.skip;

  if (!available) {
    // Stated, not silent. A skipped assertion nobody can see is how a gate
    // reports green over a check that never ran.
    console.warn('zip.test: unzip(1) is not on PATH — the third-party reader check did not run');
  }

  maybe('reads the archive with no errors and returns each entry verbatim', async () => {
    const bytes = await writeZip(
      [
        { name: 'dossier-abc/report.html', bytes: text('<!doctype html><p>report</p>') },
        { name: 'dossier-abc/sources.md', bytes: text('# Sources — “Live” means the URL resolves\n') },
      ],
      { modifiedAt: new Date('2026-08-08T09:15:00Z') },
    );

    const dir = mkdtempSync(join(tmpdir(), 'dossier-zip-'));
    try {
      const path = join(dir, 'bundle.zip');
      writeFileSync(path, bytes);

      const test = execFileSync('unzip', ['-t', path], { encoding: 'utf8' });
      expect(test).toContain('No errors detected');

      const listing = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).trim().split('\n');
      expect(listing).toEqual(['dossier-abc/report.html', 'dossier-abc/sources.md']);

      const registry = execFileSync('unzip', ['-p', path, 'dossier-abc/sources.md'], {
        encoding: 'utf8',
      });
      expect(registry).toBe('# Sources — “Live” means the URL resolves\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
