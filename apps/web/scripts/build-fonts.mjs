#!/usr/bin/env node
// Build the web's self-hosted font files from the vendored TTFs.
//
// WHY THIS EXISTS. Every web surface in this app loaded Bricolage Grotesque,
// Space Mono and Newsreader from `fonts.googleapis.com`. That is three costs at
// once: every reader of a published report has their IP sent to Google, the
// product's identity depends on a host we do not control, and the strictest CSP
// in the codebase — the published report page's `default-src 'none'` — has to
// name two third-party origins to render its own type. `DOS-reports` flagged it;
// this closes it.
//
// WHAT IT PRODUCES. Content-hashed woff2 in `public/fonts/`, plus
// `lib/fonts.generated.ts` carrying the `@font-face` CSS and a manifest. ONE
// generated module feeds both the application chrome and the published report
// page, which is rendered to an HTML string by a Route Handler and therefore
// cannot use a bundler-resolved URL. Two hand-written copies of these rules
// would drift the first time a file was regenerated.
//
// RUNNING IT. `node apps/web/scripts/build-fonts.mjs`, with fontTools available:
//
//     python3 -m venv .venv && .venv/bin/pip install 'fonttools[woff]'
//     FONTTOOLS_PYTHON=.venv/bin/python node apps/web/scripts/build-fonts.mjs
//
// The output is COMMITTED and this script is not part of `pnpm build` — a build
// that needs Python to render text is a build that breaks on a machine without
// it. `lib/fonts.generated.test.tsx` is what holds the committed output honest,
// and it checks the invariants that matter — every rule resolves to a real
// woff2, no file is orphaned, no Google host survives — rather than
// re-compressing and comparing bytes.
//
// That is not fastidiousness: this script IS NOT REPRODUCIBLE. fontTools' subsetter
// stamps `head.modified` with the current time, so the same input produces a
// different file, a different hash and a different filename on every run. A
// byte-drift gate would fail on a second run of an unchanged repo.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..');
const REPO = resolve(WEB, '../..');
const TYPEFACES = join(REPO, 'packages/typefaces/Sources/DossierTypefaces');
// The four faces the apps bundle, plus the one they deliberately do not: the
// Newsreader italic lives in `WebOnly/` and is excluded from the Swift target's
// resources, because a file left in `Resources/` ships inside every app binary
// whether any code asks for it or not.
const VENDOR = join(TYPEFACES, 'Resources/Fonts');
const VENDOR_WEB_ONLY = join(TYPEFACES, 'WebOnly');
const OUT_DIR = join(WEB, 'public/fonts');
const OUT_MODULE = join(WEB, 'lib/fonts.generated.ts');

// Google's canonical unicode-ranges, so a reader whose browser already knows
// these boundaries behaves the way it does on any other site. Combining marks
// (U+0300–036F) are folded into `latin-ext`: decomposed accented text is the
// case that renders as a bare letter plus a tofu box when they are dropped.
const SUBSETS = {
  latin:
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  'latin-ext':
    'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0300-036F,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
};

/**
 * The faces the web ships.
 *
 * `pinAxes` on Bricolage drops the `wdth` axis, which removes 41% of the file
 * (203,512 → 120,120 bytes) and costs nothing: DESIGN.md never varies width.
 * That is a modification under the OFL, and it keeps the family name because
 * none of these three declares a Reserved Font Name — checked, and recorded in
 * `packages/typefaces/PROVENANCE.md`.
 *
 * `split: false` on Space Mono because splitting it saves ~10 KB per weight and
 * doubles the file count. The two variable faces are where the split pays.
 */
const FACES = [
  {
    id: 'bricolage-grotesque',
    file: 'BricolageGrotesque[opsz,wdth,wght].ttf',
    family: 'Bricolage Grotesque',
    style: 'normal',
    // A variable face declares the RANGE it can serve, and the browser picks.
    weight: '200 800',
    pinAxes: { wdth: 100 },
    split: true,
  },
  {
    id: 'newsreader',
    file: 'Newsreader[opsz,wght].ttf',
    family: 'Newsreader',
    style: 'normal',
    weight: '200 800',
    split: true,
  },
  {
    // The reading register renders markdown, and markdown emits `<em>`. A real
    // italic rather than a synthesised oblique, and it costs nothing until a
    // page actually has emphasis on it — a `@font-face` is fetched only when
    // something needs it.
    id: 'newsreader-italic',
    file: 'Newsreader-Italic[opsz,wght].ttf',
    webOnly: true,
    family: 'Newsreader',
    style: 'italic',
    weight: '200 800',
    split: true,
  },
  {
    id: 'space-mono-400',
    file: 'SpaceMono-Regular.ttf',
    family: 'Space Mono',
    style: 'normal',
    weight: '400',
    split: false,
  },
  {
    id: 'space-mono-700',
    file: 'SpaceMono-Bold.ttf',
    family: 'Space Mono',
    style: 'normal',
    weight: '700',
    split: false,
  },
];

const PYTHON = process.env.FONTTOOLS_PYTHON ?? 'python3';

