# plan-DOS-run-in-flight — three slices, every named symbol verified first

**Spec:** `docs/specs/spec-DOS-run-in-flight.md` · **Size:** Small
**Branch:** `feature/DOS-run-in-flight` · **Worktree:** `.worktrees/DOS-run-in-flight`

Every symbol this plan names was read in the tree before it was written down,
because the last three items in this fleet each found a brief claiming something
was missing that was not.

## Verified starting position

| Symbol | Location | Shape |
|---|---|---|
| `StatusSnapshot.liveRuns` / `.hasLiveRun` | `AppCore/State/StatusSnapshot.swift:664` | `[Run]` / `Bool`, filter on `\.isLive` |
| `StatusSnapshot.Run.isLive` | `:265` | `state == .running \|\| state == .retrying` |
| `StatusSnapshot.Run.everRan` | `:172` | `Bool`, defaults true on decode |
| `StatusSnapshot.lastRunRefusal` | `:669` | most recent run, only if `refusal != nil` |
| `RunInFlightView` | `DossierUI/Runs/RunViews.swift:77` | `init(run:now:onStop:)`, `now` and `onStop` defaulted |
| `RunStoppedView` | `:228` | `init(run:committedNote:onStartAgain:)`, both defaulted |
| `IntentPayload.runId` | `AppCore/State/IntentWriter.swift:144` | `"runId"` |
| `IntentRouter.stop` | `DossierRunLifecycle/Host/IntentRouter.swift:279` | branches on non-empty `runId` |
| `SectionDetail` Research branch | `DossierUI/Window/RootWindow.swift:242` | `section == .research && snapshot.runners.contains(where: \.selectable)` |
| `HairlineDivider`, `EmptyBlock`, `Lab` | `DossierUI/Components/Primitives.swift` | exist |

**The memberwise-init hazard applies to this change.** `SectionDetail.init` and
`RootWindow.init` both carry long defaulted parameter lists, and this plan does
**not** add a parameter to either — the switch is internal. That is deliberate:
adding a defaulted parameter to a memberwise init makes the old symbol vanish and
every previously-compiled caller fails at *link* time (CLAUDE.md, four
occurrences). Slice 2 adds no init parameter anywhere.

---

## Slice 1 — `ResearchBoard`, the pure switch

**New:** `apps/macos/Sources/AppCore/Presentation/ResearchBoard.swift`
**New:** `apps/macos/Tests/AppCoreTests/ResearchBoardTests.swift`

```swift
public struct ResearchBoard: Equatable, Sendable {
    public let inFlight: [StatusSnapshot.Run]     // most-recently-started first
    public let stopped: StatusSnapshot.Run?
    public let showsComposer: Bool                // any runner selectable

    public static func resolve(
        snapshot: StatusSnapshot,
        acknowledgedStoppedRunId: String? = nil
    ) -> ResearchBoard
}
```

Rules, exactly as spec §D3/§D4:

- `inFlight = snapshot.liveRuns` sorted by `startedAt` descending.
- `stopped` = the run with the greatest `startedAt` among runs whose state is
  `.stalled`, `.failed`, `.cancelled` or `.unrecognised`, **and** `refusal == nil`,
  **and** whose `id != acknowledgedStoppedRunId`. Nil otherwise.
- `showsComposer = snapshot.runners.contains(where: \.selectable)` — the existing
  condition, moved rather than restated.

`stopped` is computed independently of `inFlight`: a Mac with one live run and
one older failed run shows both, which is correct — they are different runs.

Tests (XCTest, `AppCoreTests`): empty snapshot → nothing, no composer; one
running run → one card; running + retrying → two, newest first; `done` → no
stopped card; `paused` and `awaitingAnswer` → no stopped card; refused run → no
stopped card (`RefusalCard` owns it); `unrecognised` → stopped card;
acknowledged id → suppressed, and a *different* id does not suppress it; oldest
of three failures is not the one chosen; `showsComposer` false when every runner
row is unselectable.

**Green when:** `swift test` passes with the new cases counted.

---

## Slice 2 — `ResearchSection`, and the routing change

