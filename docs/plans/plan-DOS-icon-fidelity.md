# plan-DOS-icon-fidelity — five parameter rounds, one edit class each

**Spec:** `docs/specs/spec-DOS-icon-fidelity.md`
**Branch:** `feature/DOS-icon-fidelity`
**Working dir:** `design/icon/`

## What the measurement already established

Before any round, five probes at fixed points in the 1024 frame, alpha
composited over the harness's neutral ground exactly as `fidelity.py` does:

| take | ground_top | top_disc | pair_lens | disc:ground |
|---|---|---|---|---|
| **master** | 0.956 | 0.800 | **0.559** | **1.18** |
| B · Arrow | 0.926 | 0.678 | 0.541 | 1.34 |
| C1 raster | 0.966 | 0.703 | 0.221 | 1.35 |
| **C2 raster — the reference** | 0.959 | 0.678 | **0.202** | **1.39** |
| C3 raster | 0.965 | 0.868 | 0.499 | 1.11 |

Three things follow, and they set the whole schedule:

1. **The authored overlap is the gap.** Both usable references multiply their
   two-way overlaps down to ~0.20. Ours sits at 0.559. Grammar #5 calls authored
   overlap "the signature craft moment" of the era and names it as the thing a
   flattened raster cannot fake — and it is the one our mark is *about*. This is
   the largest single deficit and it is also the most on-brief.
2. **The disc fill is doing no work.** At 1.18:1 against its own ground the fill
   is nearly invisible; the 12px ink stroke is carrying the entire read, so the
   mark is line art wearing the description of planes. The audit sheet scored
   #7 `pass` — that mark was about the stroke, and the fill was never measured.
3. **C3 is rejected as the reference despite having the closest geometry.** At
   1.11:1 it is *less* separated than the master. Converging on it would lower
   rubric #7 to buy composite. Caught by the table rather than by four rounds.

## The structure gate fails today

```
$ python3 fidelity.py structure --candidate icon.svg
{ "paths": 2, "gradients": 3, "filters": 1, "groups_named": 0, "bytes": 10573 }
FAIL
  - fewer than 2 named <g> layers: the layer plan (bg/mid/fg/highlight) is missing
```

The shipped master carries no named layer groups. The audit scored #10 (variant
robustness) `pass`, which was a judgement about identity living in shape and
value — still true — but the file does not carry the layer plan that maps onto
Icon Composer, and the loop refuses to score a candidate that fails structure.
Fixing it is slice 1 and is expected to be visually inert.

## Scope, stated once

Composition is settled and authoritative in DESIGN.md §6. **Coarse structure
(round class 1) is out of scope for every round in this plan** — no change to
disc radius, spacing, arrangement, or the size of the triple intersection. The
reference's core is a third the area of ours and its discs overlap more
shallowly; both differences are geometry, both stay. The absolute composite is
therefore not meaningful against this reference. **Round-to-round delta is**,
because geometry is held constant across rounds, and that is what the gate
compares.

## The contrast budget, stated up front

The loop's documented failure is spending a round converging ground contrast and
tripping the legibility floor. So, explicitly:

- Master self-contrast spread and the reference's are both recorded at baseline.
- **Rounds may darken the overlaps and the disc fill. Rounds may not lighten
  them toward the reference's ground.** The reference is a source of
  *construction*, not of *values*.
- The proof-red core's area is fixed. Its material may change; its extent may
  not.

## Slices

| # | Slice | Edit class | Exit check |
|---|---|---|---|
| 1 | Named layer plan `bg`/`mid`/`fg`/`highlight` in the build script | structural | `structure` PASS, render hash unchanged |
| 2 | Baseline score `runs/r00` against C2 at 1024/256/128/32/16 | — | score.json written, tier recorded |
| 3 | r01 — authored overlap deepened | material | 1024 composite improves, 32/16 stable |
| 4 | r02 — gel volume: per-disc inner ramp, top rim arc, lower occlusion | material | 1024 composite improves, 32/16 stable |
| 5 | r03 — contact shadow and ground seating | material | residual shrinks under the cluster |
| 6 | r04 — the core's own material, without it becoming a glyph | detail | rubric #12 holds; residual shrinks in the core |
| 7 | r05 — small-size repair if 32/16 slipped | small-size | 32/16 gates pass, 1024 within tolerance |
| 8 | Blind panel at exit, Anthropic-only, judges see renders only | judged | best panel-won checkpoint is the shipped master |
| 9 | Rubric re-score against the final renders | judged | ≥10/12, zero failures on 1–4 |
| 10 | Re-render `audit.html` with a before/after row; regenerate raster sets | — | sheet on disk, gaps block rewritten |
| 11 | Menu-bar template inversion at 16pt and 18pt, light and dark strips | — | both point sizes legible under both tints |
| 12 | `material-recipes.md` addition; DESIGN.md §6 liability corrected | — | recipe names its fixture |

Rounds stop early if the gate rejects twice consecutively, or the panel loses
three consecutively (`PANEL_VETO`), whichever comes first.

## Panel composition, and the fleet constraint

`judge_panel.py` wants three model families — claude, grok via cursor-agent,
gpt-5.6-sol via the OpenAI API. This fleet is **Anthropic-only**; the two
out-of-family judges are opted out and logged as such. The panel therefore runs
Claude-family judges in independent blinded harnesses: each sees only the two
renders and the reference, in a seeded random order, with no access to the SVG
source, the build script, or which take is the candidate. Three independent
judges, one family — weaker than three families on correlated error, and stated
rather than hidden.

## What does not get touched

`packages/mcp/assets/` carries a copy of the mark. `DOS-brand-assets` owns it
and this branch's diff is verified not to reach it. `design/DESIGN.md` §6 is
edited only to correct the recorded liability, which is the one line this item
makes false.
