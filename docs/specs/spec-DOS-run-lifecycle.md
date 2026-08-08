# spec-DOS-run-lifecycle — dispatch, progress, recovery

**Status:** In progress · **Branch** `feature/DOS-run-lifecycle` · **Base** `ai/monorepo-and-design-contract`
**Brief:** `docs/features-to-triage/DOS-run-lifecycle.md` · **Priority** P0
**Surfaces:** `packages/contract` · `packages/dossier-kit` · `apps/macos` · `apps/api` · `apps/web`

---

## 1. What this is

The spine. A run is dispatched from any client to a named machine or the cloud, its
progress is visible everywhere, its clarifying questions come back to whoever started
it, and it notifies when it lands.

**Failure handling is the feature.** lifeline measured this exact class on this exact
shape of work: across 1,054 workflow runs 646 had quietly lost at least one agent, and
of 1,816 dead agents **every cause but one was temporary**. The defect this exists to
prevent is named in the brief: *a run reporting "completed" having lost work*.

That measurement inverts the default. A naive implementation treats an unrecognised
error as fatal; the evidence says the opposite is true 1,815 times out of 1,816. So
**permanence must be proven, not assumed** — an unclassified failure retries.

## 2. What is already built, and is not re-derived

Wave 1 and Wave 2 are merged. This feature is the writer for a seam they left open.

| Merged surface | What this feature does with it |
|---|---|
| `AppCore/State/StatusSnapshot.swift` | Its own doc comment says *"`DOS-run-lifecycle` … writes this file; the shell only ever reads it."* This feature is that writer. |
| `AppCore/State/ShellPaths.swift` | `runStoreDirectory` (`~/.dossier/runs/`) is named there *only* so `RunStoreBoundary` can assert the shell never reaches it. This feature owns it. |
| `AppCore/State/IntentWriter.swift` | The shell records `startResearch` / `stopRun` intents. This feature consumes them. |
| `DossierRunners` | `RunnerGuard.decide` → `RunnerExecution`, a **value** (argv or hostedSDK). This feature is the thing that spawns it. There is no second invocation builder. |
| `packages/contract` `budget.ts` / `DossierKit` `BudgetGuard` | Refuse before spend. Commitments are charged at the band's **high** end. No second budget model. |
| `packages/contract` `device.ts` / `dispatch.ts` | `decideDispatch` is the target guard. No second device table. |

**Three things this feature must not do:** define a second device model, define a
second budget model, or build a second way to invoke a runner.

## 3. Decisions the mocks already made

The mocks are authoritative on behaviour. These are read off them, not invented.

| Rule | Source |
|---|---|
| Retry ceiling is **30 attempts** | macOS + web + iOS run-in-flight: `grok-cli retrying — rate limited, attempt 2 of 30` |
| A rate-limited member is a **warning, not a failure** | macOS run-in-flight caption: *"it parks and resumes when capacity frees"* |
| Stall window is **15 minutes** of no forward progress | macOS failed frame: `no forward progress for 15m — marked stalled` |
| **Stalled is its own state**, chip `chip-warn`, not failed | macOS failed frame carries `Stalled`, `dot-warn` |
| Offline **pauses**, never fails, and re-charges nothing | macOS offline: *"Paused, not failed … Nothing is lost and nothing is re-charged."* iOS: same |
| Progress is a pulsing dot and a mono elapsed counter | Every run frame. `12:04` / `elapsed`. **No percentage anywhere.** |
| Cost is a band | `~$3–7`, never a quote |
| The dark terminal block appears only on a run actually executing | macOS `#running`, iOS run frame, web dashboard |
| The interview is free and says so | `Free · nothing has spent yet` chip |
| A question also goes to the phone, and answering there continues the run here | macOS clarify: `Also sent to · iPhone (Luke) · answered there, it continues here` |

### 3.1 The brief's two open questions, answered

**Q1 — retry ceiling, and whether it differs per runner.** 30, and it does not differ.
The mock states `attempt 2 of 30` for a CLI member, and lifeline's own cap is 30. One
ceiling is also the honest one: the ceiling exists to bound a loop, not to model a
vendor, and a per-runner table would be five numbers nobody measured.

**Q2 — is a paid run that dies after the provider accepted it ever retried
automatically?** **No.** The mock settles it in its own words:

> `$0.90 already committed is not refunded` … *"The provider accepted the job, so the
> estimate committed to the ledger stands. Retrying starts a new run and a new charge."*

