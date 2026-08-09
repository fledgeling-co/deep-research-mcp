# spec-DOS-web-landing — the one surface a stranger meets first

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-web-landing.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § Commercial model
**Surface:** web (`apps/web`) · design (`design/mocks/html/`)
**Branch:** off `ai/monorepo-and-design-contract`
**Deferred from:** `DOS-launch-prep` §5, which named `apps/web/app/page.tsx` as the
scaffold placeholder, recorded it in `docs/LAUNCH.md` as a launch blocker, and declined
to fix it because `/` is a design surface and that item shipped no product code.
**Copy source:** `OVERVIEW.md` and `docs/MARKETING-FEATURES.md`, both written by
`DOS-launch-prep` from the commercial model. **No claim on the page is invented here.**

---

## 1. What this is

The marketing landing page at `/`. Every other web route exists — `/devices`, `/budgets`,
`/runs`, `/claim`, `/pricing`, `/login`, `/privacy`, `/terms` and the public `/r/<slug>` —
and `/` is the slipway scaffold that has said *"Scaffolded and ready. Next:
SETUP-NEXT-STEPS.md"* since the repo was created.

It is the only route in the app whose reader has never seen the product, which makes it
the only route where a misstatement reaches somebody with no way to check it. That is what
the acceptance sketch's four bullets are all about, and each becomes a structural property
rather than a reviewed one:

| Brief line | Made structural as |
|---|---|
| A mock lands **before any page code**, and passes the contrast sweep in both themes | Done first and committed first (`86a6510`), before this spec existed. §5 |
| The page states the **free path as prominently as the paid one** | The page's single proof-red fill is the free CTA, and the two-path band carries no red at all. Asserted by a test that fails if a red fill appears anywhere but the free path. §4 |
| Pricing **matches `purchaseOffer`** rather than restating numbers | The page imports `PLANS` / `formatPlanPrice` / `FREE_TIER_NOTE` from `@dossier/contract`. A test asserts no price literal appears in the page source. §6 |
| **No claim lacks a source** | §3 is the trace table, one row per claim, and it is the deliverable rather than the commentary |

## 2. The open question, resolved

The brief carries one, and calls answering it the first task:

> Whether this lives in this repo or in `~/Dev/dossier-website`, which already serves the
> Dossier marketing site.

**It lives here, at `apps/web/app/page.tsx`.** Six pieces of evidence, no dissent:

1. **`docs/MARKETING-FEATURES.md` already names the file.** Its *"Not built, and stated
   here so a row above is not read as covering it"* list ends with *"A marketing landing
   page. `apps/web/app/page.tsx` is still the scaffold placeholder. No brief ever claimed
   `/`."* The gap was filed against this path by the item that wrote the copy.
2. **`spec-DOS-launch-prep` §5 deferred this exact file**, by name, to a design surface.
   This is that surface.
3. **`~/Dev/dossier-website` markets a different product layer.** Its home page sells the
   **engine** — `dossier-research-mcp`, an `InstallBar`, a client list of *Claude Code,
   Codex, Cursor, Grok, Antigravity, Any MCP client*, and real terminal output. The engine
   is installed with `npx` and is free. The apps are a control plane with a commercial
   model the engine does not have (free on your own Macs, subscription for cloud, prepaid
   credits for subscribers). `README.md`'s *"Research your AI can be held to"* is the
   engine's claim and `OVERVIEW.md` says plainly that the apps' line *"sits under it.
   There is not a third one."*
4. **The acceptance sketch is not satisfiable there.** *"Pricing matches `purchaseOffer`
   rather than restating numbers"* requires importing `@dossier/contract`, which exists
   only in this monorepo. `dossier-website` is a separate repo with no access to it, so a
   landing page there could only restate the numbers — the precise thing the brief
   forbids. This bullet is decisive on its own.
5. **`apps/web` already owns every other visitor-facing route.** `/pricing`, `/login`,
   `/claim` and `/r/<slug>` are all here. `/` is the only hole in that set, and a marketing
   root in a different repo from the pricing page it links to is two deploys for one
   journey.
6. **Fleet rule.** `dossier-website` is outside this repository; this runner works only in
   its own worktree.

**What is *not* settled here, and is not this item's to settle:** which host serves this
page. `apps/web` is drawn at `app.dossier.fledgeling.app` for app routes and
`dossier.fledgeling.app` for published reports, and neither record exists —
`spec-DOS-launch-prep` §3 measured that and it is an owner action. The page is
host-agnostic: it hard-codes no origin, and every link on it is a root-relative path, so
it is correct under either host and under `dossier.local` today.

## 3. The proof desk — every claim, and where it came from

