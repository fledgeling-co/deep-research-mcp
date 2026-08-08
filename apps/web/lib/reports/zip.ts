import { deflateRaw } from 'node:zlib';
import { promisify } from 'node:util';

/**
 * A minimal ZIP writer, over `node:zlib` and nothing else.
 *
 * **Why this is not a dependency.** ORCHESTRATOR.md records `pnpm-lock.yaml` as
 * the shared surface that conflicts when concurrent branches install, names
 * hand-resolving one as forbidden, and Wave 4 has three sibling branches in
 * flight. The archive this feature needs is four small text files with no
 * encryption, no spanning and no Zip64 — a documented format Node already has
 * the compressor for. Writing it costs less than the lockfile conflict, and
 * this branch therefore adds no dependency at all.
 *
 * Scope, stated so the next reader knows what it will NOT survive:
 *
 * - **No Zip64.** Sizes, offsets and the entry count are 32-bit fields.
 *   `writeZip` asserts against the ceiling rather than emitting an archive
 *   whose fields have silently wrapped, which is the failure mode that
 *   produces a file every tool reads differently.
 * - **No data descriptors.** Every entry's CRC and sizes are known before its
 *   local header is written, because the whole entry is in memory.
 * - **No directory entries.** Intermediate directories are implied by the entry
 *   names, which every mainstream unzipper creates.
 * - **Deflate, with a stored fallback** when deflating does not shrink the
 *   bytes. An already-compressed entry must not come out larger than it went in.
 */

const deflateRawAsync = promisify(deflateRaw);

/** 32-bit fields, and headroom for four 16 MiB artifacts is not the constraint. */
const MAX_TOTAL_BYTES = 0x7fffffff;

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/** 2.0 — the version that introduced deflate, which is all this writer emits. */
const VERSION = 20;

/**
 * Bit 11, the language-encoding flag: entry names are UTF-8.
 *
 * Without it a name is decoded with the reader's OEM codepage, so a report
 * slug is safe but the fixed filenames beside it are a guess. Setting the flag
 * costs two bytes and removes the guess.
 */
const FLAG_UTF8 = 0x0800;

// ── CRC-32 ───────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    // `noUncheckedIndexedAccess` is on; the index is masked to 0–255 so the
    // entry always exists, and `?? 0` would hide a table that failed to build.
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ── MS-DOS timestamps ────────────────────────────────────────────────────────

/**
 * The format's own clock: 2-second resolution, and no year before 1980.
 *
 * The caller passes the report's own `publishedAt` rather than "now", so the
 * same report bundles to the same bytes every time — which is what makes the
 * archive testable — and an unzipped file carries a date that means something
 * instead of the moment a serverless function happened to run.
 */
export function dosDateTime(date: Date): { time: number; date: number } {
  const year = date.getUTCFullYear();
  if (year < 1980) return { time: 0, date: (0 << 9) | (1 << 5) | 1 };
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (Math.floor(date.getUTCSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

// ── the archive ──────────────────────────────────────────────────────────────

export type ZipEntry = {
  /** Path within the archive, forward slashes, no leading slash. */
  name: string;
  bytes: Uint8Array;
};

export type ZipOptions = {
  /** Stamped on every entry. Defaults to the Unix epoch clamped to 1980-01-01. */
  modifiedAt?: Date;
};

type PreparedEntry = {
  nameBytes: Buffer;
  method: number;
  crc: number;
  compressed: Buffer;
  uncompressedSize: number;
};

async function prepare(entry: ZipEntry): Promise<PreparedEntry> {
  if (entry.name.length === 0) throw new Error('writeZip: an entry name may not be empty');
  if (entry.name.startsWith('/') || entry.name.includes('\\') || entry.name.includes('..')) {
    // A zip-slip name in an archive we generate would mean a bug upstream of
    // here, and a reader that extracts it writes outside the target directory.
    throw new Error(`writeZip: unsafe entry name ${JSON.stringify(entry.name)}`);
  }

  const raw = Buffer.from(entry.bytes);
  const deflated = await deflateRawAsync(raw);
  const useDeflate = deflated.length < raw.length;

  return {
    nameBytes: Buffer.from(entry.name, 'utf8'),
    method: useDeflate ? METHOD_DEFLATE : METHOD_STORE,
    crc: crc32(raw),
    compressed: useDeflate ? deflated : raw,
    uncompressedSize: raw.length,
  };
}

/**
 * Build the archive. Entries appear in the order given.
 *
 * Async because deflating three artifacts synchronously would block the event
 * loop of a function that is also serving readers — `deflateRawSync` is the
 * shorter code and the wrong choice here.
 */
export async function writeZip(entries: readonly ZipEntry[], options: ZipOptions = {}): Promise<Buffer> {
  if (entries.length === 0) throw new Error('writeZip: an archive needs at least one entry');
  if (entries.length > 0xffff) throw new Error('writeZip: too many entries for a non-Zip64 archive');

  const stamp = dosDateTime(options.modifiedAt ?? new Date(0));
  const prepared = await Promise.all(entries.map(prepare));

  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of prepared) {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_SIGNATURE, 0);
    header.writeUInt16LE(VERSION, 4);
    header.writeUInt16LE(FLAG_UTF8, 6);
    header.writeUInt16LE(entry.method, 8);
    header.writeUInt16LE(stamp.time, 10);
    header.writeUInt16LE(stamp.date, 12);
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.compressed.length, 18);
    header.writeUInt32LE(entry.uncompressedSize, 22);
    header.writeUInt16LE(entry.nameBytes.length, 26);
    header.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(entry.method, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(entry.crc, 16);
    central.writeUInt32LE(entry.compressed.length, 20);
    central.writeUInt32LE(entry.uncompressedSize, 24);
    central.writeUInt16LE(entry.nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);

    localChunks.push(header, entry.nameBytes, entry.compressed);
    centralChunks.push(central, entry.nameBytes);
    offset += header.length + entry.nameBytes.length + entry.compressed.length;

    if (offset > MAX_TOTAL_BYTES) {
      // Refuse rather than wrap. A 32-bit offset that has overflowed produces a
      // file that every tool reads differently, which is worse than an error.
      throw new Error('writeZip: archive exceeds the non-Zip64 ceiling');
    }
  }

  const local = Buffer.concat(localChunks);
  const central = Buffer.concat(centralChunks);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4); // this disk
  eocd.writeUInt16LE(0, 6); // disk with the central directory
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([local, central, eocd]);
}
