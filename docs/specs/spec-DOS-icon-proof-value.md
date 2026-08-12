# spec-DOS-icon-proof-value — the icon generator's red is not the brand's red

**Status:** Ready for Work · **Surface:** design · **Priority:** P2 · **Size:** Small
**Brief:** `docs/features-to-triage/DOS-icon-proof-value.md`
**Branch:** `feature/DOS-icon-proof-value` · **Worktree:** `.worktrees/DOS-icon-proof-value`

## 1. The defect

`design/icon/build-icons.py:30`:

```python
PROOF        = "#C43A2B"   # oklch(52% 0.19 27)
```

The comment and the value disagree. Every icon the script emits carries the
drift, and because the comment beside it asserts the correct provenance, a
reader **confirms** rather than checks. That is the failure mode this round has
been cataloguing: an instrument that reports a fact about itself rather than
about the world.

## 2. Verification — computed here, not taken from the brief

The brief asserts `#BE2323`. That assertion was re-derived from scratch rather
than trusted, because a dozen brief claims this round have been closed as stale.

**The conversion.** OKLCh → OKLab → linear sRGB via Ottosson's published
matrices, then the sRGB transfer function:

| token | declared | resolves to | in gamut? |
|---|---|---|---|
| `--proof` | `oklch(52% 0.19 27)` | **`#BE2323`** | yes — linear sRGB `(0.51489, 0.01698, 0.01692)`, every channel inside `[0,1]` |
| `--proof-deep` | `oklch(44% 0.18 27)` | `#9E000E` under CSS Color 4 gamut mapping | **no** — green channel is `−0.00039` |

**The tiebreaker is the contrast figures**, because a ratio is a derived fact
that only one of the two candidate values can produce:

| pair | `#BE2323` | `#C43A2B` | DESIGN.md §2 quotes |
|---|---|---|---|
| white on proof | **6.0797** | 5.2668 | **6.08** |
| proof on `--paper` `#FBFBF9` | **5.8680** | 5.0833 | **5.87** |

`#BE2323` reproduces both quoted ratios exactly. `#C43A2B` reproduces neither.

**What the three named sources actually say today.**

1. **`design/DESIGN.md` §2 is internally inconsistent.** Line 75 carries
   `--proof: oklch(52% 0.19 27);   /* ≈ #C43A2B */`, but line 131–132 states
   plainly: "`--proof` resolves to sRGB `#BE2323`", alongside the 6.08 and 5.87
   figures reproduced above.
