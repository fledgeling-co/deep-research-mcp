# spec-DOS-run-in-flight — the Research section learns that a run exists

**Status:** In Review · **Surface:** macos · **Priority:** P1
**Brief:** `docs/features-to-triage/DOS-run-in-flight.md`
**Deferred by:** `DOS-run-host` (§9.8)
**Plan:** `docs/plans/plan-DOS-run-in-flight.md`

---

## 1. What is actually missing, checked against the tree first

The brief says `RunInFlightView` and `RunStoppedView` are *"built, tested and
drawn by nobody"*. Verified — and it is the only claim in the brief that needed
verifying, because most of what a naive reading would build is already here.

```
grep -rn "RunInFlightView\|RunStoppedView" --include="*.swift" .
```

returns **five files, every one of them a test**: `RunViewTests.swift`,
`RefusalViewTests.swift`, `RunRefusalProjectionTests.swift`, and two doc
comments. Zero production call sites. The brief is right about the gap.

It is wrong, or at least incomplete, about the size of it. Three of the four
things a reader would assume are missing already exist:

| Piece | Where | State |
|---|---|---|
| `RunInFlightView`, `RunStoppedView`, `RunTerminalBlock` | `DossierUI/Runs/RunViews.swift` | **Built** |
| The live-run predicate | `StatusSnapshot.liveRuns` / `.hasLiveRun` (`StatusSnapshot.swift:664`) | **Built** |
| Targeted stop, end to end | `IntentPayload.runId` (`IntentWriter.swift:144`) → `IntentRouter.stop` (`:279`) → `dispatcher.cancel(runId:)` | **Built, no caller** |
| `everRan`, the terminal-block discriminator | `StatusSnapshot.Run.everRan` | **Built** |
| **The section switch** | `RootWindow.swift:242` | **Missing — this feature** |

So this is not "build two screens". It is **one routing change and one caller**.
`SectionDetail`'s Research branch reads

```swift
} else if section == .research && snapshot.runners.contains(where: \.selectable) {
```

— runner availability and nothing else. `DOS-run-host` §9.8 named exactly this:
*"wiring it needs the section to switch on live-run state rather than only on
runner availability."*

### 1.1 The targeted stop is already plumbed; only the button is absent

`IntentRouter.stop` (§3.6 of `spec-DOS-run-host`) is already total over both
paths, and the comment in `App.swift` this spec must not contradict is about the
*second* one:

```swift
if let runId = intent.payload[IntentPayload.runId], !runId.isEmpty {
    return Routing(outcome: .cancelledRun(runId), actions: dispatcher.cancel(runId: runId))
}
```

Every production caller today records `stopRun` with an **empty** payload — the
menu's `⌘.` is the only stop in the product. The `runId` branch has been reachable
since `DOS-run-host` merged and has never been reached. This feature is its first
caller. Nothing in `IntentRouter`, `IntentWriter` or `RunDispatcher` changes.

### 1.2 `DOS-run-attention` does not overlap, checked

`DOS-run-attention` merged at `4f2c794`, which is on this branch's base. Its
`Attention` rows render in **`PopoverView.attention` (`:83`) only** — the menu
bar popover. `grep -rn "attention" apps/macos/Sources/DossierUI` returns no hit
in `Window/` or `Research/`. There is no second renderer risk here: the popover
reports *that* a run failed, in a list of everything needing attention; this
feature draws *what happened to this run*, on the surface the run was started
from. Different surfaces, different questions, no shared view.

---

## 2. Decisions

### D1 — The run cards **stack above** the composer; they do not replace it

The obvious reading of "switch on live-run state" is *replace* the composer with
`RunInFlightView` while a run is live. Rejected, for a reason that only shows up
when you ask what happens next.

A research run is 4–60 minutes. Replacing the composer makes the Research
section **modal on a job that runs for an hour**: a person who starts a run
cannot compose another one, and the app's own host explicitly supports several
live runs at once — that is *why* `⌘.` has to refuse when the count is not one.
Shipping a section that hides the composer for an hour, in a product whose host
is built for concurrency, is a worse bug than the one being fixed.

The escape hatch a replace-design needs is a "New research" control on the
in-flight surface — and the mock does not carry one. `ORCHESTRATOR.md`: *"A
runner that invents a screen the mocks do not carry has exceeded its brief."*

Stacking needs no such control, and it is **this repo's own established
pattern**, not a new one. `SectionDetail`'s Fleet branch already composes two
mock frames in one section:

```swift
PairingPanel(model: pairing, machineName: snapshot.machine.name) { … }
if case .unpaired = pairing.state {} else {
    HairlineDivider()
    if let copy = section.emptyState { EmptyBlock(copy) { … } }
}
```

So Research becomes: **the run cards, a hairline, then whatever the section drew
before.** Nothing that was reachable stops being reachable.

