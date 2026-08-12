// Fails if the icon generator's proof-red stops agreeing with the design
// contract. Wired into this package's `check` script, which the root turbo gate
// already runs (`typecheck` dependsOn `build` + `check`).
//
// Why here. The fact under test is a CROSS-FILE agreement between a Python
// generator, a CSS custom property and a design document — no single package's
// test suite naturally owns it, and the repo has no Python test runner. This
// package is already the repo's home for "a generated thing drifted from its
// source", and `--check` is the idiom the gate knows.
//
// Why it recomputes instead of asserting a literal. `design/icon/build-icons.py`
// carried `PROOF = "#C43A2B"` under a comment reading `oklch(52% 0.19 27)` for
// two rounds. The comment was right and the value was wrong, and because the
// comment asserted the correct provenance every reader CONFIRMED rather than
// checked. A check that hardcodes `#BE2323` as the expected answer is that same
// instrument one level up: it would report a fact about itself. This one does
// the conversion, so it also catches someone changing the oklch and leaving the
// hex, which is the same defect in the other direction.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { light } from './src/tokens.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GENERATOR = join(REPO, 'design', 'icon', 'build-icons.py');
const DESIGN_MD = join(REPO, 'design', 'DESIGN.md');
const ICON_DIR = join(REPO, 'design', 'icon');

const failures = [];
const fail = (msg) => failures.push(msg);

/**
 * OKLCh -> sRGB hex, via Ottosson's published OKLab matrices.
 *
 * Returns null when the colour is outside the sRGB gamut. That is not a
 * failure case to paper over: `--proof-deep` (`oklch(44% 0.18 27)`) really is
 * out of gamut — its green channel comes out negative — so no hex "is" it and
 * the generator's `#A62E22` is a chosen companion rather than a conversion.
 * Only in-gamut tokens can be checked this way, and the caller must say so.
 */
function oklchToHex(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);

  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;

  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];

  if (linear.some((v) => v < -1e-6 || v > 1 + 1e-6)) return null;

  const encode = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return (
    '#' +
    linear
      .map((v) =>
        Math.round(encode(Math.min(1, Math.max(0, v))) * 255)
          .toString(16)
          .padStart(2, '0')
          .toUpperCase(),
      )
      .join('')
  );
}

// ── 1. the generator's constant agrees with the oklch beside it ──────────────
const generator = readFileSync(GENERATOR, 'utf8');
const proofLine = generator.match(
  /^PROOF\s*=\s*"(#[0-9A-Fa-f]{6})"\s*#\s*oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)/m,
);