2. **The README badges use `#BE2323`** — `packages/mcp/README.md:7–11`, five
   badges, all `color=BE2323`. (Root `README.md` carries no badges; the brief's
   "the README" means the package's.)
3. **`packages/design-tokens/src/tokens.mjs:31`** — a fourth, independent
   corroboration: "Resolves to sRGB `#BE2323`; white on it measures 6.08:1."

**Which is authoritative.** `DESIGN.md` is the design contract and it is the
only dissenting source — but it dissents *with itself*, and the dissent is
confined to an inline `≈` gloss that its own prose and its own quoted
measurements contradict 55 lines later. The contract's normative statement is
the prose; the `≈` comment is a stale artifact and is very likely where the
generator's value was copied from. **`#BE2323` is authoritative.** Every other
source in the repo already agrees.

`DESIGN.md` is not editable under this feature's rules, so its stale line 75
comment is **reported, not fixed** — see §6.

## 3. Scope

Owned by this feature: `design/icon/**`, `design/brand/**`, and the new check.

| # | Change | File |
|---|---|---|
| 1 | `PROOF` → `#BE2323`; comment still names the oklch it came from, and the two now agree | `design/icon/build-icons.py` |
| 2 | Retired greys: `INK_MUTED` `#6E7278` → `#63676D` (DESIGN.md §2 retired the old value) | `design/icon/build-icons.py` |
| 3 | Make the rasters reproducible — emit the PNGs from the script instead of a remembered `rsvg-convert` incantation | `design/icon/build-icons.py` |
| 4 | Regenerate all 8 SVGs and all 11 PNGs | `design/icon/*.svg`, `design/icon/*.png` |
| 5 | Audit sheet: `--proof` token → `#BE2323`; retired greys `--muted`/`--faint` → `#63676D` | `design/icon/audit.html` |
| 6 | Stop sanctioning the drifted red; the checker must not bless what it is meant to catch | `design/brand/verify-brand.py` |
| 7 | Docstring claims the icon carries the drift — false once #1 lands | `design/brand/build-brand.py` |
| 8 | **The new check** — fails if generator and contract diverge again | `packages/design-tokens/check-proof-red.mjs` |

### Explicitly out of scope

- **`design/DESIGN.md`** — not editable. Its stale line-75 comment is reported.
- **`packages/mcp/**`** — off limits this wave. It carries the drift in
  `assets/icon.svg`, `assets/banner.svg`, the two banner rasters and
  `social-preview.png`; all reported, none touched. `assets/icon.svg` is the
  OLD rejected mark and is left alone deliberately.
- **Swift (`apps/macos`, `packages/dossier-kit`) and `apps/api`** — a sibling
  runner owns them this wave. Hits reported, not edited.
- **`--proof-deep`.** `oklch(44% 0.18 27)` is out of sRGB gamut, so there is no
  exact hex for it and `#A62E22` is a hand-picked approximation rather than a
  failed conversion. Changing it would alter the mark's appearance beyond this
  brief. Reported as a finding; left as it is.

## 4. Acceptance criteria

1. `build-icons.py`'s `PROOF` is `#BE2323` and its comment names the oklch it
   came from; the two agree under a from-scratch conversion.
2. No **generated** artifact under `design/icon/` paints `#C43A2B`; the
   regenerated rasters measure the brand red at their core.
   `before-corroboration.svg` is exempt — see F5.
3. The menu-bar template images remain alpha-only — **verified by measurement**,
   not asserted.
4. `audit.html` renders the corrected master and its own chrome uses `#BE2323`.
5. A check exists that **fails** if the generator's constant stops matching the
   oklch beside it or the design contract, and it runs inside `pnpm gate`.
6. That check has been **seen to fail** on the old value — an assertion never
   observed failing is not a check.
7. Every repo-wide occurrence of the wrong literal or a near-miss brand red is
   accounted for as fixed, or reported with the reason it was left.

## 5. The check (AC 5–6)

A gate step, not a unit test — the repo has no Python test runner, and the fact
under test is a **cross-file agreement** between a Python generator, a CSS
custom property and a design document, which no single package's test suite
naturally owns.

It lives at `packages/design-tokens/check-proof-red.mjs` and is wired into that
package's existing `check` script, which the root turbo gate already runs via
`typecheck: { dependsOn: ["build", "check"] }`. That package is the repo's
established home for "a generated thing drifted from its source", and its
`--check` idiom is the one the gate already knows.

It re-derives the conversion in code (no hardcoded expected hex) and asserts:

- the oklch in `build-icons.py`'s comment resolves to the constant beside it;
- that constant equals what `design/DESIGN.md` §2's normative prose states;
- that constant equals what `tokens.mjs` documents;
- no `design/icon/` SVG paints a red the generator does not define.

Deriving rather than hardcoding is the point: a check that stores `#BE2323` as
an expected literal is the same instrument the brief complains about, one level
up. This one recomputes and would catch a change to the *oklch* too.

## 6. Findings reported, not fixed

| # | Where | Finding |
|---|---|---|
| F1 | `design/DESIGN.md:75` | `/* ≈ #C43A2B */` contradicts the same section's prose at line 131–132 and its own quoted ratios. Almost certainly the origin of the drift. Not editable here. |
| F2 | `design/DESIGN.md:76` | `--proof-deep: oklch(44% 0.18 27)` is out of sRGB gamut; browsers gamut-map it to ≈`#9E000E`. The generator's `#A62E22` is a different colour, by choice. |
| F3 | `packages/mcp/assets/` | `icon.svg`, `banner.svg` carry `#C43A2B`; `banner.png`, `banner@2x.png`, `social-preview.png` paint it. Off limits. |
| F4 | Swift + `apps/api` | Sibling-owned this wave. Enumerated in the final report. |
| F5 | `design/icon/before-corroboration.svg` | Carries `#C43A2B` and **keeps it**. It is the "Before · hand-authored only" pane of the audit sheet's before/after row (`audit.html:209`) — a historical record of what the mark was. Repainting it would show a "before" that never shipped. A note beside it now says so, and the new check exempts it by name. |
| F6 | `design/brand/social-preview.svg` | Carries `#C43A2B` and **keeps it, for now**. It is one of five artifacts from a single `build-brand.py` run; the other four (`banner.svg`, `banner.png`, `banner@2x.png`, `social-preview.png`) live in off-limits `packages/mcp/assets/`. Regenerating this one alone would make it disagree with its own raster — a new drift of exactly the kind this feature removes. Deferred as one coherent follow-up: `python3 design/brand/build-brand.py`, run by whoever owns `packages/mcp`. Not silent — `verify-brand.py` now measures and reports it. |

## 8. Progress

Delivered on `feature/DOS-icon-proof-value`. All seven acceptance criteria met.

| AC | Evidence |
|---|---|
| 1 | `PROOF = "#BE2323"   # oklch(52% 0.19 27), in gamut; 5.87:1 on --paper`; the check re-derives and agrees |
| 2 | 8 SVGs + 11 PNGs regenerated; `icon-1024.png` core measures `#BF2928` (brand red through `coreshade`), was `#C43E2F` |
| 3 | All four template PNGs regenerated **byte-identical** — they never enter the diff, which is stronger evidence of colour-independence than a pixel read |
| 4 | Imagery re-renders via relative `<img src>`; chrome tokens corrected; all 12 references resolve; 495 tags parse |
| 5 | Ran inside `pnpm gate`: `@dossier/design-tokens:check: proof-red is consistent across build-icons.py, DESIGN.md and tokens.mjs` |
| 6 | Three negative controls, each exit 1: drifted constant; oklch moved with hex left behind; correct source with stale artifact |
| 7 | Full repo accounting in the final report; `packages/mcp` shows 0 diff lines |

**Gate:** `Tasks: 24 successful, 24 total` · `Cached: 0 cached, 24 total` · exit 0.
api 1221, contract 698, web 427, admin 57, app-mcp 255 — all at baseline.

**Deferred:** F6 only (one `build-brand.py` run, gated on `packages/mcp` access).

**Stopped before merge**, per instruction. Branch is committed, not merged.

## 7. Pipeline notes

- **Out-of-family review lanes:** `codex: opted out (ORCHESTRATOR.md,
  external-model-clis: off) -> claude` at all three gate points (triage spec
  review, plan review, work Phase-D completeness critic). A correct run, not a
  degradation.
- **Phase 1 (design representation)** is near-empty by nature: this feature adds
  no surface, state, flow or overlay. The design artifact is the icon itself,
  already authored in `build-icons.py`, and `audit.html` is its rendered
  reference — both are regenerated rather than newly designed.
- **Phase 6 (acceptance-e2e)** has no Playwright surface: there is no web flow
  here. Its role is filled by the deterministic pixel measurements in AC 2–3 and
  the gate check in AC 5–6, which is the same evidence a browser assertion would
  have produced.
