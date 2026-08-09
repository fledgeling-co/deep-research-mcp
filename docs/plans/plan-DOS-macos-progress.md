# plan-DOS-macos-progress

Spec: `../specs/spec-DOS-macos-progress.md`. Six slices, bottom-up: the values
and the decision first, then the ceiling, then the transport, then the one line
in `RunHost.tick` that gives all of it a caller, then the phone, then the note.

Each slice is committed as it goes green.

**Files touched, and the ones deliberately not.** Everything Mac-side lands in
`apps/macos/Sources/DossierRunLifecycle/Host/` plus one method body in
`RunHost.swift`. `ShellStore.swift` is **not edited** — the reporter is a
defaulted `RunHost` parameter, so the shell's construction site compiles
unchanged and a sibling working in the shell cannot collide with this.

---

## Slice 1 — the report values and the delta

New: `Host/ProgressReport.swift`, `Host/ProgressLedger.swift`.
Tests: `Tests/DossierRunLifecycleTests/ProgressLedgerTests.swift`.

- `RunProgressReport { runId: String; members: [Member] }`, `Member` carrying
  `id, state, label, failure, clearFailure, detail, attempt` — the DTO's fields
  and no others. `Encodable`, omitting nil rather than emitting null, because
  `forbidNonWhitelisted` is on and `clearFailure` is the DTO's own way of saying
  "cleared" (an omitted `failure` means "unchanged", not "none").
- Truncation at the DTO's caps: `detail` 200, `label` 60 (spec §11).
- `ProgressLedger` — the per-run memory. `reports(for records: [RunRecord], now:)`
  returns the reports owed:
  - a run whose reportable member fields are byte-identical to the last reported
    set yields nothing (A2);
  - a run never reported yields its whole member set;
  - a run that has settled yields its terminal set once, then never again (A7);
  - `disown(runId:)` marks a run unreportable for the process (A6).
- The comparison is on a computed `signature`, so adding a field to `Member`
  without adding it to the signature is a compile error rather than a silent
  under-report.

## Slice 2 — the ceiling

New: `Host/ProgressRateLimiter.swift`.
Tests: `Tests/DossierRunLifecycleTests/ProgressRateLimiterTests.swift`.

- `static let routeCeilingPerMinute = 240`, with
  `runs.controller.ts`'s `@Throttle` named in the doc comment as its source.
- Sliding window over supplied `now` — no `Date()` inside, so the suite proves
  the window without waiting a minute.
- `permit(now:) -> Bool`. Full window ⇒ `false` ⇒ the report is dropped and
  counted, never queued (spec §3).

## Slice 3 — the transport

New: `Host/ProgressTransport.swift` (protocol + `RecordingProgressTransport`),
`Host/CloudProgressTransport.swift`.
Tests: `Tests/DossierRunLifecycleTests/ProgressWireTests.swift`.

- `protocol ProgressTransport: Sendable { func send(_ report: RunProgressReport, to endpoint: URL, credential: String, completion: @escaping @Sendable (ProgressOutcome) -> Void) }`
  — `Void`-returning and non-throwing by signature (spec §4).
- `ProgressOutcome { case delivered, notFound, unauthorised, failed(String) }` —
  the four the ledger branches on, and no `Error` passthrough.
- `CloudProgressTransport`: `URLSession` data task, `POST
  {endpoint}/v1/runs/{percentEncoded(id)}/progress`, `Authorization: Bearer …`,
  `Content-Type: application/json`, 20s timeout matching `DossierAPI.timeout`.
  Resumes and returns; the completion runs on URLSession's queue.
- `ProgressWireTests` encodes a report and asserts the exact key set against the
  DTO's whitelist, plus the two truncations and the `clearFailure`/`failure`
  split (A8).

## Slice 4 — the caller

Edited: `Host/RunHost.swift` only.
Tests: `Tests/DossierRunLifecycleTests/RunHostProgressTests.swift`.

- `RunProgressReporter` (in `ProgressReport.swift`) composes ledger + limiter +
  transport + the two closures from spec §5, and exposes
  `report(records:now:) -> Summary`.
- `RunHost.init` gains `progress: RunProgressReporter? = nil`, and `tick`
  calls it after `dispatcher.tick` and before `publish` — the state reported is
  the state this tick produced.
- `TickReport` gains `progressReportsSent: Int`,
  `progressReportsSuppressed: [String]`, `progressReportErrors: [String]`,
  mirroring how `publishError` is returned rather than logged.
- Tests: A4 (a throwing/hanging/500 transport leaves every record untouched and
  the tick's other outcomes intact), A5 (nil credential ⇒ 0 sent, 1 suppressed,
  0 errors), A6 (404 ⇒ disowned, second tick sends nothing), A7 (a run driven to
  settled reports its terminal members exactly once).

## Slice 5 — the phone

Edited: `apps/ios/Sources/App/LiveActivityDriver.swift`.
New: `apps/ios/Sources/App/LiveActivityTicker.swift`, and its construction in
`App.swift`.
Tests: `apps/ios/Tests/AppTests/LiveActivityDriverTests.swift`.

- `LiveActivityDriver.reconcile` reads the `Outcome` and returns early on
  `.absent` / `.unreadable` (spec §7, A9). The reader becomes a protocol
  (`SnapshotReading`) with `WidgetSnapshotReader` conforming, so the suite can
  drive all three outcomes; the default stays `WidgetSnapshotReader()`.
- `LiveActivityTicker` — an `ObservableObject` owning a `Timer` on
  `.common`, started on scene-active and stopped otherwise, matching
  `RunLoopTickScheduler`'s reasoning about menus. Cadence: 30s
  (`ActivityLifecycle.staleWindow`), not 5s — the phone is not the writer, and
  the loop exists for the watchdogs.
- `App.swift` constructs it in the existing `WindowGroup` with
  `.onChange(of: scenePhase)`. Guarded `if #available(iOS 16.2, *)`, matching
  the driver's own availability.
- Tests assert: absent ⇒ no directive applied; unreadable ⇒ likewise; a `.read`
  snapshot with a live run ⇒ the directive the lifecycle decided. ActivityKit
  itself has no simulator seam, so the assertions are on the decision the driver
  reached, not on a system Activity.

## Slice 6 — the note

- `## 14. Delivered` on the spec: slices, what the build found, verified/not.
- No `LEDGER.md` edit — the id is pre-allocated and siblings are live.

---

## Gates

| Surface | Command | Why |
|---|---|---|
| JS workspace | `pnpm gate -- --force`, assert `Cached: 0 cached` | Nothing JS changes; this proves it |
| Swift kit + macOS | `pnpm swift:gate`, grep `Executed [0-9]+ tests` | The suites this feature adds to |
| macOS app build | `pnpm macos:gate` | `pnpm gate` does not compile Swift |
| iOS | `pnpm ios:gate` | Slice 5 |
| Engine | `git diff --stat` over `packages/mcp` must be 0 | Off limits |
