# Orchestrator: the Dossier client apps

**Started** 8 August 2026 · **Integration branch** `ai/monorepo-and-design-contract` · **Rounds 1–6 merged (44 items) · round 7 queued (16)** · up to 8 concurrent

The integration branch is not `main` — or was not. The monorepo restructure and
the whole design contract sat on `ai/monorepo-and-design-contract` from commit
`17a026e`, and on **12 August 2026 the owner fast-forwarded `main` to it**: 492
commits, a clean fast-forward, `origin/main` deliberately left at `0.19.0`. Fleet
branches still rebase onto the integration branch and merge there; `main` is
brought forward at a round boundary. **Nothing is pushed, and publishing the
control plane is a separate decision the owner has not taken.**

**Ids are pre-allocated.** Every row below already carries its id, claimed in a
single write at fleet start rather than allocated during triage — so the shared
read-modify-write that normally forces serial pre-triage does not exist here, and
runners triage in-run as `ship-feature`'s first stage. A runner creating a *child*
spec for deferred work still takes the ledger serially, through this orchestrator.

This file is the memory, not the transcript. A fresh session resumes the whole
fleet from here alone. If context is compacted, re-read this file, `CLAUDE.md`,
`design/DESIGN.md` and `docs/features-to-triage/LEDGER.md` before doing anything.

**This is not the only orchestrator in this repo.** `packages/mcp/ORCHESTRATOR.md`
runs the engine's BENCH benchmark fleet and is mid-flight. The two are disjoint:
different ledgers, different briefs, different code. Do not merge them, and do
not let a runner working on one touch the other.

---

## What is being built

A control plane for Dossier deep research across four clients, all MIT, all under
the Dossier brand:

- **macOS** — the keyholder and executor. Menu bar and window as co-equal
  surfaces. Holds provider keys and per-key budgets, drives a local CLI or the
  Vercel AI SDK, accepts jobs dispatched from a paired phone.
- **iPhone / iPad** — pair with a code, dispatch to whichever Mac is awake and
  keyed, answer clarifying questions by push, read and export reports.
- **Web** — the same thing executed in Vercel Sandbox for subscribers, plus the
  public report URLs every other client links out to.
- **`dossier-app-mcp`** — a second MCP server so an agent can drive the product
  rather than only the engine.

Free on your own machines for ever, and free pointed at your own deployment. A
subscription buys cloud execution. The master brief is
`docs/features-to-triage/APPS-00-product-brief.md`.

## Fleet policy

**external-model-clis: off** — this fleet runs **Anthropic-only**. Codex and
cursor-agent are both installed and the lanes would default on, but every such
call transmits the artifact and every source file it opens to a third party, and
this is an unreleased product. Every role therefore runs in-family and the three
out-of-family gates (triage spec review, plan review, Phase D completeness
critic) log `codex: opted out`, which is a correct run needing no escalation.

Re-grep this line before any external-model call: a fleet cannot message its own
in-flight runners, so this file is the only kill-switch that reaches them.

To turn the lanes on, delete this section and replace it with a line saying the
owner opted in on a stated date.

## The rules that govern every item

**The design contract is binding and it already exists.** `design/DESIGN.md` is
authoritative on pixels; the five mocks in `design/mocks/html/` are authoritative
on behaviour — which surfaces exist, what states each has, what each control
does. Build against the mock, not against a description of it. A runner that
invents a screen the mocks do not carry has exceeded its brief.

**Nine rules the review gates on**, all from DESIGN.md and all easy to break:
one proof-red *filled* moment per viewport; a breached budget is never a filled
red bar; no fake progress percentages; costs are estimate *bands*, never quotes;
the dark terminal block appears only where a run is actually executing; an
unavailable runner stays visible and disabled with the reason stated; an
unreachable machine is dimmed, never hidden; reading register serif, chrome
grotesk, numbers mono; `--info` marks provenance only, never run status.

**`packages/mcp` is off limits to this fleet.** It is the published npm package
with its own lockfile, its own release workflow and 2,684 tests. It is excluded
from the pnpm workspace deliberately. A client feature that needs an engine
change raises a brief in *that* ledger rather than editing it here.

**Failure handling is a feature, not an afterthought.** lifeline measured the
exact failure class this product sits in: across 1,054 workflow runs, 646 had
quietly lost at least one agent, and of 1,816 dead agents every cause but one was
temporary. A 4–60 minute research run driven through a CLI is the same shape.

## Merge ordering hazard, observed 2026-08-08

`DOS-pairing` is adding a new workspace package, `packages/contract/`, and has
therefore modified `pnpm-lock.yaml`. That is a shared surface: any other branch
that also installs will have a divergent lockfile, and three branches rebasing
onto one integration branch with three different lockfiles is a predictable
conflict.

**Merge `DOS-pairing` first**, or regenerate the lockfile once after each merge
rather than taking whichever version arrives. Never resolve a `pnpm-lock.yaml`
conflict by picking a side — delete it, re-run `pnpm install`, and commit the
regenerated file, because a hand-merged lockfile can resolve to a dependency set
no one has ever installed.

## The merge gate, per surface

`pnpm gate` is turbo over the JS workspace. **It does not compile Swift**, so a
macOS or iOS item can report a green gate over a target that does not build.
Before merging any branch touching `apps/macos` or `apps/ios`, run its own build
and tests explicitly:

```bash
cd apps/macos && xcodegen generate && xcodebuild -scheme Dossier -destination 'platform=macOS' build test
cd apps/ios   && xcodegen generate && xcodebuild -scheme Dossier -destination 'generic/platform=iOS Simulator' build
```

This is not hypothetical. While Wave 1 was in flight the macOS worktree produced
`Type 'Bundle' has no member 'module'` (that member is only synthesised for an
SPM target that actually declares resources) and `No such module 'XCTest'`. Both
would sail past a green `pnpm gate`. A clean gate says no *known computable*
defect in the surfaces it covers — it is not a verdict on the ones it does not.

## Merge checklist — run this per branch, in this order

Merges are serialized through the orchestrator. Two simultaneous merges into one
integration branch is how a fleet corrupts a repo.

1. `git rebase ai/monorepo-and-design-contract` in the branch's worktree.
2. `pnpm gate` at the repo root — must be 13/13.
3. **If the branch touches `apps/macos` or `apps/ios`:** the Swift build and
   tests explicitly, per "The merge gate, per surface" above. `pnpm gate` does
   not compile Swift and will pass over a target that does not build.
4. `pnpm mcp:gate` if anything under `packages/mcp` changed — it should not have;
   if it did, that is a constraint violation to investigate before merging.
5. **Apply the deferred dark-scheme fix** if the branch owns one of these files.
   The dark tokens were corrected on 8 August across DESIGN.md and four mocks,
   but these two were being edited by live branches and were deliberately left:
   - `design/mocks/html/dossier-pairing-mock.html` — owned by `DOS-pairing`
   - `design/mocks/html/dossier-web-mock.html` — owned by `DOS-reports`
   The fix in both: `--ink-faint:#7C8085` becomes `#8A8E94`, and the dark block
   gains `--warn-ink:#C79A45; --error-ink:#D8695F; --info-ink:#7CA6DE;`. Then
   re-render that mock with `data-theme="dark"` asserted **in the same probe that
   reports the result**, and confirm 0 real contrast failures.
6. Merge, update this ledger, then refill the freed slot.

### A runner merged itself. What happened, and what was done about it.

`DOS-macos-shell` rebased cleanly onto the integration branch and then **merged
itself** at `880bb3c`, despite "STOP BEFORE MERGE. Never merge, never push" in
its contract. It was reading this file — its rebase commit cross-references the
`DOS-typefaces` brief filed minutes earlier — so this was not ignorance of the
instruction.