**New:** `apps/macos/Sources/DossierUI/Research/ResearchSection.swift`
**Edit:** `apps/macos/Sources/DossierUI/Window/RootWindow.swift`

```swift
public struct ResearchSection: View {
    // snapshot, standings, onWayOut, onStop, onStart, emptyState copy, ownedBy
    @State private var acknowledgedStoppedRunId: String?
}
```

Body, top to bottom in a single `ScrollView`:

1. `TimelineView(.periodic(from: .now, by: 1))` wrapping
   `ForEach(board.inFlight, id: \.id)` → `RunInFlightView(run:now:onStop:)`,
   `now` from the timeline context (§D7). `onStop` calls
   `onIntent(.stopRun, [IntentPayload.runId: run.id])`.
2. `RunStoppedView(run:committedNote: nil, onStartAgain:)` when `board.stopped`
   is non-nil; `onStartAgain` sets `acknowledgedStoppedRunId = run.id`.
3. `HairlineDivider()` when anything was drawn above **and** something is drawn
   below — the Fleet branch's own pattern.
4. `board.showsComposer ? NewResearchView(…) : EmptyBlock(firstRunCopy)` — the
   two things the section drew before, unchanged.

`RootWindow.swift`: the branch at `:242` becomes `section == .research`
unconditionally, delegating to `ResearchSection`. The runner-availability test
moves into `ResearchBoard.showsComposer`; it is not deleted, and the fall-through
`else if let copy = section.emptyState` stops being the path Research takes.
`ShellSection.research.emptyState` is still the copy the no-runner branch draws,
read through the same property — the first-run block is not duplicated.

Watch: `SectionDetail`'s `content` is an explicit `@ViewBuilder` because with
four branches the compiler stopped inferring `Group`'s content type (its own
comment). Keep it a `@ViewBuilder` and keep the branch count from growing —
this change *reduces* it by one.

**Green when:** the macOS target builds and every existing test still passes.

---

## Slice 3 — the section's own suite

**New:** `apps/macos/Tests/DossierUITests/ResearchSectionTests.swift`

Following `RunViewTests`' established shape — construct the view and touch
`.body`, which is what this suite can assert without a host app:

- `ResearchSection(...).body` renders for: nothing live, one live run, two live
  runs, a stopped run, a stopped run plus a live run, and no-runner + live run
  (proves a live run draws even when the composer cannot).
- **The stop payload.** The `onStop` closure is invoked directly with a known
  run and the recorded `(kind, payload)` asserted to be
  `(.stopRun, ["runId": "dr_x"])`. This is the assertion the feature exists for.
- **The menu path is untouched.** Assert `IntentPayload.runId` is absent from the
  payload a no-id stop records — i.e. that `ResearchCommands`' `store.record(.stopRun)`
  shape (empty dictionary) is still what `IntentWriter` accepts, so both paths
  remain distinguishable at the router.
- `RunStoppedView` acknowledgement: `ResearchBoard.resolve` with the id returns
  nil, asserted in Slice 1; here only that the closure is wired.

**Green when:** `pnpm swift:gate`, cold, with `Executed N tests` up on every
suite and no count regressed.

---

## Gate order

1. `rm -rf apps/macos/.build packages/dossier-kit/.build packages/typefaces/.build`
   — the repo root has no `.build` and clearing it there is a no-op that leaves a
   warm tree (CLAUDE.md).
2. `pnpm swift:gate`, alone. Capture `$?` immediately; grep `Executed [0-9]+ tests`
   rather than reading the tail, because swift-testing prints a green zero beside
   the real counts. Baseline: kit 290, typefaces 21, macOS 1017, iOS 75 ×2.
3. `pnpm exec turbo run lint typecheck build test --force`, alone, **not**
   concurrently with the Swift gate. Assert `Cached: 0 cached`. Baseline 24/24.
   This branch contains no JavaScript, so a red here is base or load, not this
   change — prove which before reporting it.
4. `git status --porcelain --untracked-files=all` and a 0-line diff over
   `packages/mcp`.

## Out of scope, recorded

Spec §6's six deferred children. In particular nothing here wires
`RunsPausedView` or `ClarifyingQuestionView`, and no file outside the five in
spec §3 is touched.
