# spec-DOS-mac-unrendered-states — three producers with no renderer, and a refusal that cannot happen

**Status:** In Review · **Surface:** macos · **Priority:** P1
**Brief:** `docs/features-to-triage/DOS-mac-unrendered-states.md`
**Deferred by:** `DOS-run-host` (§9.7 item 7), `DOS-spend-commit` (§8 items 1 and 2),
`DOS-macos-progress` (§12.5)
**Plan:** `docs/plans/plan-DOS-mac-unrendered-states.md`

---

## 1. The problem, measured

Four facts about the Mac, each verified against the tree before this was written.

1. **`RunHost.budgetLimits` defaults to `{ [] }`** and nothing on this Mac ever
   supplied one. `ShellStore` builds `RunHost(dispatcher: RunDispatcher(engine:
   RunEngine()))` with every other argument defaulted, so the dispatcher also took
   `UnbudgetedSpendAuthority` — the type whose whole job is to allow. Grepping
   `BudgetSpendAuthority` outside its own file returned **only
   `SpendLedgerTests`**. The refuse-before-spend path was reachable from the
   suite and from nowhere else in the product.
2. **A refusal renders as a failure.** `RunDispatcher.refuse` journals the
   sentence and calls `engine.failed`, which projects to `state == .failed` with
   the refusal in `lines`. `RunStoppedView` then draws it — chip *Failed*, the
   **dark terminal block**, and *Start again*. The mock draws a refused run at
   `#blocked` as a wash card with no terminal block and three ways out, and
   DESIGN.md is explicit that the dark block appears only where a run is actually
   executing. A refusal is not a run.
3. **`RunHost.TickReport.refusals` renders nowhere**, and neither does
   `TickReport.progressReportsSuppressed`. Both are computed every tick and both
   are discarded by the only caller.
4. **The Keys & budgets screen was unreachable.** `KeysBudgetsModel.build` had no
   caller in `Sources/`, so `RootWindow` always received `KeysBudgetsModel(rows:
   [])`, whose `isEmpty` is `true`, and the section always fell through to the
   shell's empty state. The `Set a budget` control existed in a screen nothing
   drew, and recorded `setBudget` **with an empty payload** into a router that
   consumed it as `unowned`.

Item 1 is the keystone. Without a producer the other three describe states the
app cannot reach — which is why `DOS-spend-commit` could only prove refusal at
unit level.

### 1.1 The second blocker, found while building the first

The brief names one reason a run cannot be refused for money. There are two, and
the other one is not this feature's to remove.