/** The fontTools work, run once per output file. */
const PY = String.raw`
import io, json, sys
from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.varLib import instancer

spec = json.loads(sys.argv[1])

def expand(text):
    out = set()
    for part in text.split(','):
        part = part.strip().replace('U+', '')
        if '-' in part:
            a, b = part.split('-')
            out.update(range(int(a, 16), int(b, 16) + 1))
        else:
            out.add(int(part, 16))
    return out

font = TTFont(spec['source'], lazy=False)

if spec['pinAxes']:
    font = instancer.instantiateVariableFont(
        font, {k: float(v) for k, v in spec['pinAxes'].items()},
        updateFontNames=False, optimize=False,
    )
    # The instancer can return a gvar without an entry for every glyph, and the
    # subsetter indexes that dict by glyph order — it raises KeyError on the
    # first gap. Backfilling is cheaper than not pinning, which costs 83 KB.
    if 'gvar' in font:
        variations = font['gvar'].variations
        for glyph in font.getGlyphOrder():
            variations.setdefault(glyph, [])

options = subset.Options()
options.layout_features = ['*']
options.name_IDs = ['*']       # keep the licence records: name IDs 13 and 14.
options.name_legacy = True
options.notdef_outline = True
options.drop_tables = ['DSIG']
subsetter = subset.Subsetter(options=options)

available = set(font.getBestCmap().keys())
wanted = available if spec['unicodes'] is None else (available & expand(spec['unicodes']))
if not wanted:
    print(json.dumps({'empty': True}))
    sys.exit(0)
subsetter.populate(unicodes=wanted)
subsetter.subset(font)

buffer = io.BytesIO()
font.flavor = 'woff2'
font.save(buffer)
data = buffer.getvalue()
sys.stdout.buffer.write(b'@@BINARY@@' + data)
`;

function buildOne(spec) {
  const result = execFileSync(PYTHON, ['-c', PY, JSON.stringify(spec)], {
    maxBuffer: 64 * 1024 * 1024,
  });
  const marker = Buffer.from('@@BINARY@@');
  const at = result.indexOf(marker);
  if (at === -1) {
    const text = result.toString('utf8');
    if (text.includes('"empty": true')) return null;
    throw new Error(`build-fonts: fontTools produced no woff2 for ${spec.source}\n${text}`);
  }
  return result.subarray(at + marker.length);
}

function main() {
  try {
    execFileSync(PYTHON, ['-c', 'import fontTools, brotli']);
  } catch {
    console.error(
      `build-fonts: ${PYTHON} cannot import fontTools and brotli.\n` +
        `  python3 -m venv .venv && .venv/bin/pip install 'fonttools[woff]'\n` +
        `  FONTTOOLS_PYTHON=.venv/bin/python node apps/web/scripts/build-fonts.mjs`,
    );
    process.exit(1);
  }

  // Rewritten wholesale rather than merged: filenames carry a content hash, so a
  // regeneration leaves the previous hashes orphaned in `public/` where they
  // would be served for ever and counted by nothing.
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const emitted = [];
  for (const face of FACES) {
    const source = join(face.webOnly ? VENDOR_WEB_ONLY : VENDOR, face.file);
    const subsets = face.split
      ? Object.entries(SUBSETS)
      : [['full', Object.values(SUBSETS).join(',')]];

    for (const [subsetName, unicodes] of subsets) {
      const woff2 = buildOne({ source, pinAxes: face.pinAxes ?? null, unicodes });
      if (!woff2) continue;
      const hash = createHash('sha256').update(woff2).digest('hex').slice(0, 8);
      const name = `${face.id}-${subsetName}.${hash}.woff2`;
      writeFileSync(join(OUT_DIR, name), woff2);
      emitted.push({
        file: name,
        family: face.family,
        style: face.style,
        weight: face.weight,
        unicodeRange: unicodes,
        bytes: woff2.length,
      });
      console.log(`  ${name.padEnd(48)} ${woff2.length.toLocaleString()} B`);
    }
  }

  writeFileSync(OUT_MODULE, renderModule(emitted));
  const total = emitted.reduce((n, f) => n + f.bytes, 0);
  console.log(`\n  ${emitted.length} files, ${total.toLocaleString()} B total`);
  console.log(`  → ${OUT_DIR}\n  → ${OUT_MODULE}`);
}

function renderModule(files) {
  const faces = files
    .map(
      (f) => `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};` +
        `font-display:swap;src:url('/fonts/${f.file}') format('woff2');` +
        `unicode-range:${f.unicodeRange}}`,
    )
    .join('\n');

  // The two faces the published report's first screen paints: its standfirst and
  // title are Newsreader, its eyebrow and controls Bricolage. Only the `latin`
  // subsets — preloading `latin-ext` would fetch bytes most pages never render,
  // which is the opposite of what a preload is for.
  const preload = files
    .filter((f) => f.file.includes('-latin.') && f.style === 'normal')
    .map((f) => `/fonts/${f.file}`);

  return `// GENERATED by apps/web/scripts/build-fonts.mjs — do not edit.
//
// Self-hosted, so no reader of this product is announced to a third party in
// order to render its own typography, and so the published report page's
// \`default-src 'none'\` CSP can say \`font-src 'self'\` and name nobody else.
//
// Regenerate after changing packages/typefaces:
//   FONTTOOLS_PYTHON=.venv/bin/python node apps/web/scripts/build-fonts.mjs

export interface FontFile {
  readonly file: string;
  readonly family: string;
  readonly style: string;
  readonly weight: string;
  readonly bytes: number;
}

/** Every woff2 in \`public/fonts\`, in the order the CSS declares them. */
export const FONT_FILES: readonly FontFile[] = ${JSON.stringify(
    files.map(({ file, family, style, weight, bytes }) => ({ file, family, style, weight, bytes })),
    null,
    2,
  )} as const;

/**
 * The \`@font-face\` rules, as a string.
 *
 * A string rather than a stylesheet because the published report page is
 * rendered to HTML by a Route Handler and serves no bundled CSS at all — it gets
 * one inline \`<style>\`, which its CSP already permits. The application chrome
 * imports the same constant, so the two surfaces cannot describe different fonts.
 */
export const FONT_FACE_CSS = ${JSON.stringify(faces)};

/** Worth a \`<link rel="preload">\`: the faces the first screen actually paints. */
export const FONT_PRELOADS: readonly string[] = ${JSON.stringify(preload, null, 2)} as const;
`;
}

main();
