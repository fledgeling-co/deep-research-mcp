// SINGLE source of design tokens (BP §22). Every downstream copy (tokens.css,
// native token structs) is GENERATED from this file — never hand-edit those.
//
// Values are `design/DESIGN.md` verbatim, cross-checked against the `:root` and
// `[data-theme="dark"]` blocks of `design/mocks/html/dossier-pairing-mock.html`.
// DESIGN.md is authoritative on pixels and states plainly that it is derived,
// not invented: nothing here may be chosen. If a value looks wrong, it is wrong
// in DESIGN.md and is fixed there, because fixing it at a call site leaves the
// next screen to rediscover it.

/**
 * Light is the identity — "paper is the identity" (DESIGN.md §1). Everything
 * else is an override on top of these.
 */
export const light = {
  // Paper — cool-toned, never cream.
  paper: '#FBFBF9',
  'paper-shade': '#F4F4F1',
  'paper-deep': '#ECECE8',

  // Ink — graphite, not pure black.
  ink: '#17181A',
  'ink-secondary': '#43464B',
  // #63676D, not the inherited #6E7278: the old value was AA on --paper ONLY
  // (4.67) and failed on shade, deep and all four washes. This one measures
  // 4.80-5.49 everywhere. --ink-faint was within one percent of it and the
  // distinction was doing no work, so the two now carry the same value.
  'ink-muted': '#63676D',
  'ink-faint': '#63676D',

  // Proof red — THE accent, the editor's pen. Resolves to sRGB #BE2323;
  // white on it measures 6.08:1.
  proof: 'oklch(52% 0.19 27)',
  'proof-deep': 'oklch(44% 0.18 27)',
  'proof-wash': 'oklch(96% 0.02 27)',
  // Text ON a proof-red fill, and the SAME value in both schemes.
  //
  // The red fill is a red fill in dark mode too, so its label must not follow
  // the scheme: `--paper` was being used for it, which is #FBFBF9 in light and
  // #131416 in dark — near-black text on a red button, measured at 3.96:1 by
  // the DOS-auth-billing contrast probe. The figure to quote is THIS token's,
  // not white's: #FBFBF9 measures 5.87 on light --proof and 4.69 on dark
  // --proof. White's 6.08 and 4.65 describe a pair DESIGN.md §2 forbids, and
  // quoting them is how dark --proof was signed off at 4.65 while painting 4.49.
  'on-proof': '#FBFBF9',

  // Highlighter — annotation only. Never a badge, chart series or confidence mark.
  hilite: 'oklch(92% 0.12 95)',
  'hilite-edge': 'oklch(70% 0.13 85)',

  rule: 'rgba(23, 24, 26, .10)',
  'rule-strong': 'rgba(23, 24, 26, .22)',

  // Semantic — always paired with an icon or a label, never colour alone.
  ok: '#1F7A4D',
  'ok-wash': '#E8F3ED',
  warn: '#9A6A15',
  'warn-wash': '#F8F0DD',
  error: '#B3261E',
  'error-wash': '#F9E9E7',
  info: '#2B5A9E',
  'info-wash': '#E9EFF8',

  // Text tones for use ON a semantic wash. The base semantic colours are sized
  // for borders, dots and icons; as small text on their own wash they fall
  // under 4.5:1 (--warn on --warn-wash measures 4.16).
  'warn-ink': '#7C540C',
  'error-ink': '#94180F',
  'info-ink': '#1F4880',

  // The one dim tone legible inside the dark terminal block. --ink-muted on
  // #17181A measures 3.67 and must not be used there.
  'term-dim': '#8B8F95',

  shadow: '0 12px 32px rgba(23, 24, 26, .14)',
};

/**
 * The full ink-inverted scheme. It ships because these apps sit open for the
 * 4-60 minutes a run takes, often at night.
 *
 * No longer inherited-but-unseen: the dark scheme was rendered for the first
 * time on 8 August 2026 and was broken — 141 real contrast failures across six
 * mocks. It is fixed here and in the mocks, and the lesson is worth keeping: a
 * token block that has never been rendered is not a design, it is a guess with
 * syntax.
 */