The site's own discipline, applied to itself. Nothing on the page is written by this item;
each line is carried from a source that already existed. Where a source says something is
uncertain, the page keeps the uncertainty rather than rounding it off.

| Claim as the page states it | Source |
|---|---|
| *Deep research that keeps running after you walk away.* | `OVERVIEW.md` § Who it's for — *"Dossier is for the part after you walk away: the run keeps going on the Mac, the phone tells you when it needs an answer, and the report is waiting at a URL."* |
| The standfirst — control plane across four surfaces, keys and a budget per key in one place, your own Macs doing the work, a report at a shareable URL | `OVERVIEW.md` § Positioning in one line, clause for clause |
| *Running on your own Mac is free, for ever — as is pointing the apps at your own deployment* | `MARKETING-FEATURES.md` § Pricing, rows 1–2 (*"Free, for ever"*, *"Free"*) |
| *A subscription buys cloud execution and nothing else* | `OVERVIEW.md` § Positioning in one line, verbatim |
| `fast — 4–20 min` · `max — 10–60 min` | `dossier-web-mock.html`, the composer's runner `<select>` — the mock is authoritative on behaviour |
| `≈ $1–3` · `≈ $3–7` | The engine's own published bands (`packages/mcp`, `research_plan` / `research_start` tiers); the same `$3–7` the web mock's refusal card draws |
| *An estimate band, never a quote* | `design/DESIGN.md` §7 Run card, and §11 Don't |
| *Refused before any money moves, and tells you what it would have cost* | `MARKETING-FEATURES.md` row *Refused before spend, not after*; the mock's refusal card — *"Estimated $3–7; $0.00 of $25.00 remains. Nothing has been charged."* |
| Step 01 — keys, a budget per key and the runner choice live on a machine you own; four keys means four independent caps | `OVERVIEW.md` § How Dossier answers it; `MARKETING-FEATURES.md` row *A budget per key* |
| Step 02 — the run keeps going, questions arrive as a notification, a temporary failure retries | `OVERVIEW.md` § How Dossier answers it (recovery paragraph); `MARKETING-FEATURES.md` row *Recovery instead of a false "completed"* |
| Step 03 — send the research instead of a file; source and distilled markdown from the same page | `MARKETING-FEATURES.md` rows *Reports at a shareable URL* and *Take the report with you* |
| The terminal block's output lines | `dossier-web-mock.html`, the dashboard's live-run block — same run id, same shape, same backends |
| *Elapsed time and a cost band, not a percentage. A 4–60 minute job cannot honestly compute one* | `design/DESIGN.md` §5 Motion, which names the fake percentage as the forbidden pattern |
| The six *What you get* cards | `MARKETING-FEATURES.md` rows *A budget per key*, *Refused before spend, not after*, *A ledger that says what you bought*, *A fleet you can read*, *Pair a phone to your Macs*, *Drive it from an agent* — one card each, compressed, no claim added |
| `$12.00`, `$13.80 on the App Store` | **Not written.** `formatPlanPrice('monthly', 'web' \| 'app-store')` from `@dossier/contract` |
| *one subscription covers iPhone, iPad, Mac and the web* | `ONE_ENTITLEMENT_NOTE`, the contract constant |
| The pricing footnote | `FREE_TIER_NOTE`, rendered verbatim from the contract |
| *Research your AI can be held to.* (footer) | `README.md`'s leading line, quoted as the engine's claim — `OVERVIEW.md` § Positioning says the apps' line sits under it |

**One thing the page deliberately does not say.** It offers **no download link**, for
either the Mac app or the App Store, because neither has a distribution channel —
`OVERVIEW.md` § Status: *"Nothing has shipped to a user."* Every call to action on the
page reaches a route that exists and works today (`/devices/pair`, `/pricing`, `/login`).
A "Download for Mac" button would be the one false claim available to this page, and it is
absent rather than disabled. That choice is correct both before and after a release, which
is why the page carries no *"not yet released"* banner either: a banner would have to be
removed on launch day, whereas an absent fake button never does. §9 records the residual.

## 4. The accent budget, which is the design argument

DESIGN.md §2: *one proof-red **filled** moment per viewport — the primary action or the
active state, never both.* On a page that scrolls through five bands, that is a real
constraint rather than a formality, and the way it is spent is the page's argument:

- **The hero's one red fill is `Pair a Mac — free`.** The single most saturated thing on
  the page is the path that costs nothing. This is the acceptance bullet — *"states the
  free path as prominently as the paid one"* — discharged in the strongest available
  currency rather than by giving two cards equal pixels.
