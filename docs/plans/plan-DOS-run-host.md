# plan-DOS-run-host — seven slices, bottom-up

**Spec:** `docs/specs/spec-DOS-run-host.md` · **Branch:** `feature/DOS-run-host`
**Base:** `ai/monorepo-and-design-contract`

Bottom-up, so every slice compiles and its tests run before the next one starts.
Nothing above slice 5 draws a pixel, which means the whole payload-and-host half
is asserted before any view exists to hide a defect in it.

`Package.swift` is not edited. Every type lands in a target whose dependencies
already reach what it needs — see the spec's §5 note.

---

## Slice 1 — the band, and the mono name a member prints

**Files**
- `apps/macos/Sources/DossierRunLifecycle/Host/ResearchEstimate.swift` (new)
- `apps/macos/Sources/DossierRunners/RunnerIdentity.swift` (+ one property)
- `apps/macos/Sources/DossierRunners/RunnerCatalogue.swift` (+ six values)
- `apps/macos/Tests/DossierRunLifecycleTests/ResearchEstimateTests.swift` (new)
- `apps/macos/Tests/DossierRunnersTests/RunnerCatalogueTests.swift` (+ cases)

**What**

`ResearchEstimate.band(tier:billing:)` returning `AppCore.CostBand`, per spec
§3.3: `.subscription` → `.free`; `.metered` and `.unconfirmed` → the tier's band
read from `DossierKit.Credits.tierEstimates`. Plus `note(for:)` returning the
descriptor's own `billingNote` so the reason travels with the number.

`RunnerDescriptor.terminalLabel` — `claude-cli`, `codex-cli`, `cursor-cli`,
`eve`, `vercel-ai-sdk` — the short mono name the terminal block's member column
prints. It goes on the descriptor because that file's header already says the
display strings there **are** the design contract and are pinned by tests.

**Tests**
- The band for every (tier × billing) pair, with the numbers read from
  `Credits.tierEstimates` rather than written as `1`/`3`/`7`, so the two cannot
  drift apart silently.
- `.subscription` is `$0` and `formatted` is `"$0"`.
- Every `RunnerID` has a `terminalLabel`, all six are distinct, and none exceeds
  the width the block's member column allows.

**Done when** `swift test --filter ResearchEstimate` and `--filter RunnerCatalogue`
pass.

---

## Slice 2 — the status contract grows a picker

**Files**
- `apps/macos/Sources/AppCore/State/StatusSnapshot.swift`
- `apps/macos/Sources/DossierRunLifecycle/Host/RunnerProjection.swift` (new)
- `apps/macos/Tests/AppCoreTests/StatusSnapshotCompatibilityTests.swift` (new)
- `apps/macos/Tests/DossierRunLifecycleTests/RunnerProjectionTests.swift` (new)

**What**

`StatusSnapshot.RunnerOption` — `id`, `label`, `modelLine`, `selectable`,
`chipTitle`, `detail`, `tone` — and `runners: [RunnerOption]` on the snapshot.
`AppCore` cannot see `RunnerStatus`, so this is a read model over it, exactly as
`Device` is a read model over the pairing contract.

A hand-written `StatusSnapshot.init(from:)` that `decodeIfPresent`s **every**
field. Not only the new one: the synthesised decoder throws on any missing key
and `StatusReader` degrades a throw to `.empty`, so one absent field blanks the
budgets, the fleet and the spend together. That is the shipped `KeyStorageState`
shape and it costs four lines to not have.

`RunnerProjection.option(for: RunnerStatus)` reads `isSelectable`, `chipTitle`
and `detail` off the status rather than restating any of them.

**Tests**
- A status JSON with no `runners` key decodes, and its budgets, fleet and spend
  survive intact.
- A status JSON missing `attention` likewise — the regression the tolerant
  decoder is really for.
- Projection parity: for each of the four `RunnerState` shapes the option's
  strings are identical to the status's own, and an unselectable option always
  carries a non-empty `detail`.

**Done when** `--filter StatusSnapshotCompatibility` and `--filter RunnerProjection`
pass and `AppCoreTests` is green.

---

## Slice 3 — the payload, and the composer's decisions as values

