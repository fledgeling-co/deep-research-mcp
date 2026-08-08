# plan-DOS-brand-assets

**Spec:** [`docs/specs/spec-DOS-brand-assets.md`](../specs/spec-DOS-brand-assets.md)
**Tier:** Small — one build script, four assets, two deletions. No product code.

## Shape

One source of truth, `design/brand/build-brand.py`, beside `design/icon/build-icons.py`
and following its grammar: geometry, palette and copy are named constants at the
top, so a later fidelity round is a parameter edit rather than path surgery.

It lives in `design/` rather than in `packages/mcp/assets/` for two reasons. The
published package is npm-managed, ESLint-linted and source-hygiene-checked over
its whole tree, and a build script that is not part of the deployable should not
enter that surface. And this branch is the one item permitted inside
`packages/mcp`, permitted **only for its assets** — keeping the generator outside
means the diff there is four assets changed and two deleted, and nothing else.

The mark is **not re-derived**. `design/icon/icon.svg` is the master; the builder
parses it, prefixes its internal ids, and places it under a transform. One
definition of the corroboration mark, in the file that already owned it.

## Slices

| # | Slice | Done when |
|---|---|---|
| 1 | Outline the type | Both strings render as `<path>` from the OFL fonts, shaped through HarfBuzz so kerning is the font's own, not a guess |
| 2 | Compose `banner.svg` (1280×420) | Tile left carrying the master's ramp and mark; `dossier.` with a proof-red stop; hairline rule; mono install chip; two tagline lines. No `<image>`, no `font-family` |
| 3 | Compose the social preview (1280×640) | Same vocabulary, GitHub's card proportions, content inside the safe area |
| 4 | Rasterise | `banner.png` 1280×420, `banner@2x.png` 2560×840, `social-preview.png` 1280×640, all from the SVGs via `rsvg-convert` |
| 5 | Retire the generator | `build-wax.mjs` and `wax-path.txt` deleted |
| 6 | Verify | Rendered read of every asset; colour census against the tokens; `npm pack --dry-run` unchanged; `packages/mcp` gate green at 2,684 |

## What could go wrong, and the guard

- **A font-dependent SVG.** Guarded by outlining every glyph and asserting the
  emitted SVG contains no `font-family` and no `<text>`.
- **Rasteriser disagreeing with the browser.** Outlined type plus plain shapes
  means there is nothing left for a text engine to disagree about. Checked by
  rendering the same SVG through `rsvg-convert` and reading the result.
- **An asset entering the npm tarball.** `files` names `assets/icon.svg` and not
  the banner; `npm pack --dry-run` is compared before and after.
- **Believing a clean colour census.** The census is run over the rasterised PNG
  rather than over the SVG source, because the source cannot tell you what a
  gradient, a vignette and a rim light actually resolved to.

## Not done here

The icon's `PROOF = "#C43A2B"`, which is not what `oklch(52% 0.19 27)` resolves to
— that is `DOS-icon-fidelity`'s surface. Reported, not fixed.
