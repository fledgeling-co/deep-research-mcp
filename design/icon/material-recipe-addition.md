# Material recipe addition — for `create-mac-icon/references/material-recipes.md`

**Not applied.** This is the append this item owes the skill, staged here rather
than written into `~/Dev/fledgeling-plugins`. That repo is a different project,
outside this fleet's boundary, and its working tree carries uncommitted changes
from an earlier `create-mac-icon` loop session plus a `worktree-icon-loop`
worktree. Appending to a foreign repo's dirty main branch is the shared-surface
hazard `ORCHESTRATOR.md` already records once. Whoever owns that repo should
paste the block below onto the end of:

```
plugins/create-mac-icon/skills/create-mac-icon/references/material-recipes.md
```

---

- **2026-08 · dossier corroboration mark, r03 — the accent null.** A neutral
  mark with a single chromatic accent has a value at which converging its
  surroundings on a reference makes the accent *vanish in grayscale*, and the
  path to the reference goes straight through it. Measured on this fixture:
  sweeping the per-disc bottom ramp and the pairwise blend toward the
  reference's 0.198 two-way overlap, the accent-to-neighbour contrast falls
  1.12 → 1.08 → 1.04 → **1.00** → 1.02 → 1.06 → 1.12. At ramp 0.26 / blend 0.21
  the proof-red core and the region beneath it are the same luminance.
  Both sides of the null read at 1.12; they are not equivalent. On the near
  side the accent is a dark chip in a light well, on the far side a light chip
  in a dark well — and the far side is what every raster reference and the
  era's own overlap grammar produce. Lesson: *when a fixture has one accent in
  an otherwise neutral palette, sweep the accent-to-neighbour contrast before
  choosing a target value, and land deliberately on one side of the null.
  A single-point probe will not find it* — the r03 probe sampled only the
  region below the core, and the regression it missed showed up two rounds
  later at 16px, where the accent had lost luminance separation from the
  regions **above** it (2.20:1 → 1.51:1) while holding chroma.

- **2026-08 · dossier corroboration mark, r04 — mask the cast shadow out of its
  own caster.** A contact shadow drawn under a stack of translucent planes
  bleeds *through* them and darkens the object instead of seating it. The tell
  is diagnostic rather than visual: the contact band's error improved (0.134 →
  0.062) while whole-image error got *worse* (0.0825 → 0.1241) — one region
  right, everything else wrong. Masking the shadow group out of the union of
  the shapes that cast it made both improve (band 0.048, whole 0.0776) with no
  trade at all. Lesson: *a shadow lands on the ground, not through the object.
  Any AO under a translucent element needs a mask of that element's own
  union, and a metric that improves locally while regressing globally is
  naming a construction bug, not a tuning problem.*

- **2026-08 · dossier corroboration mark, r02 — a specular belongs to its own
  plane, below anything that overlaps it.** Rim arcs authored into the
  `highlight` layer drew white slashes across the accent, because `highlight`
  renders after `fg`. The gate ACCEPTed it: a similarity composite has no
  opinion about whether the accent is still a shape. Moving the arcs to the end
  of `mid` cost 0.0033 of composite and fixed it. Lesson: *in a layered
  overlap-as-identity mark, per-shape speculars go at the end of the shape
  layer, never in the global highlight layer — and a round whose only defect is
  invisible to the gate is exactly the round to inspect by eye.*

- **2026-08 · dossier corroboration mark, r05 — size a gradient to the region it
  shades.** The accent's shading gradient was first spanned across a disc's
  bounding box, which put its whole usable range outside the 163px the accent
  actually occupies; the constants read as "almost nothing" at every value.
  Computing the accent's own bounds from the circle geometry and spanning
  `gradientUnits="userSpaceOnUse"` across those made the same constants work.
  Lesson: *if a material constant seems to do nothing across its full range,
  check the gradient's extent before changing the constant.*