`RunnerFunding.provider(for:)` names exactly **one** provider-funded runner — the
Vercel AI SDK. `RunnerCatalogue` gives that runner `kind: .hostedSDK`. So
`StartRequestFactory` refuses it before a run is created (*"has no command line,
so this Mac cannot start it as a process"*) and `RunDispatcher` refuses it again
at dispatch. Every runner this Mac can actually spawn is a `.subscription` or an
`.unconfirmed` CLI, and `RunnerFunding` returns `nil` for all of them — so
`BudgetGuard` is asked about no provider and allows unconditionally.

The ceiling this feature produces is therefore real, reaches the authority, and
refuses correctly when asked. It is not yet *asked by a spawned run*, for a reason
that lives in the runner catalogue rather than here — building an execution path
for the Vercel AI SDK is `DOS-cli-spawn`'s surface and would mean this feature
reading a provider key it is not allowed to read.

`BudgetProducerAcceptanceTests.testEverySpawnableRunnerIsUnfundedSoNoRunReachesTheCeilingYet`
asserts the condition rather than describing it, so the day a metered subprocess
runner lands that test fails and somebody reads this section. §9 carries the
child.

## 2. What this item is not

- **Not a second budget authority.** `BudgetGuard.decide` stays the only verdict
  and `SpendLedger` stays the only source of what has been spent. This feature
  supplies the **ceiling** and renders the **answer**.
- **Not a period picker.** `packages/contract`'s `SELECTABLE_BUDGET_PERIODS` holds
  one value, `calendar-month`, and the Swift side accepts exactly that set. The
  decode vocabulary keeps all three; the write vocabulary keeps one.
- **Not a networked budget.** `PUT /v1/budgets/:provider` exists in `apps/api`.
  This Mac holds its own ceiling on its own disk; reconciling the two is
  `DOS-cloud-sync`'s shape and is deferred (§9).
- **Not a dismissal model.** No `dismissNotice` intent is invented (§3 D6).

## 3. Decisions

### D1 — The ceiling is written by the host, from an intent, and never by the shell

The shell records intent and never performs it, and that rule has no exceptions —
it is what makes a wedged UI unable to damage a run. So the budget editor writes
`setBudget` with a payload, and `IntentRouter` — already the **only** consumer of
`~/.dossier/intents/` — grows the route that persists it.

`IntentPayload` gains three keys (`limitCents`, `warnThreshold`, `period`), which
is the list `Intent.Kind.setBudget`'s own doc comment has named since it was
written. `VaultDepositTests` asserts that list exhaustively so that "a provider
key cannot reach an intent file" stays a property of the enum; the three new keys
are money and a threshold, and none of them is a secret.

### D2 — The store is a file at `~/.dossier/budgets.json`, host-owned

A sibling of `status.json`, not a member of the run store. `ShellPaths` computes
it, for the reason `ShellPaths` computes everything else: one place, so no caller
can point a writer somewhere else. `RunStoreBoundary` already refuses any shell
write outside `intents/`, so "the shell cannot write a ceiling" needs no new
guard — it is the existing one, and `BudgetLimitStoreTests` asserts the path is
outside both `intents/` and `runs/`.

`UserDefaults` was the alternative and was rejected: the process that reads the
ceiling is the host, the host is the thing that may later move into a launchd
agent, and `RunHost` "keeps the engine what it is" precisely by owning no
process-local state. A file survives that move verbatim.

### D3 — The write is validated against `packages/contract`, not against taste

`BudgetLimitRequest.parse` mirrors `setBudgetRequestSchema`: `limitCents` a
non-negative integer no greater than `MAX_LIMIT_CENTS` (100,000,000),
`warnThreshold` in `[0.5, 1)` defaulting to `0.8`, `period` in the **selectable**
set. Every bound is a constant on the Swift type, and
`BudgetLimitStoreTests.testEveryBoundEqualsTheTypeScriptLiteral` reads
`packages/contract/src/budget.ts` and pins each to the literal there — the way
`KeyStorageParityTests` already pins the enum it mirrors.

A payload that fails to parse is **refused with a sentence**, not ignored. Zero is
a legitimate value and means *clear this ceiling* — an absent budget refuses
nothing, and a zero ceiling that refused everything would be the failure
`BudgetPosition.resolve` already refuses to make.

### D4 — A refusal travels as a value, from the guard to the card

The `#blocked` card names a provider, quotes a remainder against a ceiling, and
offers a way out that resets on a stated date. None of that can be recovered from
a rendered sentence, and this codebase's rule is that nothing reconstructs a
sentence from a code.

So `RunRefusal` — headline, detail, provider label, reset label — is journalled on
the `memberFailed` event that already records the refusal, replayed onto
`RunRecord.refusal`, projected onto `StatusSnapshot.Run.refusal`, and rendered.
Every hop is `Optional`, so a journal or a status file written before this field
existed replays and decodes unchanged.

The headline has **one producer**: `BudgetGuard.headline(for:)`, extracted from
`decide` and called by it. The Mac's authority returns the same sentence
`apps/api` would, because it is the same function.

### D5 — The card is chosen by whether anything ever ran, not by the failure class

`RunRecord.Member.everDispatched` is *"true once this member reached `running`,
and never false again"* — the existing settlement discriminator. A run whose
members were all never dispatched is a run in which nothing executed, and that is
exactly the state DESIGN.md means by "a refusal is not a run".

`StatusSnapshot.Run.refusal` is therefore populated only for a run that carries a
refusal **and** never dispatched. `RunRefusedView` has no access to `run.lines`
and takes no header string, so it cannot paint the dark block even by mistake —
the same structural guard `RunTerminalBlock` uses by taking a whole
`StatusSnapshot.Run` rather than a list of strings.

### D6 — Two lifetimes for two kinds of notice, and neither is invented

A **suppressed progress report** is a standing condition — *"This Mac is not
paired with a fleet."* It is recomputed from the current tick and held for exactly
as long as it keeps recurring. Nothing latches, nothing expires, and no window is
invented.

A **refused intent** is an event. It is latched by `HostNotices` for the life of
the host process, capped at the five most recent and deduplicated by message. A
relaunch clears them, which is a rule a person can hold in their head, and no
retention window is invented. The alternative — a `dismissNotice` intent — is a
new kind, a new payload, a new control and a new mock for a state the composer
already makes rare, and it is deferred rather than guessed at (§9).

### D7 — The composer refuses before the press, and it is the same card

A run that would be refused is a different state from a run that was refused, so
it gets its own renderer reachable from its own state: `ComposerModel.spendRefusal`
asks `BudgetGuard.decide` with the band it already computed and the standings the
status file already carries, and `Start research` is disabled with the reason
stated. It draws the **same** `RefusalCard`, so there is one implementation of the
treatment and two states that reach it — rather than a second path that "also
shows refusals".

`startBlockedReason` gains the refusal at the **end** of its ladder: a person with
no runner signed in should be told that first, because it is the thing they can
act on.

### D8 — The Mac's third way out is not the mock's third way out

The mock offers *Raise the limit · Run without OpenAI · Wait until 1 Sep*, drawn
for a panel. `StartRequestFactory` creates **one member per run** — its own
comment: *"inventing four more members here would put a panel in the ledger that
never ran"* — so "run without X" names nothing this Mac can do. The Mac offers
*Raise the limit · Choose a different runner · Wait until 1 Sep*: the same three
positions, the middle one saying what is actually available. Stated here rather
than left as a silent divergence from the mock.

### D9 — `Attention.Kind` decodes leniently, because this change adds cases

`StatusSnapshot`'s own decoder is field-by-field precisely because *"one enum case
missing from `KeyStorageState` emptied the whole Spend tab"*. `Attention.Kind` had
the synthesised decoder, which throws on an unknown raw value — and a throw inside
`decodeIfPresent([Attention].self)` propagates and degrades the **entire**
snapshot to `.empty`. Adding `refusal` and `suppressed` to that enum without
fixing it would arm exactly that bug for every already-shipped build.

So `Kind` gains `unrecognised` and `RunState`'s lenient `init(from:)`. The
existing three cases are untouched.

## 4. Scope

**In:** `apps/macos/Sources/{AppCore,DossierRunLifecycle,DossierUI,AppMain}`,
`packages/dossier-kit/Sources/DossierKit/Budget.swift`,
`design/mocks/html/dossier-macos-mock.html`, the four Swift test targets.

**Out:** `packages/mcp` (0 diff lines), `apps/api`, `apps/web`, `apps/ios`,
`design/DESIGN.md`, `packages/contract` (read as the authority, not edited),
`docs/features-to-triage/LEDGER.md`.

## 5. Acceptance criteria

| # | Criterion |
|---|---|
| A1 | A `setBudget` intent with a valid payload persists a `BudgetLimit`, and the next `RunHost.tick` publishes a budget row whose limit is that ceiling. |
| A2 | With a ceiling in place and the band exceeding the remainder, a dispatch is **refused**: no child is spawned, nothing is committed, and the run carries a `RunRefusal`. |
| A3 | The same run before this feature would have been refused by nothing: with the store empty, the identical dispatch proceeds. |
| A4 | A refused run projects `refusal != nil` and a run that failed after dispatching projects `refusal == nil`, discriminated by `everDispatched`. |
| A5 | `RunRefusedView` renders the chip, the headline, the detail and the three ways out, and has no path to `RunTerminalBlock`. |
| A6 | `ComposerModel.spendRefusal` refuses a press that `BudgetGuard` would refuse, and `canStart` is false with the reason stated. |
| A7 | An invalid `setBudget` payload is refused with a sentence, persists nothing, and reaches the attention list. |
| A8 | `TickReport.refusals` and `progressReportsSuppressed` both reach `StatusSnapshot.attention`; suppressions do not outlive their cause and refusals are capped at five. |
| A9 | A status file carrying an `Attention.Kind` this build does not know decodes to `.unrecognised` and the rest of the snapshot survives. |
| A10 | Every bound in `BudgetLimitRequest` equals its `packages/contract` literal. |
| A11 | The accent budget on every new viewport holds: the budget editor spends its one filled moment on Save, and the refusal card spends none. |
| A12 | `packages/mcp` has 0 diff lines. |

## 6. Verification record

Run at `857e2a4`, on the branch, after `rm -rf apps/macos/.build`.

| Gate | Command | Result |
|---|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` | `Tasks: 24 successful, 24 total` · **`Cached: 0 cached, 24 total`** |
| Swift | `pnpm swift:gate` | dossier-kit `Executed 75 tests, with 0 failures`; typefaces `Executed 7 tests, with 0 failures`; macOS `Executed 869 tests, with 0 failures` + `** BUILD SUCCEEDED **`; iOS gate green |
| Published engine | not run | `git diff base...HEAD -- packages/mcp` is **0 lines**. A12. |

### The first forced JS run failed, and it was not flaky

`api#test` failed with 98 of 946 tests down and `dossier-app-mcp:test` failed
beside it. Run directly a minute later, `apps/api` passed 50 suites. That is the
shape the fleet is warned not to dismiss, so it was reproduced rather than
re-run: moving `packages/contract/dist` aside and running `apps/api`'s suite
gives `Cannot find module '@dossier/contract'` from every spec that imports it.

It is the ordering fragility `DOS-macos-credential` §7 already recorded —
*"`packages/app-mcp`'s build fails when `packages/contract/dist` is absent … on a
genuinely cold worktree the first `turbo … --force` failed at that task and every
re-run passed 24/24 uncached"* — reproduced exactly, on a cold worktree, in a
package this branch does not touch. `DOS-app-mcp-publish`'s surface. Not fixed
here, and named so the next runner does not spend the diagnosis again.

## 7. Design rules this feature draws, and how each is held

| Rule | How |
|---|---|
| A breached budget is never a filled red bar | `MeterStyle` still has no red case; the refusal card is an `--error` **border and wash** with a `chip-err`, and `RefusalCardModel.accentBudget` declares **zero** filled-red moments. Asserted. |
| One filled red per viewport | **Zero** on both new surfaces, asserted as values. `Save budget` is `--ink` filled, which `AccentBudget` does not count and should not: it is emphasis, not alarm. `KeysBudgetsModel` spends none on the screen the sheet opens over, and the refusal card spends none because an `--error` wash beside a filled `--proof` asks the reader to rank two reds. |
| Costs are estimate bands | The refusal card quotes `SpendRefusal.message`, which is built from `Money.format` over both ends of the band. No code path here produces a single number for a cost. |
| No fake progress percentages | Nothing added exposes a fraction. |
| The dark terminal block only where a run executes | `RunRefusedView` receives no lines and calls no block. Asserted structurally. |
| `--info` marks provenance, never run status | The refusal card uses `error`; the attention rows use `warning` for a refusal and `neutral` for a suppression. No `info` is spent on either. |

## 8. Progress — delivered

Six slices on `feature/DOS-mac-unrendered-states`, each committed as it went
green.

| Commit | Slice |
|---|---|
| `d8c1b3b` | The mock, alone: `#budget`, `#attention`, and `#blocked`'s second card. |
| `24e458e` | The producer: `BudgetLimitStore`, the `setBudget` route, `RunHost.budgeted`, and the Keys screen wired at all. |
| `775e492` | `RunRefusal` and `everRan`, journal to status file. |
| `eab7eb8` | The three renderers, and the terminal block behind `everRan`. |
| `857e2a4` | `HostNotices`, the lenient `Attention.Kind`, and the popover's list. |

### Four things found while building that the brief did not name

1. **A second reason no run is refused for money.** §1.1.
2. **The Keys & budgets screen had no caller.** `KeysBudgetsModel.build` appeared
   nowhere in `Sources/`, so the section always fell through to the shell's empty
   state and the control this feature needed as its home opened nothing.
3. **`Decimal(string:)` reads as far as it understands and stops.** `"1.2.3"`
   parses as `1.2` and `"25abc"` as `25`, so a typo would have become a ceiling
   silently — and a silent ceiling refuses runs for a reason nobody can see. The
   shape is now checked before the parse. Found by the suite.
4. **`Attention.Kind` would have blanked the whole snapshot.** It had the
   synthesised decoder, and it sits inside an array decoded with
   `decodeIfPresent`, so one unknown row throws, the throw propagates, and
   `StatusReader` degrades everything to `.empty`. Adding two cases without
   fixing it would have armed the `DOS-ios-shell` bug for every shipped build.

## 9. Deferred children

| Child | Why |
|---|---|
| **Reconciling the Mac's ceiling with `PUT /v1/budgets/:provider`** | Two stores of one ceiling is the duplicate-table failure this fleet arbitrated once already. The Mac is authoritative offline; deciding which side wins when both have written is `DOS-cloud-sync`'s shape, and it needs a product decision rather than a wiring job. |
| **A spawnable metered runner** | §1.1. The one provider-funded runner in the catalogue is `hostedSDK` and has no execution path on this Mac, so no *spawned* run reaches the ceiling yet. Giving the Vercel AI SDK one means reading a provider key, which `DOS-run-host` deliberately keeps out of this half of the system. `DOS-cli-spawn`'s surface, and the assertion in `BudgetProducerAcceptanceTests` fails the day it lands. |
| **Dismissing a notice** | D6. A `dismissNotice` intent is the honest answer if refused intents ever stop being rare; inventing the kind, the payload, the control and the mock for a state the composer already prevents would be building ahead of evidence. |
| **A period picker** | `SELECTABLE_BUDGET_PERIODS` holds one value, and the TypeScript comment records that widening it before a picker existed was a reachable 500. The Swift editor therefore states the period rather than offering it. |
| **Warning at the threshold** | `BudgetNotice` is the latch and `warnThreshold` now has a producer, but "email + push" needs a delivery path this Mac does not have. The card already states the threshold; nothing sends. |
| **`Run without <provider>`** | D8. It becomes real when a run has more than one member, which is `DOS-run-host`'s panel composition. |

## 10. What cannot be verified here

- That a person pressing `Raise the limit` on a refused run lands on the right
  provider's editor **in a running app**. The routing is a value
  (`RefusalCardModel.raiseLimitProvider`) and is asserted; the SwiftUI navigation
  it drives is exercised by construction in `DossierUITests` and not by a driven
  UI, because `apps/macos` has no XCUITest harness.
- That a refusal reaches a paired phone. The progress reporter sends run
  reports; a refused run settles, so it reports terminally — but no phone exists
  in this repo to observe it.