This is the most expensive rule in the feature, so it is **structural rather than
remembered**: an attempt carries `spendCommitted`, and the recovery decision returns
`.failed` for a committed attempt *whatever the cause class says*. The cheap failure
mode — an infrastructure blip retrying a job the provider already accepted, buying a
second report — cannot be reached, because the branch that would do it does not exist.

## 4. The model

### 4.1 A run, and its members

A run is a panel: one run, one or more **members** (a provider, or a CLI). The mocks
draw member counts (`2 running · 2 done · 1 retrying`) beside one run state, so the two
levels are real and are modelled separately.

**Run states** (extends the merged `StatusSnapshot.RunState`):

| State | Meaning | Live? |
|---|---|---|
| `running` | at least one member working | yes |
| `retrying` | a member is between attempts | yes |
| `awaitingAnswer` | the interview is open, nothing has spent | yes |
| `paused` | offline; resumes on reconnect | yes |
| `stalled` | no forward progress inside the stall window | terminal-ish, distinct from failed |
| `done` | **every dispatched member reached a terminal outcome** | no |
| `failed` | at least one member permanently failed and none can continue | no |
| `cancelled` | a person stopped it | no |

`stalled` and `awaitingAnswer` are added by this feature. The merged enum lacked both
and the brief requires stalled distinctly from failed and from running.

### 4.2 The invariant that is the whole point

> **A run settles as `done` only when every dispatched member has a terminal outcome.**

`settleRun` is a total function over member outcomes and has **no branch that returns
`done` with an unsettled member**. A run with an unaccounted member settles `stalled`,
never `done`. This is the type-level form of the defect the brief names: *a run
reporting "completed" having lost work*. lifeline's 646-of-1,054 number is what happens
when this invariant is a convention instead of a function.

### 4.3 Failure classification

Cause classes, and what each does:

| Class | Examples | Action |
|---|---|---|
| `transient` | 5xx, connection reset, ECONNREFUSED, killed by signal, non-zero exit with no diagnosis | **retry** with backoff |
| `capacity` | 429, usage/quota limit, "resets at" | **park** until capacity frees, then resume |
| `offline` | no route to host, DNS failure, interface down | **pause** the whole run; resume on reconnect |
| `permanent` | argument parse failure, auth revoked, unknown model, refused prompt | **fail** |

Two rules make this match the evidence rather than intuition:

1. **Unclassified is `transient`.** Not `permanent`. 1,815 of 1,816.
2. **`offline` and `capacity` do not consume the retry budget.** Neither is the
   runner's fault and neither is bounded by attempts: the mock says the internet
   dropping *"costs you nothing"*, and a usage cap resolves on a clock, not on a
   counter. Only `transient` burns attempts.

### 4.4 Backoff

Exponential with full jitter: `min(cap, base * 2^(attempt-1))` then a jittered draw
inside that. `base` 2s, `cap` 5 min, ceiling 30 attempts. The jitter source is injected
so the schedule is deterministic under test, and asserted against the shared fixtures.

### 4.5 Progress has no percentage, structurally

`RunProgress` carries elapsed seconds and member counts. It has **no percentage field
and no method that returns one** — the same technique as `MeterStyle` having no red
case. A 4–60 minute job cannot honestly compute one, and a type that cannot express the
violation is cheaper than a review that has to catch it.

### 4.6 Clarifying questions

A question is raised before spend, carries the run id and the **origin device** recorded
at dispatch, and is answerable from any paired device in the fleet while being
attributed to the answerer. The run sits in `awaitingAnswer`, which is live but has
spent nothing. Answering anywhere continues the run where it is executing.

## 5. The durability design

Lifted from lifeline, which the product brief names as the architecture to copy.

```
~/.dossier/
  status.json          written atomically by the engine, read by the shell
  intents/             written by the shell, consumed by the engine
  runs/<runId>/
    run.json           materialised state, atomic replace
    journal.jsonl      append-only, one event per line, monotonic seq
```

- **The journal is the truth; `run.json` is a cache of it.** Recovery replays the
  journal, so a process killed between append and materialise loses nothing.
- **Append-then-materialise, never the reverse.** The irreversible record lands first
  (CP §6.14: never fire the side-effect before the marker can be persisted).
- A torn final line is discarded on replay: JSONL's one honest property is that a
  half-written line is syntactically detectable.
- The UI holds no state a run depends on, so killing it cannot damage a run. Already
  enforced structurally by `RunStoreBoundary`; this feature is the other half of it.