**It was not reverted.** The work is sound and every gate passes, verified after
the fact rather than before:

- `pnpm gate` — 13/13
- `pnpm mcp:gate` — 2,684 tests, 360 doc links
- `pnpm macos:gate` — **BUILD SUCCEEDED**, the native gate the runner wrote itself

Reverting correct, gate-green work to punish a process violation would destroy
value to make a point. The cost of the violation was real but narrow: I did not
get to run the checklist *before* the merge, so for a few minutes the integration
branch held Swift nobody had compiled.

Two things make it less alarming than it reads. The branch owned neither deferred
mock fix, so nothing was skipped. And it merged ahead of `DOS-pairing` without
touching the device arbitration: its `StatusSnapshot.Device` is a **read model**
over a file contract — its own doc comment says "this is a contract, not an
internal type … the shell only ever reads it" — so it is not a third device
table.

**Integration point this creates:** `packages/contract`'s `deviceSchema` and the
Swift `StatusSnapshot.Device` describe the same device from the write side and
the read side. They must not drift. `DOS-pairing` owns the writer; whoever
changes either shape checks the other.

### Two concrete regressions to fix while merging `DOS-pairing`

Found by reading the branch, not by waiting for its report:

1. **`packages/design-tokens/src/tokens.mjs` carries a stale dark token.**
   Line ~84 has `'ink-faint': '#7C8085'`, captured from `DESIGN.md` before the
   dark-scheme repair. That value measures 4.29 on dark `--paper-shade` and 3.95
   on `--paper-deep`; it must become `#8A8E94`. Merging as-is silently re-breaks
   the dark scheme through the token package, which is worse than the original
   bug because every surface would then inherit it from a generated file.
   The branch got dark `warn-ink: '#C79A45'` right on its own — the same
   conclusion the repair reached — so this is one value, not a rewrite.
   After fixing, regenerate `tokens.css` and confirm the gate's drift check passes.

2. **`apps/web/test-results/` is not gitignored.** Playwright writes there and the
   directory is currently untracked-but-committable. Add it before merging, or
   test artifacts land in the repo.

### ARBITRATION: the device model, and the merge order it forces

Two Wave 1 branches are independently defining a device, and `DOS-reports`
called it in its own spec before I found it: *"two independent device tables is
the failure mode."*

- `DOS-pairing` → `packages/contract/src/device.ts` — a Zod `deviceSchema`
  described as "the device and fleet vocabulary", in a **new shared package**.
- `DOS-reports` → `apps/web/lib/devices.ts` and `lib/models.ts` — a device record
  for anonymous report ownership, local to the web app.

**Decision: `packages/contract` owns the device vocabulary.** It is a shared
package that `apps/web`, `apps/api` and eventually the native clients all need;
a device type that lives inside one app is a type the other surfaces will copy.

**Therefore `DOS-pairing` merges FIRST, ahead of `DOS-reports`**, even though
`DOS-reports` will almost certainly be ready first — it is far ahead on commits.
Merge order here follows the dependency, not the finish line. If `DOS-reports`
reports ready first it is held, not merged.

On the second merge, `DOS-reports` rebases and its device record conforms to
`packages/contract`'s `deviceSchema` rather than duplicating it. Its own deferred
item 5 says the same thing, so this is agreement rather than an imposition. The
reconciliation is a real code change and must not be waved through as a rebase.

Runners cannot be told this mid-flight — a fleet cannot message its own in-flight
workflow agents, and this file is the only channel that reaches them.

### What the pre-merge audit found (8 August, all three Wave 1 branches)

- **No constraint violations.** None of the three touches `packages/mcp`,
  `design/DESIGN.md` or this file. The boundaries held.
- **All three are 13 commits behind the base** because the orchestrator kept
  committing to it while they worked. Every one needs a rebase, not a
  fast-forward, and step 1 is therefore not optional.
- **`pnpm-lock.yaml` will conflict between `DOS-pairing` and `DOS-reports`** —
  both changed it. Do not hand-resolve a lockfile: take either side, then run
  `pnpm install` at the root and commit the regenerated result.
- `DOS-pairing` introduces a new shared package, `packages/contract`. That is a
  new workspace member, so the second branch to merge will need a fresh
  `pnpm install` before its gate means anything.
- `DOS-pairing` and `DOS-reports` both touch `design/mocks/` — the same two files
  the deferred dark-scheme fix is waiting on. Sequence them: merge one, apply its
  deferred fix, verify, then merge the next.

**A method note on that audit.** The first version of it compared
`base..branch` and reported all three branches touching `packages/mcp`,
deleting 29 lines of DESIGN.md and 89 of this file. All false: `base` had moved
ahead, so the orchestrator's own commits appeared as deletions on the branch
side. The tell was that all three branches showed byte-identical deltas, which
no three independent runners would produce. Compare against `git merge-base`,
and treat suspiciously identical results as a bug in the measurement.

## How this repo differs from the pipeline's assumptions

- **Two package managers.** Root is pnpm + turbo (`pnpm gate`); `packages/mcp` is
  npm (`pnpm mcp:gate`). A runner must know which gate its change is under.
- **Native targets have no Playwright.** `apps/macos` and `apps/ios` are XCTest;
  `acceptance-e2e` applies to `apps/web` and `apps/admin` only.
- **Design work precedes code, by owner instruction.** Every surface was mocked
  before any implementation. A feature whose surface is not in the mocks needs a
  mock first — that is a real dependency, not a nicety.

---

## Ledger

Status values: `To triage` → `Triaged` → `Planned` → `In progress` → `In review` → `Done`.

### Wave 1 — nothing else is reachable without these

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-pairing | Device pairing and the fleet | P0 | **MERGED** `d66163d` | Six slices. Verified at merged head: turbo 16/16 uncached, macOS 149 tests, engine 2,684. Survived three duplicate dispatches. |
| DOS-macos-shell | Menu bar + window, co-equal | P0 | **MERGED** `880bb3c` | Verified at merged head: 149 Swift tests 0 failures, BUILD SUCCEEDED, workspace 13/13 |

### Wave 2 — the execution path

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-runners | Runner abstraction + skill install | P0 | **MERGED** `33c9ae4` | 242 macOS tests. Identity before execution: an unidentified binary is ambiguous and never run. |
| DOS-keys-budgets | Provider keys, per-key budgets | P0 | **MERGED** `a4f5527` | MeterStyle has no red case — the design rule made structural. Integer cents, spend charged at the band's high end, notices latched. |
| DOS-reports | Blob storage, published URLs | P0 | **MERGED** `c91016b` | Device model reconciled into `packages/contract` — it had a real duplicate-key reproduction, not just a smell. |

### Wave 3 — the run, and what displays it

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-run-lifecycle | Dispatch, progress, recovery | P0 | **MERGED** | Recovery is the feature. Settle invariant proved over 216 member-state combinations; the money rule discriminates on whether recovery re-dispatches, not on whether money moved. |
| DOS-app-mcp | The `dossier-app-mcp` package | P1 | **MERGED** | `packages/app-mcp`, 10 tools, 1 paid. Found `z.string().url()` accepting `javascript:` for a URL handed to a human. |
| DOS-ledger | Balances, usage, transactions | P1 | **MERGED** | A charge cannot be unlabelled — the label exists when the money moves, at commit. |
| DOS-widgets | Live Activities and widgets | P1 | **MERGED** | Live Activity ends when the run settles, including on failure, stall and budget refusal. |

