# DOS-icon-fidelity — material pass on the corroboration mark

**Surface:** macos | ios | web
**Pipeline:** logic-only (design asset)
**Priority:** P2
**Source:** self-declared gap in design/icon/audit.html and DESIGN.md §6

## What

Run the two icon engines that were skipped and close the material gap on the
shipped master: an independent Arrow SVG take (Engine B), one or two raster takes
against same-register exemplars from the macOS 26 corpus (Engine C), then the
bounded `fidelity.py` loop scoring the master against the raster reference at
five sizes until the gate stops accepting.

## Why

The mark scored 11/12 and passes every non-negotiable check, but it was
hand-authored only. The skill's own measured finding is that hand-authored SVG
masters win composition and 16px survival and **lose material** — volumetric
shading, lighting, translucency — to diffusion rasters at equal audit scores.
Nothing has scored this master against a raster target, so its material read is
its weakest property and that is stated rather than hidden in both the audit
sheet and DESIGN.md.

## Acceptance sketch

- A raster reference exists and the master is scored against it at five sizes.
- The 12-point rubric still passes after the loop — the rubric outranks the gate,
  and converging on a reference can drag a master below the floor.
- `design/icon/audit.html` is re-rendered with the final master and a before/after
  row.
- The menu bar template still inverts correctly at 16pt and 18pt.
- Any new construction the loop confirms is appended to the skill's
  `material-recipes.md`.

## Open questions

- Whether the triple-intersection core survives a material pass without becoming
  a glyph, which §6 forbids.