if (!proofLine) {
  fail(
    `design/icon/build-icons.py: no PROOF line of the form\n` +
      `    PROOF = "#RRGGBB"   # oklch(L% C H)\n` +
      `  The constant must state the oklch it came from, on its own line, so this\n` +
      `  check can re-derive it. If the format changed deliberately, update the\n` +
      `  regex here in the same commit.`,
  );
} else {
  const [, declared, L, C, H] = proofLine;
  const derived = oklchToHex(Number(L) / 100, Number(C), Number(H));

  if (derived === null) {
    fail(
      `design/icon/build-icons.py: PROOF's oklch(${L}% ${C} ${H}) is outside the\n` +
        `  sRGB gamut, so no hex resolves it. An accent that cannot be rendered\n` +
        `  exactly is a design-contract decision, not a constant to pick.`,
    );
  } else if (derived.toUpperCase() !== declared.toUpperCase()) {
    fail(
      `design/icon/build-icons.py: PROOF is ${declared.toUpperCase()} but its own comment says\n` +
        `  oklch(${L}% ${C} ${H}), which resolves to ${derived}.\n` +
        `  Every icon the script emits carries whichever one is wrong.`,
    );
  }

  // ── 2. …and with the design contract's normative prose ─────────────────────
  // DESIGN.md §2 says the same thing twice: an inline gloss beside the `:root`
  // declaration, and a sentence stating the resolved value. Both are checked.
  // Anchoring to the sentence alone is what let the gloss drift in the first
  // place — it read `≈ #C43A2B` while the sentence 55 lines below said
  // `#BE2323`, and that gloss is where the generator's wrong constant was
  // copied from. A check that reads only the half that was right would report
  // "consistent across DESIGN.md" while the half that seeds the defect drifts.
  const designMd = readFileSync(DESIGN_MD, 'utf8');
  const stated = designMd.match(/`--proof`\s+resolves\s+to\s+sRGB\s*`(#[0-9A-Fa-f]{6})`/i);

  if (!stated) {
    fail(
      `design/DESIGN.md: could not find the sentence stating what --proof resolves to.\n` +
        `  That sentence is the contract's normative statement of the accent and this\n` +
        `  check is anchored to it. If §2 was reworded, re-anchor here in the same commit.`,
    );
  } else if (stated[1].toUpperCase() !== declared.toUpperCase()) {
    fail(
      `design/icon/build-icons.py PROOF is ${declared.toUpperCase()}, but design/DESIGN.md §2\n` +
        `  states --proof resolves to ${stated[1].toUpperCase()}. DESIGN.md is authoritative.`,
    );
  }

  const gloss = designMd.match(
    /^\s*--proof:\s*oklch\([^)]*\);\s*\/\*\s*[≈=]?\s*(#[0-9A-Fa-f]{6})\s*\*\//m,
  );

  if (!gloss) {
    fail(
      `design/DESIGN.md: the --proof declaration in §2 no longer carries an inline\n` +
        `  hex gloss this check can read. That gloss is where build-icons.py's constant\n` +
        `  was copied from, so it is checked deliberately rather than ignored. If §2\n` +
        `  dropped it on purpose, delete this block in the same commit.`,
    );
  } else if (gloss[1].toUpperCase() !== declared.toUpperCase()) {
    fail(
      `design/DESIGN.md §2's inline gloss beside --proof says ${gloss[1].toUpperCase()},\n` +
        `  but the same file states it resolves to ${declared.toUpperCase()}. §2 contradicts\n` +
        `  itself, and the gloss is the line a reader copies. Make them agree.`,
    );
  }

  // ── 3. …and with this package's own token ──────────────────────────────────
  const tokenOklch = String(light.proof).match(
    /oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)/,
  );
  if (!tokenOklch) {
    fail(`src/tokens.mjs: light.proof is not an oklch() value (${light.proof}).`);
  } else {
    const [, tL, tC, tH] = tokenOklch;
    if (tL !== L || tC !== C || tH !== H) {
      fail(
        `src/tokens.mjs light.proof is oklch(${tL}% ${tC} ${tH}) but\n` +
          `  design/icon/build-icons.py PROOF cites oklch(${L}% ${C} ${H}).\n` +
          `  The icon and the UI would render different accents.`,
      );
    }
  }

  // ── 4. …and no committed icon artifact paints anything else ────────────────
  // The constant being right is not the same as the artifacts being rebuilt:
  // the drift shipped for two rounds inside PNGs and SVGs whose source had
  // already been read and approved. `before-corroboration.svg` is exempt — it
  // is the audit sheet's historical "before" pane and repainting it would show
  // a state that never shipped.
  const generated = [
    'icon.svg',
    'direction-a-marked-stack.svg',
    'direction-b-corroboration.svg',
    'direction-c-registry-rule.svg',
  ];
  const allowed = new Set([declared.toUpperCase()]);
  const deep = generator.match(/^PROOF_DEEP\s*=\s*"(#[0-9A-Fa-f]{6})"/m);
  if (deep) allowed.add(deep[1].toUpperCase());

  for (const name of generated) {
    let svg;
    try {
      svg = readFileSync(join(ICON_DIR, name), 'utf8');
    } catch {
      fail(`design/icon/${name} is missing — run: python3 design/icon/build-icons.py`);
      continue;
    }
    for (const found of new Set(svg.match(/#[0-9A-Fa-f]{6}/g) ?? [])) {
      const hex = found.toUpperCase();
      // Only reds are in scope; the tile's neutrals are geometry, not accent.
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const isRed = r > 100 && r - Math.max(g, b) > 50;
      if (isRed && !allowed.has(hex)) {
        fail(
          `design/icon/${name} paints ${hex}, which the generator does not define.\n` +
            `  The artifact is stale — run: python3 design/icon/build-icons.py`,
        );
      }
    }
  }
}

if (failures.length > 0) {
  console.error('proof-red drift:\n');
  for (const f of failures) console.error('  ' + f + '\n');
  process.exit(1);
}
console.log('proof-red is consistent across build-icons.py, DESIGN.md and tokens.mjs');