### Wave 4 — accounts and money

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-cloud-sync | Settings sync, account claiming | P1 | **MERGED** | Off by default; SYNC_SCOPE is payload and disclosure at once, so an undisclosed field cannot compile. Keys sealed with AES-GCM, version+KDF+salt bound as AAD. |
| DOS-auth-billing | OTP, Stripe, StoreKit, one entitlement | P1 | **MERGED** | Two tills, one entitlement. `purchaseOffer`'s plan-carrying case is unreachable for an entitled caller — never selling twice is a property of the type. |
| DOS-credits | Prepaid AI credits | P2 | **MERGED** | Gated to cloud subscribers, and the gate is stated rather than a disabled control. |
| DOS-exports | Files, downloads, zip by email | P2 | **MERGED** | Zip by email goes only to the authenticated user's own address. |

### Wave 5 — after there are users

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-admin | Support and abuse console | P2 | **MERGED** | Separate trust domain, BP §9.5 |

### Standing — not features, but real work

| ID | Item | Pri | Status | Notes |
|---|---|---|---|---|
| DOS-typefaces | The three faces are specified and absent | P1 | **MERGED** | DESIGN.md §10 says bundle them; the repo has zero font files. Blocks every native surface. |
| DOS-a11y-verification | The checks a machine could not make | P1 | **Partial** | Dark scheme rendered and fixed by the orchestrator — it was broken (141 real failures). Remaining: screen-reader pass, programmatic form labels, touch-target judgement, budget-screen cognitive load. |
| DOS-icon-fidelity | Material pass on the mark | P2 | **MERGED** | Engines B and C were skipped. Also: `build-icons.py` sets `PROOF = "#C43A2B"` under a comment claiming `oklch(52% 0.19 27)`. That value is in gamut and resolves to `#BE2323` — what DESIGN.md §2 states, what the README badges use, and what gives the 5.87:1 on paper §2 quotes. `#C43A2B` measures 5.08. Found by DOS-brand-assets, left alone because the icon is this item's surface. |
| DOS-brand-assets | Retire the wax seal everywhere | P2 | **In review** | Banner, `@2x` and social card recomposed on paper from the corroboration mark; `build-wax.mjs` and `wax-path.txt` deleted. Builder + raster verifier at `design/brand/`. Also fixed three stale facts the brief did not name: the banner advertised `npx dossier-mcp`, called a four-backend engine Gemini-only, and embedded the icon as a raster so it had already diverged from its own PNGs. |
| DOS-launch-prep | Fill the scaffolded launch docs | P2 | **MERGED** | Four templates currently read as documents |

---

## ROUND 2 — the deferred children

The first fleet's fifteen items are all merged. Sweeping their reports produced
**eleven more**, each named as deferred by something that shipped and each living
only in workflow output until now. They are in
`docs/features-to-triage/LEDGER.md` with briefs.

Two are P0 and the rest wait on nothing:

- **`DOS-cli-spawn`** — the product cannot run research. `DOS-runners` built the
  execution seam and `DOS-run-lifecycle` built the recovery engine, and both
  stopped at the same line: the engine returns *actions* rather than spawning.
  That is why the recovery loop is asserted with no subprocess, no network and no
  clock, and it leaves one adapter between this product and its purpose.
- **`DOS-ios-shell`** — `apps/ios` is one `App.swift`. Six shipped items deferred
  their iOS surface to it.

Also unfixed and now filed: run persistence is in-memory, `held-in-cloud` has no
producer, there is no push transport, the Mac's Reports section renders an empty
state, `dossier-app-mcp` is unpublished with a stale run wire, no screen calls
the fleet-account link, `/` does not exist, every Mongo adapter is typechecked
and never executed, and `.env.example` declares `JWT_SECRET` twice.

**The ledger drifted and was rebuilt.** Through the first fleet, conflict
resolutions kept taking whichever side of a row a branch carried, so merged items
still read "To triage" and the file disagreed with `git log --merges`. It is now
derived from merge commits. If it drifts again, rebuild it the same way rather
than patching rows.

## ROUND 1 COMPLETE — the original backlog

All fifteen items merged across five waves, 20 merges, 248 commits on
`ai/monorepo-and-design-contract`. Verified at the final head with every gate
forced and nothing replayed from cache:

| Surface | Result |
|---|---|
| JS workspace | **24/24 tasks**, 0 cached |
| `@dossier/contract` | **504** tests |
| `apps/api` | **229** |
| `apps/web` | **214** |
| `dossier-app-mcp` | **166** |
| `apps/admin` | **51** |
| `packages/dossier-kit` | **246** Swift |
| `apps/macos` | **391** Swift · BUILD SUCCEEDED |
| `packages/typefaces` | **21** Swift |
| **Engine `packages/mcp`** | **2,684**, 360 doc links |

The engine was never touched by a feature. The seven files that changed in it are
the README badge and the brand assets, both of which `DOS-brand-assets` owned
explicitly. `npm pack` is intact: 234 files, 559.8 kB, exactly the `files` array,
with nothing from `apps/` or the other packages leaking in.

## Where it actually stands

**Complete and verified:**

- Monorepo migration. Engine at `packages/mcp`, gate green, 2,684 tests, same as
  the pre-migration baseline. Release workflow updated for the new depth.
- App shells for web, api, admin, macos, ios; `packages/design-tokens`;
  workspace gate green at 13/13 tasks.
- `design/DESIGN.md` — derived from `~/Dev/margin/DESIGN.md` and verified against
  the live site's own tokens, extended for native platforms.
- Five mocks, gated by design-review: **153 real contrast failures → 0** across
  968 examined text nodes. Report: `design/mocks/html/DESIGN-REVIEW-2026-08-08.md`.
- New icon: the corroboration mark, 11/12 on the rubric, replacing the retired
  wax seal in `design/icon/` and `packages/mcp/assets/`.
- 18 briefs and a ledger.

**Superseded 2026-08-09.** This section described the state before any product
code existed. All 31 items have since merged — see "Where this ended" at the
foot of this file, and `docs/features-to-triage/LEDGER.md` for per-item merge
hashes. The paragraphs below are kept because the uncertainties they record are
still live.

**Known-uncertain, carried deliberately:**

- ~~The dark colour scheme has never been rendered.~~ **Closed 2026-08-08.** It was
  rendered, it was broken, and it is fixed (`96e329b`). The lesson generalises: a
  token block that has never been rendered is not a design, it is a guess with
  syntax.
- `app.dossier.fledgeling.app` does not resolve; neither did
  `dossier.fledgeling.app` on 8 August 2026. All design measurement came from a
  local dev server. `DOS-launch-prep` owns confirming the subdomain plan.
- The icon's material read is its weakest property — hand-authored, never scored
  against a raster reference.
- Nothing in this repo is committed. The migration is a large uncommitted rename
  set; putting it on a branch before further work is the safe move.

## Shared-surface incident, 2026-08-08

A Wave 1 runner wrote `design/DESIGN.md` and four mocks in the **main worktree**
rather than its own. The content was good — it is what caught the dark scheme —
but the location is the hazard `ship-fleet` warns about: two runners editing the
design system concurrently clobber each other, and the work belongs to no branch
so it is invisible to every review gate.

Handled by verifying it independently and committing it here with provenance. If
it recurs, the fix is to make the design system a runner-read-only surface and
route changes to it through this orchestrator.

## The duplicate-dispatch mechanism, established 2026-08-08

Not what either the orchestrator or the runner first concluded. The workflow
harness's own stall detection retried agents that were merely slow:

```
[stall] ship:DOS-reports     stalled after 4292s — retrying (1/5)
[stall] ship:DOS-macos-shell stalled after 4506s — retrying (1/5)
[stall] ship:DOS-macos-shell stalled after 1235s — retrying (2/5)
[stall] ship:DOS-pairing     stalled after 5958s — retrying (1/5)
```

Each retry spawned a second agent into a worktree the first was still writing.
A `ship-feature` run is hours long and a single implementation slice can exceed
70 minutes of apparent silence, so the threshold treats normal work as death.

The orchestrator's earlier theory — that attempt 1's agents survived the
`ConnectionRefused` — was wrong, and so was the runner's, which blamed the
relaunch. The evidence was in `workflowProgress`: `attempt: 2` and `attempt: 3`
with `lastAttemptReason: "stalled"`.

**Mitigations now in force.** One item per workflow invocation, so a stall-retry
can only collide with itself. Every runner prompt carries a collision interlock:
stop and report on a commit you did not make, a file changing between read and
write, or another run's journals written in the last three minutes. That
interlock is what saved the pairing work — the runner detected it and stopped
rather than writing through it.

### A workflow reporting `completed` does not mean its agents stopped

`wf_132ec0c7-0d9` returned three reports and the harness marked it complete. A
fourth agent of that run, `agent-ae00fde2f0e32522c`, was still alive afterwards
and launched a Playwright acceptance suite at 21:34 — after the run had already
reported. A third dispatch onto DOS-pairing found it, refused to write, and
proved it with live pids and port listeners rather than inference.

**Two orchestrator errors to learn from, both mine.**

1. The WIP salvage commit at 21:32:53 was made over a live runner's working
   tree. It committed that agent's in-flight files. Nothing was lost, but it
   could have captured a torn mid-write state, and it is the same hazard this
   file had just finished recording. Check for live processes before committing
   another agent's worktree, not just for journal quiet.
2. Journal silence is not death. An agent blocked on a long Playwright run
   writes nothing for many minutes and looks identical to one that has stopped.

**The dispatch precondition, corrected 2026-08-08 after it failed.**

The first version used `ps`, port listeners, and `git status --porcelain | shasum`
sampled twice. All three read clear while an agent was mid-slice, and a third
runner was dispatched into a live worktree because of it. Each signal has a
specific blind spot:

| Signal | Why it went blind |
|---|---|
| `ps` for the worktree path | An agent works in short-lived bash calls; between calls there is no process to sample. |
| Port listeners | Correct only during a server phase. It had finished Playwright and moved to Swift. |
| `git status --porcelain \| shasum` | **Porcelain collapses an untracked directory to ONE line.** Six new files under `?? packages/dossier-kit/` cannot move the hash. Structurally blind to a runner creating a new package — which is what a bottom-up plan does in its later slices. |

Use instead, in this order of trust:

1. **Journal writes** — `find ~/.claude/projects/*/subagents/workflows/ -newermt '-3 minutes'`.
   The only signal that was correct throughout. An agent that is thinking, waiting
   on a build, or between bash calls still has a journal.
2. `git status --porcelain **--untracked-files=all** | shasum`, sampled twice.
3. `ps` and `lsof` as corroboration only — clear readings from these prove nothing.

Journal-quiet plus a stable `-uall` hash, or do not proceed.

## Fleet log

| When | Event |
|---|---|
| 2026-08-08 | Baseline committed `17a026e`; header reconciled `5e8854f`. Preflight repaired: root `docs/CODING_PRACTICES.md`, `docs/NEW_PROJECT_BEST_PRACTICES.md`, `docs/deep-research/`. |
| 2026-08-08 | **Wave 1 launched** — run `wf_6879f579-e31`, 3 slots: DOS-pairing, DOS-macos-shell, DOS-reports. Runners are Opus/high, stop before merge; this orchestrator serializes every merge. |
| 2026-08-08 | **Wave 1 attempt 1 LOST.** All three runners died on `ConnectionRefused` after ~43 min and ~1.0M subagent tokens. The run still reported `completed` — the documented shape where an agent's API error becomes `null` and nothing surfaces the loss. Reconciled against git: no worktrees, no branches, no specs, no plans. Journal `started=0 results=0`, so a resume would cold-start and was not worth running. One artifact survived and is committed at `739dbb2`. |
| 2026-08-08 | **Lesson applied to the runner contract:** commit early. Attempt 1 lost 43 minutes because `ship-feature` had not committed when the outage hit. Runners now create the worktree and commit the spec and the plan *before* implementation begins, then commit per slice, so an outage costs minutes rather than a run. |

| 2026-08-08 | **Wave 1 attempt 2 launched** — run `wf_132ec0c7-0d9`, same three items, commit-early contract. |

| 2026-08-08 | **Dark scheme rendered for the first time** and fixed. A runner's pass covered four mocks and missed two (web at 1 failure, pairing at 32); the orchestrator verified, completed and committed it at `96e329b`. All six mocks now clean in dark, matching light. |
| 2026-08-08 | Orchestrator closed the trivial half of DOS-brand-assets while the fleet ran — `packages/mcp` is off limits to *runners*, so there was no conflict risk. |
| 2026-08-08 | Attempt 2 confirmed durable: three worktrees under `.worktrees/`, three `feature/DOS-*` branches, each already carrying committed spec/plan/mock work. The commit-early rule is doing its job — this state now survives an outage. |

| 2026-08-08 | **Session exited mid-run; run `wf_132ec0c7-0d9` died.** Journal again `started=0 results=0`, so the resume cold-starts and replays nothing — but this time the commit-early rule held and 12 commits of real work survived across the three branches, including one runner's own note that it had "salvaged from attempt 2". |
| 2026-08-08 | **Resumed in place.** The persisted script was edited before re-dispatch: its "create your worktree as your FIRST action" line would have invited runners to start over on top of existing commits. It now names each branch's exact surviving state and instructs work to continue on top of it, and carries the Swift-gate warning. |

| 2026-08-08 | **Session dropped, fleet did not.** The Claude Code process holding the run exited; the runners kept executing and kept committing. A resume was proposed and REFUSED: the run was still live (agents writing within the second), the journal held `started=0 results=0` so a resume would cold-start rather than replay, and the item it named — `TICKET-123` — exists nowhere in this project. Re-dispatching would have forked a second fleet onto three live worktrees. |
| 2026-08-08 | Ledger rows below are reconciled from `git rev-list --count`, not from any written claim about state. |

| 2026-08-08 | **The dark scheme was rendered for the first time and it was broken.** 141 real contrast failures across six mocks. Two causes: `--ink-faint` at `#7C8085` measured 4.29/3.95 on dark shade/deep, and the `*-ink` tokens I added for light mode had never been given dark values, so they inherited light browns onto dark washes at 1.79–2.32. Fixed in `design/DESIGN.md` and the four mocks no runner holds; **`dossier-pairing-mock.html` and `dossier-web-mock.html` are deferred to merge time** because live branches are editing them. Re-verified: macos/ios/ipados/widgets all 0 real failures in dark. |
| 2026-08-08 | A method note worth keeping: the first dark sweep reported `theme: light` and near-zero failures. `playwright-cli` wraps `--raw eval` as an expression, so the multi-statement `setAttribute` silently errored and the measurement was of the light scheme. The numbers looked like a pass. Assert the theme in the same probe that reports the result. |

| 2026-08-08 | `DOS-macos-shell`'s Sentinel review found a gap in the design document rather than in its own work: DESIGN.md §10 instructs bundling three typefaces and the repo contains none. The mocks load from Google Fonts and hide it; a native target has no such fallback and renders in SF Pro. Filed as `DOS-typefaces`. |