- **The two-path band carries no red at all.** Free is featured by an **ink** border and
  an **ink** fill; cloud is a hairline card and a ghost button. Free stays the more
  prominent of the two, and the accent is not spent twice on one page.
- **The run band's fill is the pulsing dot** — the *active state* arm of the rule — so no
  button competes with it there. The `retrying` line is red **text**, which §2 exempts
  explicitly (*"Red text, rules and washes are exempt from the budget; only fills count"*).

**No proof-red text is drawn anywhere except the wordmark's full stop.** Small proof-red
on dark paper measures **3.80** and DESIGN.md §2 states it cannot be fixed by moving the
token; a step numeral or an eyebrow in the accent would have been a dark contrast failure
the moment it was drawn. Those use `--ink-faint`, which passes in both schemes. The
wordmark's stop is the documented WCAG 2.2 SC 1.4.3 logotype exemption and is the reason
the dark sweep reports a non-zero count — see §5.

**The dark terminal block appears once**, and the judgment is recorded rather than
assumed. DESIGN.md §1 licenses it for *"live run output"* and its own self-critique names
the failure mode: *"the moment it is used for anything other than depicting a run actually
executing, the 'one dark object' discipline is gone."* The block here is drawn **as the
run surface** — the mock's own run id, backends and status words, under a *running ·
elapsed · cost band* header — not as a dark band with marketing copy set inside it. It
depicts a run executing, which is the thing the motif is for. A reviewer who disagrees is
disagreeing with a decision that was made deliberately, not one that was drifted into.

## 5. The mock, which shipped before this spec

The brief's first acceptance bullet is an ordering constraint, so it was discharged first:
commit `86a6510`, three frames appended to `design/mocks/html/dossier-web-mock.html`
(signed out, signed in, narrow) and recorded in `INDEX.md`. New frames go into the
existing web mock rather than a new file, following `DOS-ledger`, `DOS-credits` and
`DOS-key-vault`, all of which added frames to it; `INDEX.md`'s table is one row per
surface and a landing page is not a seventh surface.

Measured on the served mock, both controls caught in every run:

| Sweep | Examined | Real failures |
|---|---|---|
| Light, before | 342 | 0 |
| **Light, after** | **451** | **0** |
| Dark, before | 342 | 6 — every one the wordmark's full stop |
| **Dark, after** | **451** | **10 — every one the wordmark's full stop** |

The dark delta is exactly the four wordmarks the three new frames draw (landing nav,
footer, signed-in nav, narrow nav). No other text node moved, and no new *kind* of failure
appeared. The sweep exits non-zero in dark on the wordmark stop, which is the repo's
deliberate posture: DESIGN.md §2 — *"It is reported by every sweep rather than filtered out
of one, because a filter that removes a pair by name is how the 3.95 above survived two
passes."* The a11y probe returns 0 unnamed elements, 0 undersized targets and 0 animations
running under Reduce Motion, with all three of its controls caught.

## 6. What ships

| File | What |
|---|---|
| `apps/web/app/page.tsx` | The landing page, replacing the slipway scaffold. A server component; no client JS, because nothing on the page is interactive beyond links |
| `apps/web/app/landing.module.css` | Its layout. Tokens only — no literal colour, per BP §22 |
| `apps/web/app/landing-copy.ts` | The steps and feature cards as data, so the page body stays layout and the copy is testable as a list |
| `apps/web/app/landing.test.tsx` | The assertions that make §1's table structural |
| `apps/web/e2e/a11y.spec.ts` | `/` added to `ROUTES` — one line. It is a signed-out route with no fixtures, which is exactly what that suite covers |

**Pricing comes from the contract, and the test is the guard.** The page calls
`formatPlanPrice('monthly', 'web')` and `formatPlanPrice('monthly', 'app-store')` and
renders `FREE_TIER_NOTE` verbatim. `landing.test.tsx` asserts that the rendered output
contains whatever the catalogue currently says, so changing `PLANS` changes the page and
never desynchronises it; and it asserts that the page **source** contains no `$`-prefixed
price literal, so a future edit cannot reintroduce a hard-coded number without going red.

`purchaseOffer` itself is deliberately **not** called here. It decides *what a given
account may buy*, which is `/pricing`'s job and needs a session; the landing page is read
overwhelmingly by signed-out strangers and forcing a session read onto `/` would make the
one cacheable route in the app dynamic. The acceptance bullet is *"pricing matches
`purchaseOffer` rather than restating numbers"* — both read the same catalogue, which is
what makes them match. This is the seam and it is stated rather than glossed.

## 7. Verification

- `pnpm exec turbo run lint typecheck build test --force` — **24 successful, 24 total,
  `0 cached`**, uncached on the summary line.