### D2 — One card per live run, so every Stop is targeted

With several live runs, showing one and hiding the others would put the `⌘.`
ambiguity into the UI as well. Each live run gets its own `RunInFlightView`,
most-recently-started first, and each one's Stop carries **that run's id**.

This is what makes the brief's two paths real, and they are now genuinely
different guarantees:

| Path | Payload | Guarantee |
|---|---|---|
| The Stop **on a run card** | `["runId": run.id]` | Stops **that** run. Unambiguous however many are live, because the button was rendered from the run it stops. |
| The menu's `⌘.` | *(empty)* | Stops the one unfinished run when there is exactly one; stops **nothing** when there are several. |

`App.swift`'s comment — *"guessing is how somebody loses the wrong hour"* —
stays true and stays exactly as written. It is a statement about an intent with
no run in hand, and `⌘.` still has no run in hand. This feature does not make
the menu item smarter; it adds a **different** control that never had to guess.
Both are stated in the spec, in the code comments, and asserted by tests.

### D3 — Live is `isLive`; a stopped card is the most recent settled run only

`inFlight` = `snapshot.liveRuns` — `running` or `retrying`, the existing
`StatusSnapshot.Run.isLive`. Not re-derived: that property already carries a
long doc comment explaining why it is narrower than `DossierKit.RunState.isLive`,
and a second opinion about liveness in a view layer is how the two drift.

`stopped` = the **most recently started** run that has settled without producing
a report, and only when it is not one of the above. Three exclusions, each with
a reason:

- **`refusal != nil` is excluded.** `NewResearchView` already draws `RefusalCard`
  for `snapshot.lastRunRefusal`. Routing a refused run to `RunStoppedView` as
  well would draw the same event twice on one screen, and `RefusalCard` is the
  specific one — it names the provider whose ceiling to raise and when the
  period resets. `RunStoppedView` cannot say either.
- **`done` is excluded.** It produced a report; the Reports section is where a
  report is.
- **`paused` and `awaitingAnswer` are excluded.** Neither has stopped.
  `RunsPausedView` and `ClarifyingQuestionView` are the surfaces for those and
  both are deferred children with named owners (§6).

`stalled`, `failed`, `cancelled` and `unrecognised` are drawn.

### D4 — `unrecognised` is drawn as stopped, because the surface states it

`RunState.unrecognised` means *"written by a newer sibling than this build
knows"*, and the enum's own comment sets the rule: *"Stated, never guessed at:
the surfaces say so rather than picking a state that looks close."*

`RunStoppedView.label` already answers `"State not recognised"` for it, and has a
test asserting that word. So the view refuses to claim the run finished; it
claims only that this build cannot name the state. Routing it here means the run
is **visible and honestly labelled**. The alternative — leaving it unrouted —
makes the run vanish from the app entirely, which is a worse lie than a card
saying it does not recognise the state.

"Start again" on that card is safe: it dismisses the card and the composer is
directly below it. It re-runs nothing and cannot duplicate a run.

### D5 — The stopped card is dismissed by its own button, and only in this session

`RunStoppedView`'s existing `onStartAgain` is the dismissal: pressing it drops
the card, and the composer beneath is already the "start again" surface. The
acknowledgement is `@State` on the section — deliberately **not** persisted.