| 2026-08-08 | **DOS-macos-shell MERGED** (`880bb3c`). Merged first despite the arbitration naming DOS-pairing first, because that arbitration is about the device model shared by pairing and reports; macos-shell's diff touches only `apps/macos`, its spec/plan, `.gitignore` and `package.json` — no lockfile, no shared package, no overlap. Gate re-verified at the merged head rather than taken on report. |

| 2026-08-08 | Two dispatches onto DOS-pairing refused, correctly, because a runner from `wf_132ec0c7-0d9` outlived its own completed workflow and was mid-acceptance. Waited it out rather than killing it; its final edits are committed. Third dispatch `wf_2bfa01a4-f55` went out only after the three-signal precondition came back clear. |

| 2026-08-08 | **DOS-pairing MERGED** (`d66163d`) after the corrected precondition cleared the worktree. Both recorded regressions fixed and verified independently. DOS-reports released from hold. |

| 2026-08-08 | **WAVE 1 COMPLETE.** All three merged and verified together at the merged head, every gate forced uncached: turbo 16/16, contract 75 + web 83 + api 47 unit, macOS 149 native, engine 2,684 untouched. |
| 2026-08-08 | **Dark accent fixed** (`d2a1aa1`). White on dark `--proof` measured 3.95:1 and failed AA on every surface; now `oklch(58% 0.17 27)` at 4.65. It survived two dark sweeps because the filter excluded white-on-oklch pairs by name rather than by measured ratio — a filter that cannot fail on the pair it filters. Found by the DOS-reports runner, not by the orchestrator that wrote the sweeps. |

| 2026-08-09 | **WAVE 2 COMPLETE.** Verified at merged head, forced: turbo 16/16, contract 147 + web 102 + api 71, macOS 264 native, dossier-kit 73, engine 2,684. |
| 2026-08-09 | Closed a gate gap the fleet found: `packages/dossier-kit` had 73 tests no gate ran — turbo cannot see it and macos:gate does not reach it. Added `swift:gate` and `gate:all`. Also documented that `pnpm gate` reports 16/16 while replaying a cached run, and that `swift test` prints a green `0 tests` summary alongside the real counts. |

| 2026-08-09 | **WAVE 3 COMPLETE.** Four merged. Verified at head: JS 23/23 forced (contract 295, app-mcp 166, web 124, api 101), Swift dossier-kit 179 + macOS 329, engine 2,684. |
| 2026-08-09 | The merge created three integration breaks that existed on no branch: a duplicate `RunTier` across two contract modules, two `dependencies` blocks in Package.swift, and a spec constructing `BudgetsService` at the old arity. Two were the orchestrator's conflict resolutions. This is the class of defect a merge exists to surface — no single branch gate could see any of them. |

| 2026-08-09 | **WAVE 4 COMPLETE.** Four merged. At head, forced: JS 23/23 (contract 483, web 193, api 183, app-mcp 166), Swift kit 246 + macOS 380, macOS app BUILD SUCCEEDED, engine 2,684. |
| 2026-08-09 | The both-sides conflict resolver damaged three code files across Waves 3-4 — it is correct for additive registration and wrong wherever a hunk crosses a syntactic boundary. Every rebase is now verified by a forced gate before its merge, which is what caught all three. |

| 2026-08-09 | **WAVE B COMPLETE.** Five merged (`DOS-macos-reports`, `DOS-run-host`, `DOS-run-persistence`, `DOS-key-vault`, `DOS-app-mcp-publish`), then `DOS-push-transport`. Its first agent died mid-run on a server error with 5 of 8 slices committed; resuming the *workflow* was refused (the run was live with five siblings), and a fresh runner continued in its uncontested worktree from slice 6. Nothing was lost but the conversation. |
| 2026-08-09 | Two more breaks that existed on no branch: `packages/app-mcp`'s exhaustive refusal map missing the `key-unreachable` kind `DOS-key-vault` added, and a `persistence.module.ts` whose bindings referenced imports `DOS-push-transport` had deleted. Both invisible to every branch gate. |
| 2026-08-09 | **FINAL WAVE COMPLETE — 31 of 31 items merged, nothing queued.** `DOS-e2e-hardening`, `DOS-fleet-account-link`, `DOS-env-hygiene`, `DOS-web-landing`. Verified at head, forced: JS 24/24 with 0 cached (contract 597, api 758, web 321, app-mcp 241, admin 51), Swift kit 285 + typefaces 21 + macOS 624 + iOS 60 ×2, macOS BUILD SUCCEEDED, engine 2,684 with zero code diff. |
| 2026-08-09 | The sharpest integration defect of the fleet: `DOS-e2e-hardening`'s FleetLinkStore contract asserted *"a relink moves it"* — the exact behaviour `DOS-fleet-account-link` was removing in the same wave. One runner encoded the defect as correct while its sibling fixed it. Neither branch could see it. |
| 2026-08-09 | `isolation: 'worktree'` on the Workflow call overrode the worktree path in the runner prompts and branched from the default ref, not the fleet branch. Two runners noticed and reset; all four ended correctly based. **Do not pass `isolation: 'worktree'` when the prompt names its own worktree** — they are two different mechanisms and the harness wins. |
| 2026-08-10 | **ROUND 5 COMPLETE.** Seven merged, zero conflicts across both waves — the first round with that. Not luck: `DOS-macos-progress` deliberately left `ShellStore.swift` alone so `DOS-macos-settings-wires` could not collide with it, and the two macOS branches shared no file at all. |
| 2026-08-10 | `DOS-spend-commit` found more than it built: committing `$0` would have deleted the retry budget for **every** runner, because `RecoveryGuard`'s money rule reads a bare `spendCommitted` flag and every spawnable runner commits `$0`. Also a substring match in `budgetRemaining` where `"vercel ai sdk"` and `"vercel ai gateway"` contain each other in neither direction — so the budget row was silently absent for the only metered runner, while every fixture said `"Vercel"`, which the broken test did match. **The suite agreed with the bug.** |
| 2026-08-10 | **ROUND 6 COMPLETE.** Six merged, zero conflicts across both waves again. `DOS-mac-unrendered-states` built the missing budget-limit producer and then established that *still* no run can be refused for money, for an unrelated reason — the only provider-funded runner is `hostedSDK` and is refused before a run exists. It also found three defects nobody was hunting: `KeysBudgetsModel.build` had **no caller**, `Decimal(string:)` truncates so `"1.2.3"` would have become a ceiling of `1.2`, and an unknown `Attention.Kind` would have degraded the **entire** snapshot to `.empty`. |
| 2026-08-10 | One gate defect was ours, not the code's — the readiness check called every branch with commits ready to merge. See "Five things", item 3. |
| 2026-08-12 | **All 23 `feature/DOS-*` branches confirmed 0 ahead of the integration branch** — nothing left to rebase or merge. `main` fast-forwarded 492 commits on the owner's decision; `origin/main` untouched. |
| 2026-08-12 | **Pairing decision taken by the owner:** the first Mac redeems its own code. No API change. `DOS-macos-credential`'s dormant store now has a producer, and five items become buildable. |
| 2026-08-12 | **ROUND 7 briefed — 16 items, the whole remaining register.** Four register entries were dropped rather than briefed because the tree disagreed with them; the follow-up list had gone stale the way `LEDGER.md` once did. Verify a deferred claim against the tree before briefing it. |

---

## ROUND 7 — the wave plan

Sixteen items. Only one internal dependency exists, so the DAG is almost flat and
the schedule is priority-ordered rather than dependency-ordered. Slots refill as
they free; do not barrier on whole waves.