- The contrast sweep and the a11y probe against the served **mock**, both themes (§5).
- The contrast sweep and the a11y probe against the **rendered route**, both themes, on
  the production build (`next start`): light **73 nodes examined, 0 real failures**; dark
  **2**, both the wordmark's full stop in the nav and the footer — the same SC 1.4.3
  logotype exemption, and no other failure. The a11y probe returns 0 unnamed, 0 undersized
  and 0 animations under Reduce Motion, all three controls caught. This was listed as
  unverified while the page did not exist; it is verified now, and it is the better
  evidence because it measures what a reader actually gets.
- `apps/web` unit tests: **20 new**, including a negative control on the accent counter.
- The a11y **e2e** suite against the branch's app running locally: **21 passed**, the three
  new ones being `/` for accessible names, target sizes and Reduce Motion. Run on
  non-default ports (`E2E_WEB_PORT=3190`), because that config's own comment warns that
  `reuseExistingServer` will otherwise attach to a sibling checkout's app and report
  failures against code it never built — and three siblings are live in this fleet.
- `packages/mcp` untouched — **0 diff lines** against the branch point.
- `codex: opted out` — this repo runs `external-model-clis: off`, so every review lane ran
  in-family. Recorded as a known narrowing of the evidence rather than as a pass.

**One gate failure that was not this item's**, recorded because the fleet's own notes say
to. The first forced run failed 7 tests in `apps/web/app/api/mcp/route.test.ts`, a file
this item never touches: a cold `pnpm install` leaves `packages/app-mcp/dist` absent, so
`dossier-app-mcp` does not resolve. Building the workspace first turns it green with no
source change, which is exactly the stale-artifact class `CLAUDE.md` warns about. Reported
rather than diagnosed further.

## 8. Deliberately out of scope

- **Pointing a domain, or deploying anything.** Owner actions, and `docs/LAUNCH.md` owns
  them. The page is host-agnostic (§2) so nothing here has to change when they happen.
- **`~/Dev/dossier-website`.** A separate repo and a separate product layer (§2). If the
  engine's site should link to the apps, that is its item, not this one.
- **`docs/MARKETING-FEATURES.md`'s "A marketing landing page" line**, which this item makes
  stale. Left alone deliberately: three sibling runners are live, that file is
  `DOS-launch-prep`'s surface, and the orchestrator rebuilds the shared docs from merge
  commits. Reported in §9 instead of clobbered.
- **`LEDGER.md`.** Untouched, by fleet instruction.
- **Final marketing voice.** The copy here is carried from `OVERVIEW.md` and
  `MARKETING-FEATURES.md` under §3's tracing rule, which is a correctness discipline, not
  a voice pass. Any rewrite for tone routes through `create-luke-content` before launch —
  the same routing `spec-DOS-launch-prep` §5 applied to App Store strings.

## 9. What is not verified, and what this leaves behind

1. **The free path's call to action can only reach `/devices/pair`.** Pairing needs the
   Mac app and the Mac app has no distribution channel — no notarised build, no App Store
   listing, no download URL. The page is honest about this by omission (§3) rather than by
   a dead button, but a visitor who clicks *Pair a Mac* on a public deployment today
   reaches a pairing screen for an app they cannot obtain. **That is a launch blocker owned
   by `docs/LAUNCH.md`, not a defect in this page**, and it is the reason the page ships no
   download link. Recorded for the orchestrator as the one real gap this item found.
2. **`docs/MARKETING-FEATURES.md` now understates the product** — its "Not built" list
   still says the landing page is a scaffold. One line, in another item's file, on a shared
   surface with three live siblings. Left for the end-of-wave rebuild.
3. **No human has looked at the rendered page.** The gates that ran are deterministic —
   contrast, accessible names, target sizes, Reduce Motion, unit assertions. They measure
   whether the page is *legible and honest*; they do not measure whether it is *persuasive*.
   A `design-review` pass over the rendered route is the obvious next check and did not run
   here. **This is the one gap that matters**, because everything else on this page is
   checkable and taste is not.
4. **The dark scheme is now measured on both the mock and the built page** (§7), so the
   original concern here — that only the mock had been swept — is closed. What remains
   unmeasured is every viewport *between* the two the sweep visited: the probe renders one
   width, and the page has breakpoints at 900px and 560px that no automated check has
   rendered.
5. **Analytics.** `docs/LAUNCH.md` records that no custom event is emitted anywhere in the
   codebase and that its event table is a specification rather than a description. This
   page emits none either, and does not pretend to. A landing page with no conversion
   instrumentation is a real gap for a launch and belongs to whichever item makes that
   table true.
