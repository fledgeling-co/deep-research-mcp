# plan-DOS-run-lifecycle — dispatch, progress, recovery

**Spec:** `docs/specs/spec-DOS-run-lifecycle.md` · **Branch** `feature/DOS-run-lifecycle`

Seven slices, vocabulary first. The order is the dependency order: nothing above
can be built correctly before the thing below it exists, and the two languages
are pinned to each other before either has a caller.

---

## 1. The lifecycle vocabulary — `packages/contract/src/lifecycle.ts`

The intellectual core. Failure classification, backoff, the recovery decision,
the settle invariant, progress-without-a-percentage, question routing, and the
wire shapes. Plus `lifecycle.fixtures.json`, which slice 2 reads.

**Done.** 253 contract tests (was 147).

## 2. The Swift mirror — `packages/dossier-kit/Sources/DossierKit/RunLifecycle.swift`

The same rules in Swift, pinned to slice 1 by the shared fixture file both
suites read. The Mac decides on its own whether to retry, often with no network
and never with a server in the loop, so the two must not drift.

**Done.** 101 kit tests (was 73).

## 3. The run store — `apps/macos/Sources/DossierRunLifecycle/`

A new SPM target: the append-only journal, the record replayed from it, the
atomic status writer, and the intent inbox. Separate from `AppCore` because
`RunStoreBoundary` asserts the shell cannot resolve into the run store, and that
claim only means something while the shell cannot import the code that owns it.

**Done.**

## 4. The engine — `RunEngine.swift`

Intent consumption, the budget refusal, the runner guard, supervision,
retry/park/pause, stall detection, settlement. Returns ACTIONS rather than
spawning, so the whole recovery loop is assertable with no subprocess, no
network and no clock.

**Done.** macOS 307 tests (was 264).

## 5. The macOS surfaces — `apps/macos/Sources/DossierUI/Runs/`

Run in flight (the dark terminal block), the clarifying-question interview, the
stalled/failed card, the offline paused card.

**Done.**

## 6. The API — `apps/api/src/runs/`

Guarded dispatch, progress re-derived at read time, question routing to the
origin device, stop.

**Done.** api 85 tests (was 71).

## 7. The web — `apps/web/app/runs/`

`/runs`: the live run with its terminal block, ordering, and the refusal cards.

**Done.** web 114 tests (was 102).

---

## What each slice was NOT allowed to do

Recorded because these are the three ways this feature could have gone wrong
quietly, and each was a real temptation while writing it:

- **Define a second device model.** `packages/contract/device.ts` owns it. The
  arbitration in `ORCHESTRATOR.md` exists because two device tables already had
  a duplicate-key reproduction in this repo.
- **Define a second budget model.** `BudgetGuard` / `decideSpend` own it. The
  API's `start` calls `BudgetsService.preflight`; the engine calls the Swift
  guard. Neither forms its own opinion.
- **Build a second way to invoke a runner.** `DossierRunners` produces an
  execution as a value. The engine spawns what that seam returns and has no
  argv-building code of its own.