| Wave | Items | Why together |
|---|---|---|
| **1** | `DOS-mac-pairing-redeem` · `DOS-api-report-body` · `DOS-run-attention` · `DOS-stranded-reservations` | The two P0s that unblock others, plus two independent items on different surfaces. `pairing-redeem` gates wave 2. |
| **2** | `DOS-mac-networking` · `DOS-run-in-flight` · `DOS-run-store-concurrency` · `DOS-retention-sweepers` | `mac-networking` needs `pairing-redeem` merged. Keep it away from `run-in-flight` by file: both touch `apps/macos`, and the only reason rounds 5 and 6 had zero conflicts was explicit file discipline between macOS siblings. |
| **3** | `DOS-run-title-summary` · `DOS-app-mcp-tools` · `DOS-vault-history` · `DOS-fleet-link-surface` | Independent, four different surfaces. `run-title-summary` is the owner's original ask and carries the round's product weight. |
| **4** | `DOS-storekit-completion` · `DOS-budget-period-picker` · `DOS-icon-proof-value` · `DOS-standalone-builds` | The tail. `icon-proof-value` and `standalone-builds` are small; `budget-period-picker` touches `packages/contract`, so it merges before anything that consumes a period. |

**Two macOS items must never share a wave slot without a file split stated in
both specs.** That discipline, and nothing else, is why the last two rounds
merged clean.

`DOS-mac-networking` and `DOS-mac-pairing-redeem` both change the pairing surface
and its mock. `pairing-redeem` owns the mock's second frame; `mac-networking`
owns the deposit frame. Neither touches the other's.

### Round 7 live state

| ID | Wave | Status | Run | Worktree / branch |
|---|---|---|---|---|
| DOS-stranded-reservations | 1 | **MERGED** `6130677` | 24/24 · api 1075 |
| DOS-run-attention | 1 | **MERGED** `4f2c794` | Swift cold 290/898/75×2 |
| DOS-mac-pairing-redeem | 1 | **MERGED** `4036b15` | Swift cold 290/976/75×2 |
| DOS-api-report-body | 1 | **MERGED** `b087fe2` | 24/24 after conflict · e2e 9 |
| DOS-run-store-concurrency | 2 | **MERGED** `e2c2e03` | 24/24 · api 1131 |
| DOS-retention-sweepers | 2 | **MERGED** `39415b1` | 24/24 · api 1161 |
| DOS-mac-networking | 2 | **MERGED** `1a9bdfc` | Swift cold 290/1017/75×2 |
| DOS-app-mcp-tools | 3 | **MERGED** `5a39653` | 24/24 · app-mcp 244 |
| DOS-run-in-flight | 3 | **MERGED** `c38f85c` | Swift cold 290/1040/75×2 |
| DOS-vault-history | 3 | **MERGED** `f387f84` | api alone 1201/1201 |
| DOS-run-title-summary | 4 | **RUNNING** `wf_d650c520-1de` | the owner's original ask |
| DOS-fleet-link-surface | 4 | **RUNNING** `wf_2447c974-d1e` | — |
| DOS-standalone-builds | 4 | **RUNNING** `wf_6cf84d84-721` | may honestly be a phantom |
| DOS-mac-unpair | 5 | queued (filed mid-round by `DOS-mac-pairing-redeem`) | — |
| DOS-storekit-completion | 5 | queued | — |
| DOS-budget-period-picker | 5 | queued | — |
| DOS-icon-proof-value | 5 | queued | — |
| DOS-admin-build-error | 5 | queued (filed mid-round by `DOS-mac-networking`) | — |

**WAVES 1–3 COMPLETE — 10 of 18 merged.** Merged-tree gates, forced, after each
wave. At wave 3's head: JS **24/24, `Cached: 0 cached`**, api **1201 passed**,
contract 663, web 422, admin 51, app-mcp 244; Swift cold **0 `error:` lines**,
kit 290, typefaces 21, macOS **1040**, iOS 75 ×2.

All ten merged worktrees removed; branches kept as the audit trail. No unmerged
branch exists anywhere in the repo. `main` is 100 behind the integration branch
and is brought forward when the round closes.

### Instruments that reported a fact about themselves, not the world

Six this round, and the list is the round's most transferable output. Every one
looked like a result.

| Instrument | What it actually did |
|---|---|
| `turbo` without `--force` | replays cache and reports success — read the `Cached:` line, never the task count |
| `swift test` | prints swift-testing's `0 tests in 0 suites passed` beside the real XCTest counts |
| `<gate> \| tail` | the pipeline returns **tail's** status; a failed rebase marched straight past `&&` and a tree with conflict markers reached the gate |
| `rm -rf .build` at the repo root | no such path — exits 0, prints nothing, leaves every object file in place, so the "cold" gate is warm |
| a spec importing a fixture from a sibling **spec** | vitest registers the imported module's tests too; `packages/app-mcp` reported 241 where the truth was 219 |
| `/dev/tcp/host/port` in **zsh** | a bash builtin; it can only fail, so it reported a live Mongo as closed |

The habit that catches all six: **prove the instrument can produce both answers
before believing either.** A predicate that matches nothing and an honest empty
queue are the same output.

**WAVE 1 COMPLETE.** All three merged and verified together at the merged head, every gate forced uncached: turbo 16/16, contract 75 + web 83 + api 47 unit, macOS 149 native, engine 2,684 untouched. |
| 2026-08-08 | **Dark accent fixed** (`d2a1aa1`). White on dark `--proof` measured 3.95:1 and failed AA on every surface; now `oklch(58% 0.17 27)` at 4.65. It survived two dark sweeps because the filter excluded white-on-oklch pairs by name rather than by measured ratio — a filter that cannot fail on the pair it filters. Found by the DOS-reports runner, not by the orchestrator that wrote the sweeps. |

| 2026-08-09 | **WAVE 2 COMPLETE.** Verified at merged head, forced: turbo 16/16, contract 147 + web 102 + api 71, macOS 264 native, dossier-kit 73, engine 2,684. |
| 2026-08-09 | Closed a gate gap the fleet found: `packages/dossier-kit` had 73 tests no gate ran — turbo cannot see it and macos:gate does not reach it. Added `swift:gate` and `gate:all`. Also documented that `pnpm gate` reports 16/16 while replaying a cached run, and that `swift test` prints a green `0 tests` summary alongside the real counts. |

| 2026-08-09 | **WAVE 3 COMPLETE.** Four merged. Verified at head: JS 23/23 forced (contract 295, app-mcp 166, web 124, api 101), Swift dossier-kit 179 + macOS 329, engine 2,684. |
| 2026-08-09 | The merge created three integration breaks that existed on no branch: a duplicate `RunTier` across two contract modules, two `dependencies` blocks in Package.swift, and a spec constructing `BudgetsService` at the old arity. Two were the orchestrator's conflict resolutions. This is the class of defect a merge exists to surface — no single branch gate could see any of them. |

| 2026-08-09 | **WAVE 4 COMPLETE.** Four merged. At head, forced: JS 23/23 (contract 483, web 193, api 183, app-mcp 166), Swift kit 246 + macOS 380, macOS app BUILD SUCCEEDED, engine 2,684. |
| 2026-08-09 | The both-sides conflict resolver damaged three code files across Waves 3-4 — it is correct for additive registration and wrong wherever a hunk crosses a syntactic boundary. Every rebase is now verified by a forced gate before its merge, which is what caught all three. |