**Files**
- `apps/macos/Sources/AppCore/State/IntentWriter.swift` (+ `ResearchPayload`)
- `apps/macos/Sources/DossierRunLifecycle/Host/ComposerModel.swift` (new)
- `apps/macos/Tests/DossierRunLifecycleTests/ComposerModelTests.swift` (new)

**What**

`ResearchPayload` — the four keys (`question`, `runner`, `tier`, `targetId`)
named once in `AppCore`, so the composer and the host cannot disagree about a
string literal. No new `Intent.Kind`.

`ComposerModel`: given `[RunnerOption]`, the fleet, this machine and the current
selection it answers — which runner rows exist, which target rows exist and which
are disabled with what reason (spec §3.7), the estimate band and its note, whether
Start is enabled, and the payload to write. `question` is trimmed and bounded at
20,000 characters, matching `startRunRequestSchema`.

**Tests**
- The payload has exactly four keys and none of them names money (spec §3.2),
  asserted as a set so a fifth key fails the test.
- Start is disabled on an empty or whitespace question, and on no selectable
  runner.
- Target rows: this Mac selectable; every fleet device present, disabled, with a
  non-empty reason; nothing hidden.
- The estimate follows the selected runner's billing, and changing tier changes
  it.
- Accent budget: the model declares one filled red for the screen.

**Done when** `--filter ComposerModel` passes.

---

## Slice 4 — the host

**Files**
- `apps/macos/Sources/DossierRunLifecycle/Host/StartRequestFactory.swift` (new)
- `apps/macos/Sources/DossierRunLifecycle/Host/IntentRouter.swift` (new)
- `apps/macos/Sources/DossierRunLifecycle/Host/RunnerAvailabilityCache.swift` (new)
- `apps/macos/Sources/DossierRunLifecycle/Host/RunHost.swift` (new)
- `apps/macos/Sources/DossierRunLifecycle/Host/HostTicker.swift` (new)
- `apps/macos/Tests/DossierRunLifecycleTests/RunHostTests.swift` (new)
- `apps/macos/Tests/DossierRunLifecycleTests/IntentRouterTests.swift` (new)
- `apps/macos/Tests/DossierRunLifecycleTests/HostTickerTests.swift` (new)

**What**

`StartRequestFactory.make(from:intentId:machine:)` → `Result<StartRequest,
Refusal>`. It derives the estimate (never reads one from the payload), the
provisional title (spec §3.9), and one member whose id is the `RunnerID` raw
value — which is what `CataloguePlanner` already resolves — and whose label is
the `terminalLabel` from slice 1.

`IntentRouter` — total switch over `Intent.Kind`, consuming every intent it reads
and naming the owning feature at each case it does not act on (spec §3.5).
`stopRun` per §3.6.

`RunnerAvailabilityCache` — probe on the first tick, then at most every 30
seconds, clock injected.

`RunHost` — `recover()` once, then `tick(now:)`: drain the inbox through the
router, `dispatcher.tick(now:)`, publish. It owns no timer and no `RunLoop`.

`HostTicker` — the only piece that knows about wall-clock scheduling, with the
scheduling call injected so the suite never waits five seconds.

**Tests**
- **The brief's first criterion.** A member fails transiently at T, is scheduled
  to retry at T+30s; `tick(now: T+29)` produces no dispatch and `tick(now: T+31)`
  produces one. No window, no timer, nothing but `tick`.
- A tick with no runs writes `status.json` anyway — the file that had no writer.
- Every `Intent.Kind` is consumed exactly once, including the seven the host does
  not own; asserted by iterating `Kind.allCases` so a new kind fails here.
- A replayed `startResearch` intent yields one run, not two, and commits no
  second spend (the idempotence `IntentInbox.runId(for:)` provides, asserted
  through the host rather than assumed).
- A payload naming an unknown runner is refused with a stated reason and the
  intent is still consumed — a poison intent cannot loop for ever.
- `stopRun` with a run id cancels that run; with none and one live run, cancels
  it; with none and two live runs, cancels nothing.
- The probe runs once across two ticks 5 seconds apart, and again after 30.

**Done when** `--filter RunHost`, `--filter IntentRouter`, `--filter HostTicker`
pass and `RunStoreTests` is **unchanged and still green** — the fourth acceptance
criterion.

