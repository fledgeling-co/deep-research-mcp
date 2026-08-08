# DOS-typefaces — the three faces are specified and absent

**Surface:** macos | ios | web
**Pipeline:** native / logic-only
**Priority:** P1
**Source:** Sentinel review during `DOS-macos-shell`, 8 August 2026

## What

`design/DESIGN.md` §10 says: *"Bundle Bricolage Grotesque, Space Mono and
Newsreader in the app targets; do not rely on them being installed."* There are
**no font files in this repository** — not one `.ttf`, `.otf` or `.woff`. The
instruction cannot be carried out as written.

This item obtains the three families, settles their licensing for the ways this
product ships them, adds them to the repo, and wires them into each target.

## Why

The typography is not decoration here. DESIGN.md §3 assigns the three faces
strict, non-interchangeable roles — grotesk for chrome, mono for every number,
serif for the reading register — and states that *"no serif in the chrome; no
grotesk body text in the reading column"* is what keeps the two registers legible
as registers. Falling back to system faces collapses that distinction and the
apps stop looking like the product.

The mocks all load from Google Fonts, so they render correctly and hide the
problem. A native target has no such fallback: it renders in SF Pro and looks
like a different application.

The `DOS-macos-shell` Sentinel review caught this as a feasibility finding and
recorded it as deferred rather than quietly shipping system fonts. It is filed
here so it does not stay inside one feature's spec.

## Why it is not just "download three fonts"

All three are open-licensed (SIL OFL at the time of writing, unverified here),
but the OFL has obligations that differ by how a product ships a face:

- Bundling inside a **macOS app** and inside an **iOS app binary** are different
  distributions and each needs checking.
- The App Store submission carries its own font-embedding expectations.
- A variable-font build behaves differently from static instances, and
  Bricolage Grotesque and Newsreader are both variable families with optical
  sizing that DESIGN.md relies on (`opsz`).

## Acceptance sketch

- The three families exist in the repo with their licence files, and the licence
  is checked rather than assumed — record what was verified and on what date.
- A native target renders the correct face with the system fonts unavailable to
  it, asserted by a test rather than by looking at a screenshot.
- Mono renders every number in the product; the reading register renders serif;
  chrome renders grotesk. Verified per surface.
- Optical sizing works where DESIGN.md relies on it.
- Web uses self-hosted files rather than the Google Fonts CDN, so the app has no
  third-party runtime dependency for its own identity.

## Open questions

- Whether to ship static instances or variable fonts on native, and whether the
  size cost of variable is worth the optical sizing.
- Whether the marketing site and the app should share one self-hosted set.
