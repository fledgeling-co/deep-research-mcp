# plan-DOS-icon-proof-value

**Spec:** `docs/specs/spec-DOS-icon-proof-value.md` · **Tier:** Small
**Branch:** `feature/DOS-icon-proof-value`

The conversion is already verified in the spec §2. This plan is the build order.

## Slice 1 — the constant and the greys

`design/icon/build-icons.py`, the palette block only:

- `PROOF` → `#BE2323`, comment keeps naming `oklch(52% 0.19 27)` and now agrees.
- `INK_MUTED` → `#63676D`. DESIGN.md §2 retired `#6E7278` (AA on `--paper` only,
  4.67; fails on shade, deep and every wash). The constant is currently **unused
  by any emitted path** — a grep of the file shows no reference — so this is a
  source-hygiene fix with zero pixel effect. Stated rather than assumed, because
  "unused" is the reason it is safe to change in the same pass.
- `PROOF_DEEP` is **not** touched. Out of gamut ⇒ no exact hex exists ⇒ `#A62E22`
  is a choice, not a botched conversion (spec §6 F2).

## Slice 2 — make the rasters reproducible

The 11 PNGs under `design/icon/` have **no generator**: their provenance is a
remembered `rsvg-convert` command. That is the same defect class as the one
being fixed — an artifact whose derivation is not in the tree — so the fix is to
emit them from the script rather than by hand.

Mirror `design/brand/build-brand.py`'s existing `rasterise()` helper (same tool,
same repo convention). Sizes taken from what is committed today, so the set does
not change: icon at 16/32/64/128/256/512/1024, template at 16/18/32/36.

## Slice 3 — regenerate

`python3 design/icon/build-icons.py` → 8 SVGs + 11 PNGs.

Then **measure**, don't assume:

- no `design/icon/*.svg` contains `#C43A2B`;
- `icon-1024.png`'s core measures the brand red (it currently paints ≈`#C43E2F`,
  the drifted red modulated by the `coreshade` gradient, so the expected value is
  `#BE2323` similarly modulated — assert the hue/■ family, not an exact pixel);
- the four template PNGs stay alpha-only. Measured before the change: one
  distinct RGB `(0,0,0)` among opaque pixels in all four. Re-measure after.

## Slice 4 — the audit sheet

`design/icon/audit.html` line 9–10: `--proof` `#C43A2B` → `#BE2323`, `--muted`
`#6E7278` → `#63676D`, `--faint` `#6E7175` → `#63676D`. The sheet's imagery is
`<img src="…svg">` by relative path, so Slice 3 re-renders it automatically;
only the sheet's own chrome tokens are baked and need editing.

## Slice 5 — stop the checker blessing the drift

`design/brand/verify-brand.py`'s `SANCTIONED_REDS` currently lists `#C43A2B`
as legitimate ("the icon master, as shipped"). Once Slice 1 lands that is false,
and a checker that sanctions the value it exists to catch is the brief's own
complaint one level up. Remove the entry; keep `#BE2323`.

Note it is **informational output only** — `failures` is never incremented from
this dict — so removing the entry cannot break the run. `build-brand.py`'s
docstring (lines 22–27) asserts the icon carries the drift; correct it.

`build-brand.py` writes into `packages/mcp/assets/`, which is **off limits this
wave**, so it is **not re-run**. Its outputs stay stale by instruction, and that
is reported rather than silently accepted.

## Slice 6 — the check

New `packages/design-tokens/check-proof-red.mjs`, wired into that package's
existing `check` script (already in the gate via
`typecheck: { dependsOn: ["build", "check"] }`).

It **re-derives** OKLCh→sRGB in code rather than storing an expected hex, so it
catches a change to the oklch as well as to the constant. Four assertions, per
spec §5. Then **prove it fails**: revert the constant in a scratch copy, run,
confirm non-zero exit, restore.

## Gates

`pnpm exec turbo run lint typecheck build test --force`. Assert `Cached:  0
cached`. Baseline 24/24; api 1221, contract 698, web 427, admin 57, app-mcp 255.

Contention discriminator: if failures are all `Exceeded timeout of 5000 ms for a
hook` and none is an assertion, re-run the package alone or with
`--concurrency=1` to prove it. Never raise a timeout.

`packages/mcp` must show **0 diff lines** at the end.