---

## Slice 5 — the composer screen

**Files**
- `apps/macos/Sources/DossierUI/Research/NewResearchView.swift` (new)
- `apps/macos/Sources/DossierUI/Runners/RunnerPicker.swift` (+ one initialiser)
- `apps/macos/Sources/DossierUI/Window/RootWindow.swift`
- `apps/macos/Tests/DossierUITests/NewResearchViewTests.swift` (new)

**What**

The mock's New Research frame, in its order: Question · Runner + (Run on, Depth,
Before-you-spend) · Start research. The estimate card sits above the button in
source order as well as on screen.

`RunnerPicker` gains `init(options:selection:)`; the shipped
`init(statuses:selection:)` becomes a thin adapter onto the same row renderer, so
`RunnerPickerTests` keeps passing untouched and there is one implementation of
the disabled-row treatment rather than two.

`RootWindow`/`SectionDetail`: `onIntent` becomes
`(Intent.Kind, [String: String]) -> Void`, and `.research` renders the composer
when any runner is selectable and the existing Welcome block otherwise (§3.10).

**Tests**
- One filled-red moment, declared and asserted.
- The estimate card precedes the button.
- Every runner row is present including unavailable ones; every target row
  including undispatchable ones; each disabled row carries its reason in its
  accessibility value, not only in colour.
- No `--info` on this screen.

**Done when** `--filter NewResearchView` and `DossierUITests` pass and
`swift build` compiles every view.

---

## Slice 6 — end to end, with a real child

**Files**
- `apps/macos/Sources/AppMain/ShellStore.swift`
- `apps/macos/Sources/AppMain/App.swift`
- `apps/macos/Tests/DossierRunLifecycleTests/RunHostAcceptanceTests.swift` (new)

**What**

`ShellStore.record(_:payload:)` already takes a payload; the call sites gain one.
`App.swift` constructs the host and starts the ticker on launch, and stops it on
termination. This is the only place `RunLoop` appears.

The acceptance test is the brief's third criterion with nothing faked:

```
ComposerModel.payload ▶ IntentWriter ▶ a real intent file
  ▶ RunHost.tick ▶ IntentRouter ▶ StartRequestFactory ▶ RunEngine.start
  ▶ RunDispatcher ▶ RunnerGuard ▶ posix_spawn(/bin/echo)
  ▶ the child's stdout ▶ journal ▶ StatusWriter ▶ status.json
  ▶ StatusReader ▶ StatusSnapshot.Run.lines
```

The assertion is that the question typed into the composer comes back out of a
real process and appears in the lines `RunTerminalBlock` draws. `/bin/echo`
prints its argv, so this also proves the model and effort flags survived into a
real process's arguments — and that the composer's question did.

**Done when** `--filter RunHostAcceptance` passes.

---

## Slice 7 — gates, ledger, and the honest record

- `pnpm gate --force` (JS untouched; run it anyway because a merge proves nothing
  from cache).
- `pnpm swift:gate` — and read it for `Executed [0-9]+ tests`, never for the
  swift-testing `0 tests` line.
- `pnpm mcp:gate` only to prove `packages/mcp` is untouched; `git diff --stat` on
  that path must be empty.
- `docs/features-to-triage/LEDGER.md`: `DOS-run-host` → In review. Append-only.
- Spec §9 reconciled against what was actually deferred, and any defect found
  while building recorded rather than quietly fixed.

---

## Risks, named up front

| Risk | Handling |
|---|---|
| `StatusSnapshot` is a shared contract and a sibling may be adding a field | The tolerant decoder makes a field added on either side non-breaking, which is the mitigation and also the right code. |
| `RunnerCatalogue` display strings are pinned by tests owned by `DOS-runners` | Adding a property is additive; the existing pins are not edited. |
| Probing six binaries on a timer | 30-second cache, clock injected, asserted. |
| A host that ticks while a spawner's handler is mid-flight | `RunDispatcher` already owns the only lock on `RunEngine` and exposes `withEngine`; the host never touches the engine directly. |
| The composer looks finished and cannot dispatch remotely | Stated on the row (§3.7) rather than discovered by a user. |
