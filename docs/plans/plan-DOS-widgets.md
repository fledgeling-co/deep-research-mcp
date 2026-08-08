# plan-DOS-widgets — Live Activities and widgets

**Spec:** `docs/specs/spec-DOS-widgets.md` · **Branch:** `feature/DOS-widgets`
**Tier:** Large — one new shared subsystem plus two new host extensions.

Six slices, engine first. Each is committed on its own; the first three are
compiled and tested by `swift test` with no Xcode involved, so the engine is
provably correct before either host exists.

---

## Slice 1 — the vocabulary and the lifecycle

`packages/dossier-kit/Sources/DossierKit/Widgets/`

- `WidgetSnapshot.swift` — the narrow read of the status contract: live run
  (id, title, machine, runner, `startedAtMillis`, state, member counts, cost
  band), budgets, latest report (title + one-line summary + domain count), fleet
  counts, month spend, attention, `updatedAtMillis`. Decodes the same JSON
  `AppCore.StatusSnapshot` does, ignoring what it does not render.
- `RunProgressView` — `elapsed`, `running`, `done`, `retrying`. **No fraction
  field**; the percentage rule is the type.
- `ActivityLifecycle.swift` — `RunPhase`, `Settlement`, `DismissalPolicy`,
  `ActivityDirective`, and `directive(for:now:)`. The two watchdogs
  (`stallDeadline` 5 min on snapshot age, `absoluteCeiling` 90 min on run
  elapsed) plus `directiveForBudgetRefusal(...)`.

Tests: settled states end; a live run past either deadline ends as `.stalled`;
no input produces `.update` past a deadline; a paused run holds but still
watchdogs; dismissal is `.immediate` only for a user cancel.

## Slice 2 — presentations, timeline, deep links

- `WidgetPresentation.swift` — the family enum and the two entry types.
  `PaperEntry` (paper surfaces, carries tone) and `AccessoryEntry` (glyph,
  headline, detail — **no colour field**). Reductions for all thirteen
  presentations in the spec's §6 table, including the compact island **dropping**
  the title rather than truncating it, and the empty state for every family.
- `WidgetTimeline.swift` — `plan(snapshot:now:family:)`: 60-second entries to a
  30-minute horizon for a live run, one lazy entry when idle, a reload pinned to
  the `stallDeadline` breach, and a per-entry `staleness` computed at that
  entry's own date.
- `DeepLink.swift` — `run`, `budget`, `report`, `fleet`, `newRun`; render and
  parse, round-tripped.

Tests: every family's empty state is non-blank; compact carries no title;
accessory reductions are legible from glyph and number; entry N's staleness
grows with N; the plan's reload count stays inside budget; links round-trip.

## Slice 3 — the fixture that pins the two decoders

`packages/contract/src/status.fixtures.json` — one canonical status document per
scenario (live run, settled, breached budget, empty, stale). Read by
`DossierKitTests` **and** by a new `AppCoreTests/StatusFixtureTests.swift`, both
asserting decoded values field by field.

Same mechanism as `budget.fixtures.json`: drift on either decoder fails the
other's suite. No production code changes in `apps/macos` for this slice.

## Slice 4 — the Mac host

- `apps/macos/Package.swift` gains a path dependency on `packages/dossier-kit`
  and a new `DossierWidgets` library target holding the SwiftUI views that render
  the engine's entries (paper ground, hairlines, mono numbers, the hatched
  breach). A library, not extension-only source, so `swift build` compiles every
  view.
- `apps/macos/Sources/DossierWidgetExtension/` — the `@main` widget bundle and
  its `TimelineProvider`, wired by `project.yml` as an app-extension target
  embedded in the app.
- `MenuBarState` derived from the engine's phase rather than from a second
  reading of the snapshot, so the breathing icon and the widgets cannot disagree.

Gate: `pnpm macos:gate` — `swift build`, `swift test`, `xcodegen`, `xcodebuild`.

## Slice 5 — the iPhone host

`apps/ios` is a scaffold; this is its first real surface.

- `project.yml` gains the `DossierKit` local package, a `DossierWidgets`
  extension target (widget bundle + Live Activity + Control Centre control), the
  App Group, and the `dossier` URL scheme.
- `Sources/Widgets/` — the widget bundle: Home small/medium/large, the three
  accessory families, the `ActivityConfiguration` with its Lock Screen view and
  all three Dynamic Island presentations, and the iOS 18+ Control Centre control.
- StandBy is the Live Activity's Lock Screen view under a size branch, which is
  what the system actually does — not a separate widget.
- `Sources/App/` gains deep-link handling so a tap lands on the right surface.

Gate: `xcodegen` + `xcodebuild -destination 'generic/platform=iOS Simulator'`.

## Slice 6 — gates and verification

- `apps/ios/scripts/gate.sh` + `pnpm ios:gate`, folded into `pnpm swift:gate` and
  `pnpm gate:all`. `apps/ios` has never been compiled by any gate — the same gap
  `dossier-kit` had before `swift:gate` existed.
- Contrast verification of `dossier-widgets-mock.html` in **both** schemes, with
  the theme asserted in the same probe that reports the result, colours
  rasterised through a canvas, the element's own painted background resolved, and
  a **negative control** proving the probe can fail.
- Spec status to In review, deferred children filed.

---

## Ordering and risk

Slices 1–3 have no Xcode dependency at all and carry the acceptance criteria that
matter most, so the highest-value work is also the least likely to be blocked.

The known risks, in order: the iOS widget extension is the first extension target
in this repo and XcodeGen's app-extension wiring is fiddly (mitigated by building
the macOS one first, where the app target and its entitlements already exist);
`ControlWidgetButton`'s ability to reflect live state is an API question that
compiling will answer, and if it cannot, the control ships as a plain button and
the status-light behaviour becomes a stated deferred child rather than a
pretended feature.

`packages/mcp` is untouched. Nothing merges.
