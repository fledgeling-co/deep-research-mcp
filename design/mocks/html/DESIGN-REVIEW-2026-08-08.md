# Design review — Dossier mocks, 8 August 2026

Four surfaces: `dossier-macos-mock.html`, `dossier-ios-mock.html`,
`dossier-ipados-mock.html`, `dossier-web-mock.html`. Reviewed against
`design/DESIGN.md`.

**Verdict: pass, after fixes.** Every finding below was fixed and re-verified at
the computed level. Real contrast failures went **153 → 0** across 968 examined
text nodes. The important outcome is not the mock fixes — it is that three of the
findings were defects in the **design system**, so they were fixed in
`DESIGN.md` rather than at the call sites.

Coverage: 4 of 4 surfaces. Stages run: gates, structural render, state matrix,
systematisation. Stages not run and why: component-crop inventory and craft
(these are static design-contract mocks with no live component tree), flow
walkthrough (nothing drivable). Ledger: `worklist.md`.

---

## The measurement that changed the verdict

The probe reported every red-filled button at **1.04:1** — white on paper,
catastrophic. It is an artifact. `--proof` is authored in `oklch()`, the probe's
RGB parser cannot read it, so it failed to resolve the button's own background
and walked up to the page. Rasterising the colour gives the truth:

| Pair | Measured |
|---|---|
| white on `--proof` | **6.08:1** — passes AA |
| `--proof` on `--paper` | **5.87:1** — passes AA |
| `--proof` in sRGB | `#BE2323` |

Had this been taken at face value it would have triggered a redesign of the
accent, which is the brand. Recorded in `DESIGN.md` §2 so the next automated pass
does not repeat it.

---

## Findings

### High · `--ink-muted` fails on every ground except paper — SYSTEM

The inherited `#6E7278` measures 4.67 on `--paper` but **4.39 on `--paper-shade`,
4.08 on `--paper-deep`, and 4.11–4.26 on all four semantic washes**. All fail AA.
This was the single most repeated defect, present on all four surfaces, and it is
a system bug: muted text on a shaded card is the most natural thing to write.

Fixed at the token: `--ink-muted` → **`#63676D`**, which measures 4.80–5.49 on
paper, shade, deep and every wash — the smallest change that passes everywhere.
`--ink-faint` was `#6E7175`, within one percent of `--ink-muted` and visually
indistinguishable, a distinction doing no work; both are now one value.

### High · dim text inside the terminal block at 3.67:1 — SYSTEM

`--ink-muted` on the terminal's `#17181A` measures **3.67**, and no adjustment
from the light end fixes it. Added `--term-dim: #8B8F95` (5.47 on that ground)
and applied it to `.term .d` in all four mocks.

### Medium · semantic colours fail as text on their own wash — SYSTEM

`--warn` on `--warn-wash` measures **4.16**. The base semantic colours are sized
for borders, dots and icons against paper, not for 9.5–11px text on their own
wash. Added `--warn-ink` / `--error-ink` / `--info-ink` and pointed the chips at
them.

### Medium · no focus indicator on iOS and iPadOS

`usesFocusVisible: false` on both. The macOS and web mocks carry
`:focus-visible{outline:2px solid var(--proof);outline-offset:2px}`; it had been
omitted from the other two. Added.

### Low · heading skips, h1 → h3

`ipados` and `web` jumped a level: the report title used `.read h3` with no `h2`
above it, and the web sign-in used an `h3`. Promoted to `h2` and extended the
reading-register selector. Both now report zero skips.

### Low · unresolved, accepted

- **Touch targets below 24×24**: inline citation links (`[4]`, `[11]`) at ~17×13
  and web nav links at ~20px height. WCAG 2.2 target size has an inline
  exception, which these sit inside. Recorded rather than fixed; worth revisiting
  when the citation popovers are built for real.
- **Unlabelled form controls**: textareas and selects in the mocks have visible
  `.lab` text above them but no programmatic association. Correct to fix in the
  implementation rather than the mock — noted here so it is not rediscovered.
- **`settled: false` on three surfaces**: the `dot-live` pulse is infinite by
  design, so `getAnimations()` never drains. Contrast numbers are unaffected —
  the animation is opacity on a 7px dot — but every future run will report
  unsettled, and that is expected rather than a defect.

## Domain rules from DESIGN.md — all pass

Checked by reading the rendered surfaces, not the source:

- One proof-red **filled** moment per viewport — held on every frame.
- Breached budget renders as a hatched ink meter plus wash, icon and label,
  never a filled red bar.
- No progress percentages anywhere; pulsing dot and mono elapsed only.
- Costs shown as bands (`~$1–3`, `~$3–7`), never quotes.
- Dark terminal block appears only where a run is executing.
- Unavailable runners visible, disabled, with the reason stated.
- Unreachable machine dimmed, never hidden.
- Reading register serif, chrome grotesk, numbers mono.
- `--info` used only for provenance — citations, source chips, domain counts —
  and never for run status.

## Needs verification by a human

Never empty, and these are genuinely outside what this pass can assert:

- Whether the corroboration icon reads as *corroboration* to someone who has not
  been told what it means, or merely as a Venn diagram.
- Whether the iPad's three-column density is right on real hardware at 834pt —
  measured geometry cannot tell you it feels cramped.
- Screen-reader flow and output across all four surfaces. Nothing here was
  driven with a screen reader.
- Whether the dark scheme holds. **No dark render was captured** — the tokens are
  inherited from source and have not been seen, on any surface.
- Whether the menu-bar template icon is legible against a busy wallpaper.
- Cognitive load of the budget screen, which carries the most simultaneous
  numbers of any surface in the product.