Persisting it would mean writing a preference from the shell about a run, and the
shell's whole contract is *reads `status.json`, writes intents, nothing else*
(`ShellStore`'s own doc comment, R7). A card that returns after a relaunch is a
small cost; a shell that grows a private write path about runs is the failure
that contract exists to prevent.

### D6 — `committedNote` stays nil, and the panel line stays omitted

`RunStoppedView(run:committedNote:onStartAgain:)` accepts a `committedNote`, and
the mock's failed card fills it with *"$0.90 already committed is not refunded"*.
**This feature passes nil.** That money clause is `DOS-widgets` deferred child 5
and nothing on this Mac computes a committed figure for a run — printing one
would be a quote, and costs here are estimate bands (DESIGN.md §7). The mock's
"Check the provider console ↗" button is deferred with it.

The mock's `Panel · 1 paid + 4 free` line stays omitted for
`DOS-run-host` §9.9's reason, and structurally: `RunInFlightView` renders
`run.runner`, a string the writer supplies, and has no field that could carry a
member list. There is nothing to suppress — which is the point, and it is worth
recording that the omission is enforced by the type rather than by care.

### D7 — The elapsed clock ticks once a second, through `TimelineView`

`RunInFlightView(run:now:onStop:)` takes `now` and formats `mm:ss`. Driven only
by `ShellStore`'s 5-second poll, a `mm:ss` counter would jump five seconds at a
time — a visibly broken clock.

The live cards are wrapped in `TimelineView(.periodic(from: .now, by: 1))` and
`now` comes from the timeline context. Precedent: `MenuBarIcon` already drives
the breath through `TimelineView(.animation)`.

**Not gated on Reduce Motion.** `StatusDot` already stops breathing under it and
should; a clock is not choreography, and freezing an elapsed counter would make
it *wrong* rather than calm. DESIGN.md §5 names "a mono elapsed counter" as the
sanctioned pattern precisely because it is the honest quantity.

### D8 — The switch is a pure model in `AppCore`, not a condition in a view body

`ResearchBoard.resolve(snapshot:acknowledgedStoppedRunId:)` returns the two
lists. It lives in `AppCore/Presentation` beside `PopoverModel` and
`ComposerModel`, imports no SwiftUI, and is what the suite asserts. The view
draws what it returns and decides nothing.

---

## 3. What is built

| File | Change |
|---|---|
| `apps/macos/Sources/AppCore/Presentation/ResearchBoard.swift` | **New.** The pure switch: `inFlight`, `stopped`, and `showsComposer`. |
| `apps/macos/Sources/DossierUI/Research/ResearchSection.swift` | **New.** Stacks the run cards over the existing Research content; owns the acknowledgement state and the 1s timeline. |
| `apps/macos/Sources/DossierUI/Window/RootWindow.swift` | Research branch routes through `ResearchSection`; the runner-availability condition moves inside it. |
| `apps/macos/Tests/AppCoreTests/ResearchBoardTests.swift` | **New.** The switch, every state, both exclusions, ordering. |
| `apps/macos/Tests/DossierUITests/ResearchSectionTests.swift` | **New.** Bodies render; the stop payload carries the run id; the menu path stays empty. |

**Files this feature owns, named so the sibling runners in `apps/api` and
`packages/app-mcp` do not collide:** the five above, plus this spec and its plan.
It touches no other file, no JavaScript, and nothing under `packages/mcp`.

---

## 4. Acceptance criteria

1. With a live run in `status.json`, the Research section draws
   `RunInFlightView` for it — the dark terminal block, the pulsing dot, the mono
   elapsed clock, no percentage anywhere.
2. The composer (or the first-run block, when no runner is selectable) is still
   reachable beneath it. A live run never hides it.
3. Pressing Stop on a run card records `stopRun` with `["runId": <that run's id>]`.
4. `⌘.` still records `stopRun` with an **empty** payload. Unchanged.
5. Several live runs draw several cards, each Stop carrying its own id.
6. A `stalled` / `failed` / `cancelled` / `unrecognised` run draws
   `RunStoppedView`; `done`, `paused`, `awaitingAnswer` and refused runs do not.
7. "Start again" dismisses the card; the composer beneath is unaffected.
8. The terminal block draws only when `everRan` and the run has lines —
   unchanged, and now actually reachable.
9. No `committedNote`, no panel line, no fake percentage, one filled red on the
   viewport (the composer's `Start research`).

---

## 5. Design rules this feature draws, and how each is held

| Rule | How |
|---|---|
| The dark terminal block appears only where a run is actually executing | This is that surface, and the only production caller of `RunTerminalBlock`. Guarded twice: `RunTerminalBlock` takes a `StatusSnapshot.Run` so a decorative use cannot be written, and both call sites require `run.everRan`. |
| No fake progress percentages | The only quantity drawn is elapsed, from `ElapsedFormat.clock`. `RunProgress` has no percentage field to render. |
| Costs are estimate bands, never quotes | `run.costBand` — `.free` or `.estimate(low:high:)`. `committedNote` is nil (D6). |
| One proof-red **filled** moment per viewport | The composer's `Start research`. `RunInFlightView`'s Stop is `.ghost`; `RunStoppedView`'s Start again is `.ghost`; the stopped chip is `.warning`, never a filled red bar. |
| An unreachable machine is dimmed, never hidden | Untouched — the composer's "Run on" still owns it. |

---

## 6. Deferred children

| # | Item | Why not here |
|---|---|---|
| 1 | `RunsPausedView`, wired | Built and still drawn by nobody. It is the **offline** state (`snapshot.online`), not a run state, and belongs with whoever owns the offline banner. Routing `paused` runs through a stopped card would be a lie. |
| 2 | `ClarifyingQuestionView`, wired | `DOS-run-host` §9.2, unchanged: it needs a runner protocol that asks questions back mid-run. `awaitingAnswer` therefore draws no card here. |
| 3 | The committed-money clause and "Check the provider console ↗" | D6. `DOS-widgets` child 5 owns the money clause; nothing computes a committed figure per run. |
| 4 | `Panel · N paid + M free` | `DOS-run-host` §9.9. |
| 5 | "Notify me when it lands" | The mock's second button on the running frame. It is a notification feature with no producer, and a dead button is worse than an absent one (`DOS-run-host` §3.8's precedent). |
| 6 | Persisting the stopped-card acknowledgement | D5. Needs a write path the shell's file contract does not grant it. |

---

## 7. Verification record

**Swift gate, cold** — the three real build directories cleared first
(`apps/macos/.build`, `packages/dossier-kit/.build`, `packages/typefaces/.build`;
`rm -rf .build` at the repo root deletes a path that does not exist). Exit 0.

```
dossier-kit    Executed 290 tests, with 0 failures (0 unexpected)
typefaces      Executed  21 tests, with 0 failures (0 unexpected)
macOS          Executed 1040 tests, with 0 failures (0 unexpected)   ** BUILD SUCCEEDED **
iOS iPhone     Executed  75 tests, with 0 failures (0 unexpected)    ** TEST SUCCEEDED **
iOS iPad       Executed  75 tests, with 0 failures (0 unexpected)    ** TEST SUCCEEDED **
```

macOS is 1017 + 23, and the 23 are exactly this feature's two new suites.

**JS gate** — `pnpm exec turbo run lint typecheck build test --force`, run alone
and never beside the Swift gate. Exit 0.

```
Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
api:test  Tests: 285 skipped, 876 passed, 1161 total
```

This branch changes **no JavaScript** — `git diff --name-only` over
`.ts/.tsx/.js/.jsx/.mjs/.cjs/.json/.yaml` returns zero files — so the JS gate is
a statement about the base, reported because it was asked for rather than
because this change could move it. `pnpm-lock.yaml` is untouched: the worktree
was populated with `pnpm install --frozen-lockfile`, which cannot rewrite it, and
a divergent lockfile across rebasing branches is the merge hazard
`ORCHESTRATOR.md` names.

**`packages/mcp`: 0 diff lines.** Verified directly, not assumed.

**`codex: opted out (ORCHESTRATOR.md) -> claude`** for all three out-of-family
gates (triage spec review, plan review, Phase D completeness critic). The fleet
is Anthropic-only; a correct run needing no escalation. Re-grepped before
reporting, per the kill-switch note.

**No fan-out tool.** This session had no `Task` tool, so every phase ran
in-session on Opus at high effort — the outcome three of round 7's four runners
reported, and a correct run rather than a failure.

### The one red gate, measured from both ends rather than labelled flaky

The **first** cold Swift gate printed `** TEST FAILED **` and
`Failed to install or launch the test runner (Mach error -308 — server died)`,
from `IDELaunchiPhoneSimulatorLauncher`, after 62 seconds — and still exited 0.

That is not a masked failure, and the mechanism is worth recording because it
looks exactly like one. `apps/ios/scripts/gate.sh` runs each test step **twice**:
once piped to `grep … || true`, where the exit status is discarded and the counts
are printed, and once with output discarded, where `set -e` takes the status from
`xcodebuild` itself. The `-308` killed the *piped* iPhone attempt, so that step
printed a failure and no counts; the enforced re-run passed, which is why the
script reached the iPad step at all and why the gate exited 0.

The cost was evidence, not correctness: the iPhone's count was never printed.
Re-run alone on a quieter machine, the iOS gate produced `Executed 75 tests` for
both simulators and `iOS gate green`, and the final cold gate above reproduced
it. Labelled **load**, not flake, on two-sided evidence — it failed under fleet
load and passed clean twice — and on the fact that this branch changes no iOS
file at all. No timeout was raised.

### Two things found while building that the spec had not

1. **`NewResearchView.body` is a `ScrollView`.** Stacking the run cards above it
   inside the section's own scroll view would have nested one `ScrollView` in
   another, giving the inner one unbounded height — the composer would scroll
   inside a scrolling section. Fixed by extracting `formContent` and leaving
   `body` as `ScrollView { formContent }`: no signature changes, no initialiser
   parameter added, and nothing else renders differently.

2. **`EmptyBlock` renders its action with `style: .proof`.** The first-run
   block's "Start research" is therefore a filled red, exactly as the composer's
   is. It matters only because this feature is the first to compose the two
   halves in one section — and they are mutually exclusive by construction, so
   the budget is one either way. This is why `ResearchBoard.accentBudget` is
   asserted over the whole composition rather than over any single card.

## 8. Progress — delivered

Delivered on `feature/DOS-run-in-flight`, **stopped before merge** as instructed.

| Commit | What |
|---|---|
| `b1de53a` | The spec |
| `710d6c3` | The plan |
| `2028a0b` | Slice 1 — `ResearchBoard` and its 15 cases |
| `d40a463` | Slices 2–3 — `ResearchSection`, the routing change, the targeted stop |
| `c93e02e` | The accent budget over the composition |

Every acceptance criterion in §4 is met. `App.swift` is **not in the diff** —
its `stopRun` comment is untouched and still true, which §D2 required.