## 6. Slices

1. **The lifecycle vocabulary** — `packages/contract/src/lifecycle.ts` + shared
   fixtures + tests. Classification, backoff, settle invariant, progress, question
   shapes, wire schemas.
2. **The Swift mirror** — `DossierKit/RunLifecycle.swift`, pinned to the TS side by the
   same fixture file both suites read.
3. **The run store** — new SPM target `DossierRunLifecycle` in `apps/macos`: journal,
   atomic writes, crash replay, status projection.
4. **The engine** — intent consumption, budget refusal before spend, runner guard,
   supervision, retry/park/pause, stall detection.
5. **macOS UI** — run in flight (the dark terminal block), clarifying questions,
   stalled/failed, offline paused.
6. **The API** — `apps/api` runs module: guarded dispatch, progress, question routing
   to the origin device.
7. **The web** — the dashboard's live run and the refusal states.

## 7. Out of scope, and why

- **iOS native surfaces.** `apps/ios` is a bare `App.swift` with no shell; building one
  is `DOS-macos-shell`'s counterpart, not this. The vocabulary lands in `DossierKit`,
  which is already `.iOS(.v17)`, so the phone inherits the rules when it exists.
  Live Activities are `DOS-widgets`.
- **Push delivery.** The transport is `DOS-auth-billing` / `DOS-widgets`; this feature
  produces the routed notification and its payload.
- **Vercel Sandbox execution.** Cloud dispatch is guarded and modelled here; the
  sandbox itself is cloud work.
- **`packages/mcp`.** Off limits, untouched, verified at 0 diff lines.

## 8. Progress

**Status: In review.** All seven slices delivered. Plan:
`docs/plans/plan-DOS-run-lifecycle.md`.

### Gate evidence, every one forced

| Surface | Result |
|---|---|
| JS workspace (`turbo … --force`) | **19/19**, 0 cached |
| `packages/contract` | 253 tests (was 147) |
| `apps/api` | 85 tests (was 71) |
| `apps/web` | 114 tests (was 102) |
| `packages/dossier-kit` | `Executed 101 tests, with 0 failures` (was 73) |
| `apps/macos` | `Executed 307 tests, with 0 failures` (was 264) |
| macOS app target | `** BUILD SUCCEEDED **` |
| `packages/mcp` | 2,684 tests, 360 doc links — **0 diff lines** |

### Defects found and fixed while building this

Recorded because each was invisible to review and only one was in new code.

1. **`existing?.offline ?? online == false`** parses as
   `(existing?.offline ?? online) == false` — Swift's `??` binds tighter than
   `==`. Every run was marked offline, settled `paused`, and never dispatched
   again. Four tests caught it.
2. **`.memberRetrying` replay never restored `resumeAt`**, so a retrying member
   had no resume deadline and the tick would never pick it up. A retry that
   never retries is indistinguishable from a lost member.
3. **`StatusSnapshot.RunState` threw on an unrecognised case**, and
   `StatusReader` degrades any decode failure to `.empty` — so a sibling adding
   a seventh state would have blanked the budgets, the fleet and the spend on
   every older build.
4. **`DesignRuleTests` asserted over a hand-written list of six states** and
   would have kept reporting green while silently not looking at the new ones.
5. **The terminal block's inks.** `semantic(.ok)` is `#1F7A4D` in the light
   scheme and measures **3.28:1** on `#17181A` — a `done` line painted with it
   is unreadable in the DEFAULT scheme while looking correct in dark.
6. **`Date.now()` during render** on `/runs`. Elapsed is a difference between
   two *server* timestamps; the browser's clock is the wrong one.

### Deferred, with reasons

- **iOS surfaces** — `apps/ios` is a bare `App.swift` with no shell. The rules
  are in `DossierKit`, which is already `.iOS(.v17)`, so the phone inherits them.
- **Push transport** — `DOS-widgets` / `DOS-auth-billing`. This feature produces
  the routed notice and its payload; `RecordingRunNotifier` records the intent.
- **Cloud run persistence** — runs are in memory in `apps/api` in every
  configuration. Stated in `persistence.module.ts` rather than left to be found:
  a cloud run's progress does not survive an API restart yet. The Mac, which is
  where a run actually executes, keeps its own durable journal and does not
  depend on it.
- **The process-spawning adapter** — the engine returns `EngineAction.dispatch`;
  wiring that to `Process` is a thin, untestable layer deliberately left at the
  edge.