| 2026-08-09 | **WAVE B COMPLETE.** Five merged (`DOS-macos-reports`, `DOS-run-host`, `DOS-run-persistence`, `DOS-key-vault`, `DOS-app-mcp-publish`), then `DOS-push-transport`. Its first agent died mid-run on a server error with 5 of 8 slices committed; resuming the *workflow* was refused (the run was live with five siblings), and a fresh runner continued in its uncontested worktree from slice 6. Nothing was lost but the conversation. |
| 2026-08-09 | Two more breaks that existed on no branch: `packages/app-mcp`'s exhaustive refusal map missing the `key-unreachable` kind `DOS-key-vault` added, and a `persistence.module.ts` whose bindings referenced imports `DOS-push-transport` had deleted. Both invisible to every branch gate. |
| 2026-08-09 | **FINAL WAVE COMPLETE — 31 of 31 items merged, nothing queued.** `DOS-e2e-hardening`, `DOS-fleet-account-link`, `DOS-env-hygiene`, `DOS-web-landing`. Verified at head, forced: JS 24/24 with 0 cached (contract 597, api 758, web 321, app-mcp 241, admin 51), Swift kit 285 + typefaces 21 + macOS 624 + iOS 60 ×2, macOS BUILD SUCCEEDED, engine 2,684 with zero code diff. |
| 2026-08-09 | The sharpest integration defect of the fleet: `DOS-e2e-hardening`'s FleetLinkStore contract asserted *"a relink moves it"* — the exact behaviour `DOS-fleet-account-link` was removing in the same wave. One runner encoded the defect as correct while its sibling fixed it. Neither branch could see it. |
| 2026-08-09 | `isolation: 'worktree'` on the Workflow call overrode the worktree path in the runner prompts and branched from the default ref, not the fleet branch. Two runners noticed and reset; all four ended correctly based. **Do not pass `isolation: 'worktree'` when the prompt names its own worktree** — they are two different mechanisms and the harness wins. |
| 2026-08-10 | **ROUND 5 COMPLETE.** Seven merged, zero conflicts across both waves — the first round with that. Not luck: `DOS-macos-progress` deliberately left `ShellStore.swift` alone so `DOS-macos-settings-wires` could not collide with it, and the two macOS branches shared no file at all. |
| 2026-08-10 | `DOS-spend-commit` found more than it built: committing `$0` would have deleted the retry budget for **every** runner, because `RecoveryGuard`'s money rule reads a bare `spendCommitted` flag and every spawnable runner commits `$0`. Also a substring match in `budgetRemaining` where `"vercel ai sdk"` and `"vercel ai gateway"` contain each other in neither direction — so the budget row was silently absent for the only metered runner, while every fixture said `"Vercel"`, which the broken test did match. **The suite agreed with the bug.** |
| 2026-08-10 | **ROUND 6 COMPLETE.** Six merged, zero conflicts across both waves again. `DOS-mac-unrendered-states` built the missing budget-limit producer and then established that *still* no run can be refused for money, for an unrelated reason — the only provider-funded runner is `hostedSDK` and is refused before a run exists. It also found three defects nobody was hunting: `KeysBudgetsModel.build` had **no caller**, `Decimal(string:)` truncates so `"1.2.3"` would have become a ceiling of `1.2`, and an unknown `Attention.Kind` would have degraded the **entire** snapshot to `.empty`. |
| 2026-08-10 | One gate defect was ours, not the code's — the readiness check called every branch with commits ready to merge. See "Five things", item 3. |
| 2026-08-12 | **All 23 `feature/DOS-*` branches confirmed 0 ahead of the integration branch** — nothing left to rebase or merge. `main` fast-forwarded 492 commits on the owner's decision; `origin/main` untouched. |
| 2026-08-12 | **Pairing decision taken by the owner:** the first Mac redeems its own code. No API change. `DOS-macos-credential`'s dormant store now has a producer, and five items become buildable. |
| 2026-08-12 | **ROUND 7 briefed — 16 items, the whole remaining register.** Four register entries were dropped rather than briefed because the tree disagreed with them; the follow-up list had gone stale the way `LEDGER.md` once did. Verify a deferred claim against the tree before briefing it. |

---

## ROUND 7 — the wave plan

Sixteen items. Only one internal dependency exists, so the DAG is almost flat and
the schedule is priority-ordered rather than dependency-ordered. Slots refill as
they free; do not barrier on whole waves.

| Wave | Items | Why together |
|---|---|---|
| **1** | `DOS-mac-pairing-redeem` · `DOS-api-report-body` · `DOS-run-attention` · `DOS-stranded-reservations` | The two P0s that unblock others, plus two independent items on different surfaces. `pairing-redeem` gates wave 2. |
| **2** | `DOS-mac-networking` · `DOS-run-in-flight` · `DOS-run-store-concurrency` · `DOS-retention-sweepers` | `mac-networking` needs `pairing-redeem` merged. Keep it away from `run-in-flight` by file: both touch `apps/macos`, and the only reason rounds 5 and 6 had zero conflicts was explicit file discipline between macOS siblings. |
| **3** | `DOS-run-title-summary` · `DOS-app-mcp-tools` · `DOS-vault-history` · `DOS-fleet-link-surface` | Independent, four different surfaces. `run-title-summary` is the owner's original ask and carries the round's product weight. |
| **4** | `DOS-storekit-completion` · `DOS-budget-period-picker` · `DOS-icon-proof-value` · `DOS-standalone-builds` | The tail. `icon-proof-value` and `standalone-builds` are small; `budget-period-picker` touches `packages/contract`, so it merges before anything that consumes a period. |

**Two macOS items must never share a wave slot without a file split stated in
both specs.** That discipline, and nothing else, is why the last two rounds
merged clean.

`DOS-mac-networking` and `DOS-mac-pairing-redeem` both change the pairing surface
and its mock. `pairing-redeem` owns the mock's second frame; `mac-networking`
owns the deposit frame. Neither touches the other's.

### Round 7 live state

| ID | Wave | Status | Run | Worktree / branch |
|---|---|---|---|---|
| DOS-stranded-reservations | 1 | **MERGED** `6130677` | gate 24/24 · `Cached: 0 cached` · api 1075 |
| DOS-run-attention | 1 | **MERGED** `4f2c794` | Swift cold 290/898/75×2 · JS 24/24 |
| DOS-mac-pairing-redeem | 1 | **MERGED** `4036b15` | Swift cold 290/976/75×2 · 0 TS files |
| DOS-api-report-body | 1 | **MERGED** `b087fe2` | JS 24/24 after conflict resolution · e2e 9 passed |
| DOS-mac-networking | 2 | **RUNNING** `wf_f9dfc3e7-908` | `.worktrees/DOS-mac-networking` |
| DOS-run-store-concurrency | 2 | **RUNNING** `wf_d1cb4e3e-887` | `.worktrees/DOS-run-store-concurrency` |
| DOS-retention-sweepers | 2 | **RUNNING** `wf_a5f272fb-7ac` | `.worktrees/DOS-retention-sweepers` |
| DOS-run-in-flight | 3 | queued | — |
| DOS-run-title-summary | 3 | queued | — |
| DOS-mac-unpair | 3 | queued (added mid-round by `DOS-mac-pairing-redeem`) | — |
| DOS-app-mcp-tools | 3 | queued | — |
| DOS-vault-history | 4 | queued | — |
| DOS-fleet-link-surface | 4 | queued | — |
| DOS-storekit-completion | 4 | queued | — |
| DOS-budget-period-picker | 4 | queued | — |
| DOS-icon-proof-value | 4 | queued | — |
| DOS-standalone-builds | 4 | queued | — |

**WAVE 1 COMPLETE — 4 of 4 merged, gates forced green over the MERGED tree:**
JS 24/24 with `Cached: 0 cached` and api at **1109** tests; Swift cold with
**0 `error:` lines**, kit 290, typefaces 21, macOS **976**, iOS 75 ×2.

