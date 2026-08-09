# plan-DOS-web-landing — one route, and the discipline around it

**Spec:** [`docs/specs/spec-DOS-web-landing.md`](../specs/spec-DOS-web-landing.md)
**Tier:** Small — one Next.js route, one CSS module, one copy module, one test file, and
a one-line addition to an existing e2e suite. No dependency change, no schema, no API, no
new package.

---

## Why this is small and still needs a plan

The risk here is not complexity, it is the same risk `DOS-launch-prep` names: **a page
whose whole job is to be believed, read by somebody with no way to check it.** Every
plausible-sounding sentence is a liability, and this is the only route in the product
whose reader has never seen the product.

So the plan is mostly a **sourcing** plan and an **accent-budget** plan. The layout is the
easy part and is already settled by the mock, which shipped first.

## Ground truth, gathered before writing a line

| Claim class | Source of truth | How it was read |
|---|---|---|
| Positioning, audience, the problem | `OVERVIEW.md` | read in full |
| Feature claims and their tier | `docs/MARKETING-FEATURES.md` | read in full; one card per row, no row invented |
| Prices | `@dossier/contract` (`PLANS`, `formatPlanPrice`, `FREE_TIER_NOTE`, `ONE_ENTITLEMENT_NOTE`) | read the module; rendered rather than transcribed |
| Behaviour, states, which surfaces exist | `design/mocks/html/dossier-web-mock.html` | read; the landing frames were authored into it first |
| Pixels, accent budget, motion, voice | `design/DESIGN.md` §§1–5, 9, 11 | read |
| Release state | `OVERVIEW.md` § Status, `docs/LAUNCH.md` | read — the reason no download link is drawn |
| Which repo owns `/` | `MARKETING-FEATURES.md`, `spec-DOS-launch-prep` §5, `~/Dev/dossier-website` home page, `apps/web/app` route list | read; resolved in spec §2 |

## Order of work, and why this order

1. **The mock, first, and committed alone.** The brief makes it an ordering constraint —
   *"before any page code"* — so it is not a step that could be reordered for convenience.
   Sweep both themes and run the a11y probe before writing a line of TSX. **Done:
   `86a6510`.**
2. **The spec**, including the trace table, because the table is what the page is written
   *from*. Writing the page first and sourcing it afterwards is how invented copy survives.
3. **Copy as data** (`landing-copy.ts`) before layout, so the claims are a reviewable list
   rather than strings buried in JSX.
4. **The page and its module CSS.**
5. **The tests**, which make the spec's four acceptance bullets structural.
6. **`/` into the a11y e2e suite.**
7. **Gates**, forced and uncached.

## The three decisions that carry risk, settled here

**Accent budget.** One proof-red fill on the whole page, on the free CTA. The two-path
band gets ink and ghost, not red. The run band's fill is the pulsing dot. This is the
acceptance bullet *"states the free path as prominently as the paid one"* discharged as
colour rather than as pixel area, and it is asserted by a test rather than reviewed by eye
(a test that counts red-filled elements and checks the one it finds is the free path).

**No proof-red text, anywhere except the wordmark's stop.** DESIGN.md §2: small proof-red
on dark paper measures 3.80 and cannot be fixed by moving the token. Step numerals and
eyebrows therefore use `--ink-faint` (`.lab`). This is the single easiest dark failure to
introduce on a marketing page and it is pre-empted rather than discovered.

**Prices are rendered, never written.** `formatPlanPrice` at both call sites,
`FREE_TIER_NOTE` verbatim. The guard is a test that greps the page's own source for a
price literal, so the property survives the next edit by somebody who has not read this
plan. `purchaseOffer` is not called — it needs a session and decides *what an account may
buy*, which is `/pricing`'s job; both read the same catalogue, which is what makes them
agree. Spec §6 states that seam.

## Files

| File | Change | Note |
|---|---|---|
| `apps/web/app/page.tsx` | replace | Server component. No `'use client'` — nothing on the page is interactive beyond links, and `/` is the one route in the app worth keeping static |
| `apps/web/app/landing-copy.ts` | new | Steps and feature cards as typed data |
| `apps/web/app/landing.module.css` | new | Layout only; `var(--*)` throughout, no literal colour (BP §22) |
| `apps/web/app/landing.test.tsx` | new | The four acceptance bullets as assertions |
| `apps/web/e2e/a11y.spec.ts` | 1 line | `/` joins `ROUTES` |
| `design/mocks/html/dossier-web-mock.html` | done | Three frames |
| `design/mocks/html/INDEX.md` | done | The addition recorded |

`main { max-width: 42rem }` in `globals.css` is the one layout obstacle: it is sized for
application chrome and a landing page is wider. The page opts out **within its own
module** rather than by editing the global rule, because every other route depends on that
rule and this item does not get to change their measure.

## Verification

| Gate | Command |
|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` — `0 cached` on the summary |
| Contrast, light and dark | `node scripts/contrast-sweep.mjs <served mock> light\|dark` |
| Accessible names, targets, motion | `node scripts/a11y-probe.mjs <served mock>` |
| Engine untouched | `git diff --stat <base>..HEAD -- packages/mcp` is empty |

Out-of-family review lanes: **`codex: opted out`** — this repo runs
`external-model-clis: off`. Recorded as a narrowing of the evidence, not as a pass.

## Out of scope

Domain, deploy, `~/Dev/dossier-website`, `LEDGER.md`, and
`docs/MARKETING-FEATURES.md`'s now-stale "Not built" line — all in spec §8, all reported
rather than clobbered because three sibling runners are live on shared surfaces.
