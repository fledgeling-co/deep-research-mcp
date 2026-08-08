# spec-DOS-icon-fidelity — material pass on the corroboration mark

**Brief:** `docs/features-to-triage/DOS-icon-fidelity.md`
**Surface:** design asset (macos · ios · web)
**Pipeline:** logic-only — no product code, no app target, no test suite
**Priority:** P2
**Status:** In review
**Branch:** `feature/DOS-icon-fidelity`

## The gap, precisely

`design/icon/icon.svg` is direction B, the corroboration mark: three overlapping
discs whose triple intersection — and only the triple intersection — is
proof-red. It scored 11/12 on the create-mac-icon rubric with no failure on the
non-negotiables, and it ships.

It was hand-authored only. `design/icon/audit.html` states this itself under
"Known gaps in this audit": Engine B (Arrow SVG) and Engine C (raster material
reference) were never run, no fidelity loop scored the master against a raster
target, and no blind judge panel was run. `design/DESIGN.md` §6 carries the same
admission as a recorded liability.

That matters because of the skill's one repeated measured finding: at equal
audit scores a hand-authored SVG master wins composition and 16px survival and
**loses material** — volumetric shading, lighting, translucency — to a diffusion
raster. Looking at the render confirms it. Each disc is a flat 13% ink fill with
a 12px stroke. There is no rim light, no inner gradient, no gel volume, no
readable contact shadow. Beside `apple-28` (Photos), whose petals carry a
specular top-edge rim, an inner bloom and a multiply-blended overlap, ours reads
as a diagram of the idea rather than an object.

## What this item is, and is not

**Is:** a re-materialisation. Device #19 from the skill's bank — keep the
silhouette exactly, swap the material. The composition is settled and is
authoritative in DESIGN.md §6; nothing here re-opens it.

**Is not:** a redesign. The three-disc geometry, the confinement of the accent
to the triple intersection, the porcelain register and the ink/proof palette are
all fixed by the design contract. A round that moves them has exceeded this
spec.

## Acceptance criteria

1. **Engine B run.** An independent Arrow SVG take exists at
   `design/icon/engine-b-arrow.svg`, generated from the spec-as-brief, kept as
   an alternate whatever it scores. Winning shapes may be salvaged into the
   master; the take itself never ships.
2. **Engine C run.** One or two raster takes exist under `design/icon/`,
   generated against **same-register exemplars** from the create-mac-icon
   `apple-2026` corpus passed as `referenceImages`. The winner is the fidelity
   reference. A raster never ships as the master — it re-creates rubric
   failure #10.
3. **The bounded loop ran.** `fidelity.py structure` passes, `score` runs at
   1024/256/128/32/16 against the reference, and the loop runs one edit class
   per round under the schedule in `references/fidelity-loop.md` until the gate
   stops accepting or the material gap closes. Round state on disk under
   `design/icon/runs/rNN/`.
4. **The rubric still passes.** ≥10/12 with zero failures on checks 1–4, scored
   against the final master's actual renders. **The rubric outranks the gate**:
   a reference can itself fail checks the master passes, so converging on it can
   drag the master below the floor. Where they disagree the gate is information
   and the rubric decides.
5. **A blind panel was run and outranks a run of gate ACCEPTs.** Judges see only
   renders — never the SVG source, the build script, or which take is the
   candidate. The shipped artifact is the best *panel-won* checkpoint, not the
   latest gate-accepted one.
6. **`design/icon/audit.html` re-rendered** with the final master and an explicit
   before/after row, and its "known gaps" block updated to say what was actually
   run rather than what was skipped.
7. **The menu bar template still inverts correctly at 16pt and 18pt.** It is a
   template image — one colour, alpha only — and macOS tints it. Verified on
   both a light and a dark menu bar strip at both point sizes.
8. **Any construction the loop confirms is appended** to the skill's
   `references/material-recipes.md`, with the fixture it came from.
9. **DESIGN.md §6's recorded liability is corrected** to state what is now true.
   Leaving a closed liability written as open is its own defect.

## Constraints inherited from the fleet

- **Anthropic-only.** No codex, no cursor-agent, no third-party judge family.
  The blind panel runs Claude-family judges in independent blinded harnesses.
  Logged as `codex: opted out`.
- **`packages/mcp` is off limits.** `packages/mcp/assets/` carries a copy of the
  mark and `DOS-brand-assets` owns it. This item does not touch it; the diff is
  verified.
- The master is authored **through the build script**. Geometry and material are
  named constants in `design/icon/build-icons.py`; every round is a parameter
  edit, never path surgery in the emitted SVG.

## Assumptions, stated