export const dark = {
  paper: '#131416',
  'paper-shade': '#1B1C1F',
  'paper-deep': '#222327',

  ink: '#ECEDEE',
  'ink-secondary': '#B9BCC0',
  'ink-muted': '#8B8F95',
  // #8A8E94, not the inherited #7C8085. That value was captured from DESIGN.md
  // BEFORE the dark-scheme repair and measures 4.29 on --paper-shade and 3.95
  // on --paper-deep — under AA on two of the three dark surfaces it is used on.
  // Shipping it here would be worse than the original bug: tokens.css is
  // GENERATED from this file, so every dark surface would inherit the failure
  // from a file nobody hand-edits.
  'ink-faint': '#8A8E94',

  proof: 'oklch(57% 0.17 27)',
  // DESIGN.md's dark block omits --proof-deep; the pairing mock supplies it,
  // and a button with no hover tone is not a shippable button.
  'proof-deep': 'oklch(52% 0.16 27)',
  'proof-wash': 'oklch(28% 0.05 27)',
  // Deliberately identical to the light value. Restated rather than inherited
  // so the dark block reads as a decision instead of an omission — the failure
  // mode this whole dark block was rewritten to fix.
  'on-proof': '#FBFBF9',

  hilite: 'oklch(38% 0.09 95)',
  'hilite-edge': 'oklch(60% 0.11 85)',

  rule: 'rgba(236, 237, 238, .12)',
  'rule-strong': 'rgba(236, 237, 238, .24)',

  ok: '#4FB07E',
  'ok-wash': '#17281F',
  warn: '#C79A45',
  'warn-wash': '#2A2313',
  error: '#D8695F',
  'error-wash': '#2C1614',
  info: '#7CA6DE',
  'info-wash': '#16202E',

  // On the dark washes the LIGHT *-ink tones invert to ~1.6:1. The dark
  // scheme's own semantic colours already clear AA on their washes, so the
  // tone tokens collapse onto them here rather than carrying a second value.
  'warn-ink': '#C79A45',
  'error-ink': '#D8695F',
  'info-ink': '#7CA6DE',

  'term-dim': '#8B8F95',

  shadow: '0 12px 32px rgba(0, 0, 0, .5)',
};

/**
 * Three faces, strict roles (DESIGN.md §3). No serif in chrome; no grotesk in
 * the reading column. That separation is what keeps the two registers legible
 * as registers.
 */
export const font = {
  sans: '"Bricolage Grotesque", "Albert Sans", ui-sans-serif, system-ui, sans-serif',
  mono: '"Space Mono", ui-monospace, Menlo, monospace',
  reading: '"Newsreader", ui-serif, Georgia, serif',
};

/** The type scale in px, named by value so a call site cannot invent a size. */
export const text = {
  '12': '12px',
  '13-5': '13.5px',
  '15': '15px',
  '17': '17px',
  '20': '20px',
  '25': '25px',
  '32': '32px',
  '44': '44px',
};

/** 4px base (DESIGN.md §4). */
export const space = {
  1: '4px',
  2: '8px',
  3: '12px',
  4: '16px',
  6: '24px',
  8: '32px',
  12: '48px',
  16: '64px',
  24: '96px',
};

/**
 * Soft-rounded, and deliberately divergent from the marketing site's 0px
 * buttons: the site is a document and can be hard-edged; an app people sit in
 * all day reads cold that way. The precision lives in the hairlines and the
 * mono, not in sharp corners.
 */
export const radius = {
  control: '8px',
  menu: '10px',
  card: '14px',
  panel: '20px',
  pill: '999px',
};

/**
 * Quiet, with one spring. State changes only — no entrance choreography.
 * Keys are full custom-property names and take no prefix: every mock writes
 * `--ease`, and a token the mocks cannot be read against is not a contract.
 */
export const motion = {
  ease: 'cubic-bezier(.3, .7, .4, 1)',
  'motion-fast': '160ms',
  'motion-slow': '220ms',
};

/**
 * Grouped for the generator. Colour is the only group that varies by scheme, so
 * it is the only one that appears in the `[data-theme="dark"]` block.
 */
export const tokens = { light, dark, font, text, space, radius, motion };