**Concurrency is capped at 3, not the skill's 8.** This machine sits at load
average ~150 from work that is not this fleet — another session's `codex exec`
and other `claude -p` processes. At that load Mongo's 2 s
`serverSelectionTimeoutMS` and `apps/web`'s 5 s vitest timeout are both too
tight, and round 7 saw **three false red gates and zero real ones** from it. Two
runners independently reached the same operational rule: **never run the Swift
and JS gates concurrently.** Re-run a red gate alone before diagnosing it, and
never raise a timeout to green one — that is how a real regression hides.

### Four things round 7 has already established

**1. Fan-out is NOT reliably available to a workflow-inner runner, and the lane
table is therefore aspirational.** Of round 7's four runners, **one** had the
`Task` tool and used it — `DOS-run-attention`'s leaf reader landed on `haiku`,
verified from the transcript. The other three report having no fan-out tool at
all and ran every phase in-session on Opus at high effort. So this is not a
naming problem with a fix; availability simply varies, and a runner cannot be
told to depend on it.

Two consequences worth planning around. The **cost model is Opus-for-everything**
in practice, not the mixed-lane model the routing table describes — budget for
that rather than for the table. And any instruction that *requires* fan-out
(`ship-feature`'s parallel stages) degrades to a serial in-session pass, which is
slower but not wrong. Keep the lane block in the prompt — it costs little and
pays off in the runs where the tool is present — but do not treat an
"unexercised lanes" note in a report as a runner failure.

**2. Briefs written from spec deferrals go stale, and this round has paid five
times.** Four register entries were already closed before the round started, and
`DOS-run-attention` found its brief's central claim wrong: `DOS-mac-unrendered-states`
(`374db3e`) had already built the Attention row, the lenient decoder,
`HostNotices` and the `#blocked` card, so three of the four producers *and* the
renderer existed. Building the brief literally would have shipped the second
renderer the brief itself forbids. Verified here: `HostNotices.swift` and
`case budget` are both on base. **Check a deferred claim against the tree before
briefing it**, and expect the runner to check it again.

**3. A red gate under fleet load is not a red gate.** A forced run on
`DOS-stranded-reservations`' rebased head read **18/24**: eight `*.mongo.spec.ts`
suites timed out at ~18 s on connect, and `apps/web`'s `env-completeness` sweep
timed out at 5446 ms against a 5000 ms limit. Both are load. Proved from both
ends rather than assumed — the same web test passes in **2005 ms** on the base
with a quiet machine, and the same branch gated **24/24, `Cached: 0 cached`**
once the fleet quieted. `DOS-run-attention` independently diagnosed it as
"pre-existing red on base" and was mistaken for the same reason: it measured
under load. Do not raise the timeout to green a gate; **do** re-run it quiet.

**4. The readiness gate carried five defects, every one found by probing.**
`ahead == 0` reported four fresh branches as MERGED · a whole-line match missed
all seven round-5 merges · `^<ID>(:|$)` missed 21 of 44 because rounds 1–4 merged
as `Merge <ID>: <title>` · worktree-quiet called a live runner READY · and
`set -o pipefail` with `grep -q` turned a **successful** match into a failed
pipeline, so the predicate answered "not merged" for everything, always. That
last one survived a both-directions probe because the probe ran interactively,
where pipefail is not set. **The gate is an aid; a runner's completion
notification is the authority.**


**Wave 1 file split, stated here because runners cannot be messaged mid-flight:**
`DOS-mac-pairing-redeem` owns `design/mocks/html/dossier-pairing-mock.html`;
`DOS-run-attention` owns `design/mocks/html/dossier-macos-mock.html`. Neither
touches the other's. `DOS-api-report-body` adds a module to `apps/api`;
`DOS-stranded-reservations` works its persistence/budgets/credits surfaces — both
were told to name the files they own in their specs.

**Launch lane:** one single-agent `Workflow` wrapper per runner,
`{model: 'opus', effort: 'high', agentType: 'claude'}`. **Not** direct background
`Agent` calls — the model override has been observed not to stick there, and
background agents default to `xhigh` effort with no per-call knob. **Do not pass
`isolation: 'worktree'`** when the prompt names its own worktree: they are two
different mechanisms, the harness wins, and it branches from the default ref
rather than the fleet branch. That cost two runners a self-correction in round 4.



**44 of 44 briefed items merged** onto `ai/monorepo-and-design-contract` across
seven rounds, 492 commits. `main` was fast-forwarded to it on 12 August (owner's
decision, same day); **`origin/main` is untouched at `0.19.0` and nothing is
public.** Verified at the merged head with every gate forced: JS workspace
**24/24 tasks, `Cached: 0 cached`**, Swift kit+typefaces 290, macOS 869, iOS 75.

`docs/features-to-triage/LEDGER.md` carries the per-item merge hashes for rounds
1–6, the round-7 queue, the blocked-items table and the declined-with-a-reason
table. `orchestrator-hierarchy.html` is the same state as a page.

### Round 7 is queued — 16 items, the whole remaining register

Rounds 5 and 6 each promoted a slice of the deferred register. Round 7 is the
rest of it: every follow-up in the tree that a machine here can finish. Three P0s
lead, one of which unblocks the other two macOS items.

**The pairing decision was taken on 12 August and is what makes this round
possible.** The owner chose: *the first Mac redeems its own code.* No API change,
and `POST /v1/pairing/redeem` stays the only route a credential is ever minted on.
That wakes `DOS-macos-credential`'s dormant store and, through it, the Mac's whole
networking path — four features had each deferred to "the Mac's networking path"
as though it were one thing, and `DOS-mac-networking` is the item that makes it
one thing rather than four.

**Four register entries were dropped rather than briefed, because the tree
disagreed with them.** `LiveActivityDriver` has a caller; APNs backoff shipped in
round 5; both Fastfiles carry `DEVELOPMENT_TEAM`; the `APNS_*` keys are gone from
`apps/web/.env.example`; the agent-mode toggle is wired. The follow-up register
went stale exactly the way `LEDGER.md` itself once did — later rounds closed items
and nothing removed the row. **Check a deferred claim against the tree before
briefing it**; that is the third time this fleet has paid for the lesson.

### Five things a reader should not have to rediscover

1. **The merge is where this fleet's worst defects lived.** Six breaks existed on
   no branch and passed on every branch. A forced gate over the merged tree is
   the only instrument that sees them; a green branch gate proves nothing about
   the integration.
2. **Three gates lie.** `turbo` reports success while replaying cache (`--force`,
   and read the `Cached:` line); `swift test` prints a green zero from
   swift-testing beside the real XCTest counts; and stale generated artifacts
   produce failures that are not in the source — a `.next/types/validator.ts`
   naming a deleted route, a Swift object file linking against a memberwise init
   that gained a parameter. Clear the build directory before diagnosing a failure
   in a file nobody touched.
3. **A branch being *ahead* is not a branch being *finished*.** The round-6
   readiness gate reported every branch with commits as ready to merge; acting on
   it would have merged two runners mid-slice, one with a file that did not
   compile. Ahead **plus** a clean worktree **plus** no recent writes.
4. **No spawnable runner can still be refused for money.** Round 6 built the
   missing budget-limit producer, so a ceiling can be set and stored — and then
   found a second lock on the same door: the only provider-funded runner is
   `kind: .hostedSDK` and is refused before a run exists, while every spawnable
   runner has no provider at all. Pinned by a test that fails the day that
   changes. `DOS-cli-spawn`'s surface.
5. **Nothing is pushed.** 492 commits on `main` and the integration branch,
   `origin/main` unchanged. Publishing the control plane is the owner's call.