- **The palette stays neutral+proof.** Photos gets its material read partly from
  eight saturated hues. Ours cannot: DESIGN.md fixes ≤2 hue families with the
  accent reserved for the focal, and the discs are ink. The material therefore
  has to come from *value* — rim light, inner ramp, occlusion, contact shadow —
  which is the smoked-glass / charcoal-register move, not the candy-gel one.
  A raster reference that solves the material by adding hue is a reference the
  rubric overrules.
- **This is a decorative icon, not an Icon Composer package.** It is rendered to
  PNG by things that are not macOS — the audit sheet, the README, the web
  client — so the material must be in the file. The Icon Composer rule (author
  flat, let the system apply glass) is the opposite rule and does not apply.
  The menu-bar template is the separate, genuinely flat artifact.
- The engines are billed image-generation calls. They send a prose brief and
  Apple's public corpus captures — not repository source.

## What could make this fail

- The triple-intersection core becoming a glyph under a material pass. §6
  forbids it and the audit already flags check 12 as `watch`. Any round that
  puts a highlight through the core in a way that shapes it into a letterform or
  numeral is rejected on the rubric regardless of its composite.
- Converging on a reference whose own figure–ground is weaker than the master's,
  which lowers 32/16px legibility to buy similarity. The loop's `self_contrast`
  floor catches gross collapse only; the panel is the authority on localised
  flattening.

## Progress — what was delivered, 2026-08-09

Every acceptance criterion above is met except #8, which is staged rather than
applied and is the one deferred item.

| # | Criterion | Outcome |
|---|---|---|
| 1 | Engine B run | `design/icon/engine-b-arrow.svg` — real Arrow vector. Loses on rubric #1: bakes a corner mask and a drop shadow. Kept, not salvaged. |
| 2 | Engine C run | Three rasters against four `apple-2026` exemplars. **C2 is the reference**, chosen on probe measurements. C3 rejected despite the closest geometry — 1.11:1 disc-to-ground would have dragged #7 below the master's own. |
| 3 | The bounded loop ran | `structure` PASS after slice 1, seven rounds under the schedule, one edit class each, state on disk at `design/icon/runs/r00…r07/`. |
| 4 | Rubric still passes | **11/12, unchanged, #12 still a watch.** Six checks measurably stronger, none regressed. The rubric was never what was broken. |
| 5 | Blind panel, and it outranks the gate | Five Claude judges, renders only. Baseline vs final **5–0**, including a position-flipped control. r04/r05 and r06/r07 both **tie 4–0**. |
| 6 | `audit.html` re-rendered | New "material pass" card with before/after at five sizes, both measurement tables, the four engine takes scored, and a rewritten gaps block. |
| 7 | Menu-bar template inverts at 16pt and 18pt | Verified on light and dark strips at 1× and 2×. Alpha coverage 16.1–16.6% across all four rasters. |
| 8 | `material-recipes.md` addition | **Deferred.** Four confirmed constructions written to `design/icon/material-recipe-addition.md`; not appended, because the skill lives in `~/Dev/fledgeling-plugins`, outside this fleet, on a dirty main branch. |
| 9 | DESIGN.md §6 liability corrected | Closed with its numbers, and one honestly-new liability recorded in its place. |

**The measured result.**

| | before | after |
|---|---|---|
| composite @1024 — the material gap | 0.5502 | 0.6036 |
| composite @16 | 0.8300 | 0.8822 |
| self-contrast @32 / @16 | 0.384 / 0.355 | 0.524 / 0.517 |
| mark body vs tile, median | 1.58:1 | 2.86:1 |
| mark body, share clearing 3:1 | 16.3% | 48.0% |
| outline vs tile, median round the circle | 8.06:1 | 9.13:1 |
| accent vs its neighbours @16 | 2.20:1 | **1.51:1** |

**The one thing that got worse, and why it was taken.** Deepening the overlaps
moved the regions around the accent from light to dark, so the accent lost most
of its luminance separation while keeping its chroma. A sweep during r03 found
the mechanism exactly: accent-to-neighbour contrast passes through 1.00 — total
grayscale disappearance — at ramp 0.26 / blend 0.21, and every path from the old
values to the reference crosses that null. The far side was chosen because it is
where both usable rasters and the era's overlap grammar put it. The cost is
stated in DESIGN.md §6 rather than left in a run directory.

**What is still unmeasured.** No human has reviewed it — `review_sheet.py` was
not run, and the loop's own ordering is gate < panel < human. The panel is five
judges of one family, because this fleet is Anthropic-only. LPIPS did not run
(no torch), so every score is the `numpy` tier and `score.json` records it.
