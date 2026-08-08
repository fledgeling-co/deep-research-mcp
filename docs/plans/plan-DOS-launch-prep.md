# plan-DOS-launch-prep — filling four scaffolds

**Spec:** [`docs/specs/spec-DOS-launch-prep.md`](../specs/spec-DOS-launch-prep.md)
**Tier:** Small — four markdown files, no product code, no dependency change.

---

## Why this is small and still needs a plan

The risk here is not complexity, it is **fabrication**. Four documents whose whole
job is to be believed, on a product where the domain does not resolve, no build has
shipped, and the research corpus is deliberately empty. Every plausible-sounding
sentence is a liability. The plan is therefore mostly a sourcing plan.

## Ground truth, gathered before writing

| Claim class | Source of truth | How it was read |
|---|---|---|
| Commercial model, surfaces, wedge | `APPS-00-product-brief.md` | read in full |
| Prices, screens, states | the six mocks + `spec-DOS-auth-billing` §2.4 | grepped verbatim; prices cross-checked against both mocks |
| What each item built | `docs/specs/spec-DOS-*.md`, `ORCHESTRATOR.md` ledger | read |
| Voice | `design/DESIGN.md` §9 | read |
| Domain state | `dig` against the system resolver and `8.8.8.8` | measured 9 Aug 2026 |
| Setup state | `/etc/hosts`, Caddy `conf.d/`, `apps/web/.vercel`, `git remote -v`, `git ls-remote`, `apps/*/fastlane`, `.env.local` | measured |
| Analytics state | `apps/web/app/layout.tsx`, grep for emit sites | measured |

Anything not in that table does not go in the documents.

## Slices

Each slice is one file, committed as it goes green. They are independent — no slice
reads another's output — so a lost session costs one file.

### Slice 1 — `OVERVIEW.md`

Fill What / Who / Problem / How / Surfaces / Positioning from `APPS-00`. Replace the
`*(research)* Market context` placeholder with a stated evidence gap plus the
questions research would have to answer, rather than a fabricated competitor table.
Keep the file's own header rule (claims marked *(research)* cite `docs/deep-research/`)
intact, because it is what makes the gap legible.

### Slice 2 — `docs/MARKETING-FEATURES.md`

One row per merged capability with Feature / Benefit / Proof / Tier / Status. A
header line establishing that *built* is not *shipped*, so no row reads as a public
claim. Pricing section reconciled to `DOS-auth-billing`'s catalogue verbatim,
carrying its `$37.90` flag forward. No test counts (CP §5).

### Slice 3 — `docs/LAUNCH.md`

Five sections, each replacing a placeholder with either a fact or a named absence:

1. **Domain** — the measurement table, the confirmed plan, the two-step owner
   action, and the wildcard caveat.
2. **Legal** — the two draft pages, what review they need, and what they block.
3. **App Store kit** — shot list keyed to named mock frames per surface; privacy
   inventory from the code; review notes covering the paired-Mac problem; store
   copy routed to `create-luke-content` with its grounding named.
4. **Analytics** — the event table kept as a *specification*, with the true current
   state (pageviews only) stated above it.
5. **Mechanics** — the real blocking order, and the fact that the module the
   scaffold names does not exist.

### Slice 4 — `SETUP-NEXT-STEPS.md`

Rewrite as **Run** / **Open**, evidence named per line, all paths corrected from the
slipway scratchpad to the real repo root, the remote corrected, and the two trailing
"finally" items resolved against what actually happened.

### Slice 5 — registration

`docs/features-to-triage/LEDGER.md` row status only (append-only edit to a shared
file, one line). Spec status to In review.

## Gate

`pnpm gate --force` at the root. No Swift, no `packages/mcp`, no lockfile: the diff
is markdown under `docs/`, `OVERVIEW.md` and `SETUP-NEXT-STEPS.md`. The gate proves
the workspace is undamaged rather than proving anything about the prose; the prose
is checked by link resolution and by re-measuring every host claim.

## What could go wrong, and the guard

- **Inventing a market claim.** Guard: the research corpus is empty and the
  document says so; no competitor is named.
- **Writing a URL that does not resolve.** Guard: both hosts appear only inside the
  Domain section, marked unresolved, and every publishing checklist item is blocked
  on that section.
- **Clobbering a sibling runner.** `DOS-brand-assets` owns `README.md` and
  `DOS-a11y-verification` owns the mocks. This branch touches neither; the only
  shared file is `LEDGER.md`, one row.
- **Restating a number that will go stale.** Guard: CP §5 — no counts in prose.
