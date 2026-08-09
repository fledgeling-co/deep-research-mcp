# spec-DOS-macos-progress — close the loop from the Mac to the phone

**Id:** DOS-macos-progress · **Surface:** macos · ios · **Pri:** P1
**Status:** In Review · **Brief:** `../features-to-triage/DOS-macos-progress.md`
**Deferred by:** DOS-push-transport (§9.1), DOS-run-lifecycle

---

## 1. The gap, measured rather than described

Two ends of one wire exist and the wire does not.

- `apps/api/src/runs/runs.controller.ts:87` — `POST /v1/runs/:id/progress`,
  device-authenticated, fleet-scoped, throttled at 240/min. `grep -rn
  "runs/.*progress" apps packages --include='*.swift'` returns nothing: **no
  client calls it.** Its only exercise is `runs.service.spec.ts`.
- `apps/ios/Sources/App/LiveActivityDriver.swift` — complete, and constructed by
  nobody. `grep -rn "LiveActivityDriver" apps/ios/Sources` matches the
  declaration and nothing else.

The Mac is the only process that knows a member advanced: `RunDispatcher`
receives the child's output, `RunEngine.progressed` journals it, and
`RunHost.tick` publishes it — to a file on this Mac and nowhere else.

## 2. The load-bearing decision: the host reports, and it reports a DELTA

Reporting belongs to `RunHost.tick()`, after the dispatcher has advanced the
engine and before the tick returns. Three reasons, in order of weight:

1. **`ShellStore`'s rule.** The shell reads `status.json` and writes intents and
   can do nothing else — its own doc comment says so, and that is what makes a
   wedged UI unable to damage a run. A network call from the shell would be the
   first exception to a rule whose value is that it has none.
2. **The host already has the truth and the clock.** `tick(now:)` is a pure turn
   over supplied time; `HostTicker` is the only thing that knows a wall clock.
   Reporting from anywhere else means a second schedule.
3. **The engine must stay spawn-free and network-free.** `RunEngine` returns
   *actions* and never performs them, which is what lets the whole recovery loop
   be asserted with no subprocess, no network and no clock. A `URLSession` inside
   it would end that.

**A delta, not a heartbeat.** The tick fires every 5s whether or not anything
changed. Posting on every tick would burn the route's allowance describing a run
that has not moved, so `ProgressLedger` keeps the last member set reported per
run and emits only when the reported fields actually differ. A quiet run costs
nothing; the stall watchdog server-side is fed by `lastProgressAt`, which is
exactly what a *changed* report should move.

## 3. The rate ceiling, and why a delta alone is not enough

The route is `@Throttle({ limit: 240, ttl: 60_000 })` and
`DeviceThrottlerGuard` keys it on `device:<id>` — so 240/min is this Mac's whole
allowance for this route, shared by every run it is executing.

A delta bounds the common case and not the worst one: a five-member panel whose
members flip state independently produces a changed member set on most ticks, and
`HostTicker.interval` is 5s, so N concurrent runs cost up to 12N posts/min. Twenty
concurrent runs would breach it.

`ProgressRateLimiter` is a sliding window over the same number the route
declares, held as one constant with the route named beside it. When the window is
full the report is **dropped, not queued**: a queue that drains after the window
delivers a description of a run's past, and an in-memory queue that dies with the
process is worse than an honest gap (the reasoning `DOS-push-transport` §9.3 used
to refuse a retry queue for the same class of problem).

## 4. Best-effort, defined as a property rather than an intention

"Never blocks or fails a run" is three separate guarantees, each held structurally:

- **Never blocks.** `ProgressTransport.send` returns `Void` and is not `throws`.
  `CloudProgressTransport` builds the request and resumes a `URLSessionDataTask`;
  there is no `await` and no semaphore anywhere on the tick's path, so the tick
  cannot be made slow by a slow network.
- **Never fails.** There is no error channel to propagate. A transport error is
  recorded on `TickReport.progressReportErrors` for a test to assert on, in the
  same shape `publishError` already uses — the tick still did its work.
- **Never re-orders.** Each report carries the full member set for its run, not
  an increment, so a dropped or out-of-order post costs freshness and never
  correctness. `mergeMembers` on the server is an upsert by member id.

## 5. The credential, stated rather than invented

**This Mac has no cloud device credential and no HTTP client.**
`grep -rn 'URLSession' apps/macos/Sources` returns four comments and zero calls;
`ReportLibrary.swift:25` says so outright — "There is no `URLSession` here and no
host to point one at". `DOS-fleet-account-link` deferred its macOS Settings row
for exactly this reason: "The row needs a networking path `DOS-macos-shell` owns."

So the reporter takes its credential the way `RunHost` already takes its budget
ceilings — as a supplied closure, with the honest answer today being `nil`:

```swift
public init(
    endpoint: @escaping @Sendable () -> URL?,
    credential: @escaping @Sendable () -> String?,
    ...
)
```

With no credential nothing is sent, nothing is queued, and nothing is an error —
`RunHost.TickReport.progressReportsSent` is 0 and `.progressReportsSuppressed`
names why. That is the same arrangement `budgetLimits` has: *"With no limits
supplied — the state today, since nothing on this Mac produces one yet — nothing
can be refused."* The reporter is truthful before the credential exists rather
than the credential being invented so the reporter has something to send.

**The endpoint is real today.** `ShellSettings.endpointURL` exists, defaults to
`https://app.dossier.fledgeling.app`, and `endpointIsWellFormed` already
validates it. Only the credential is missing.

## 6. A 404 stops reporting that run, permanently

The Mac's run ids are local: `RunEngine.start` derives one from the intent id, and
there is no cloud→Mac dispatch path yet (`DOS-run-host` §9.5 deferred it). So
every run this Mac starts today is a run the cloud has never heard of, and the
route answers `404 No such run`.

A reporter that keeps posting a 404 every five seconds for an hour is a client
attacking its own server. `ProgressLedger.disown(runId:)` marks the run
unreportable on the first 404 and it is never posted again for the life of the
process. A 401 does the same for the whole reporter — a rejected credential does
not become valid by being retried.

This is the honest shape of the wire *today*: complete, proven against a stub, and
silent until either a credential arrives or a cloud-dispatched run does. It is not
a workaround, because the alternative — inventing a cloud run from the Mac — would
create runs the fleet never asked for.

## 7. The iOS half is wired and inert, and wiring it is what makes it SAFE

`LiveActivityDriver` reads a `WidgetSnapshot` through `WidgetSnapshotReader`,
which resolves `WidgetPaths.statusFile()` — the `group.app.dossier` App Group.
The phone has no Team ID and no provisioned group (`DOS-push-transport` §8), so
`statusFile()` returns the group path, no file exists there, and `load()` returns
`(.never, .absent)` on every call.

**Giving that a naive timer caller would be destructive, not merely useless.**
`ActivityLifecycle.directive` opens with the orphan rule: an active Activity whose
run is not in `snapshot.runs` ends as `.stalled`. A permanently empty snapshot
means every Activity the driver starts is ended on the very next tick — and the
server's push-started Activities become vulnerable the moment the driver owns one.

So the caller lands **with** the guard that makes it correct:

- `reconcile` now reads the `Outcome` it was already discarding. `.absent` and
  `.unreadable` mean *there is no writer*, which is not the same as *the run is
  gone*, and the driver does nothing on either. `.read` behaves exactly as before.
- `LiveActivityTicker` is the caller: it drives `reconcile()` on
  `ActivityLifecycle`-derived cadence while the scene is active and stops when it
  is not.

This is the App Group problem **stated**: the loop is real, the guard is real, and
with the group unprovisioned the loop is a no-op that can be proven to be a no-op.
No container is faked and no snapshot is synthesised.

## 8. Scope

**In.** The Mac's progress reporter (values, delta, rate limit, transport,
wiring into `RunHost.tick`); `LiveActivityDriver`'s absent-source guard and its
timer caller; the tests for all of it.

**Out, and why.**

| Not here | Why |
|---|---|
| A macOS device credential / cloud pairing client | `DOS-fleet-account-link` deferred the networking path and named its owner. Building a second one inside a progress feature is how two items come to own one thing. |
| Cloud→Mac dispatch, so a cloud run executes here | `DOS-run-host` §9.5. Until it lands §6 is why a report 404s. |
| A retry queue for a dropped report | `DOS-push-transport` §9.3 refused one for this exact class, and durable retry needs `DOS-run-persistence`. |
| Any UI for "reporting to the cloud" | No mock draws it. Omitted rather than invented — the precedent is `DOS-run-host` §9.9, which omitted the panel line for the same reason. |
| Projecting the phone's `AppStore` runs into a `WidgetSnapshot` | It would make the phone a second writer of an Activity the server already writes, which is the "two features, one write path" failure the progress route's own DTO comment refuses. Deferred child §12.3. |

## 9. Acceptance criteria

| # | Criterion | Held by |
|---|---|---|
| A1 | A member that changes state produces exactly one report, carrying that run's full member set | `ProgressLedgerTests` |
| A2 | A tick where nothing changed produces no report | `ProgressLedgerTests` |
| A3 | Reports stop at the route's declared ceiling and resume when the window clears | `ProgressRateLimiterTests` |
| A4 | A transport that throws, hangs or 500s does not fail the tick or change any run | `RunHostProgressTests` |
| A5 | With no credential nothing is sent and nothing is an error | `RunHostProgressTests` |
| A6 | A 404 disowns that run and no further report is sent for it | `ProgressLedgerTests`, `RunHostProgressTests` |
| A7 | A settled run's terminal member states are reported, so the server can settle it and end the Activity | `RunHostProgressTests` |
| A8 | The reported member shape decodes as the route's `ProgressDto` | `ProgressWireTests` (encodes and asserts the exact keys the DTO whitelists) |
| A9 | With an absent snapshot source the driver ends nothing | `LiveActivityDriverTests` |
| A10 | The four ending strings equal `ActivityLifecycle.Settlement.headline` on both sides | Already pinned — `LiveActivityWireTests.testEveryTerminalNoteMatchesTheSettlementHeadline` and `push.test.ts:427`. Re-run, not re-written. |

## 10. Design rules

**No pixel changes.** This feature adds no surface, alters no view and touches no
token. The nine gated rules are held by not being approached: no progress
percentage is computed (the report carries member *states*, which is what the
terminal block already prints), no cost is quoted (no cost is reported at all),
the dark terminal block is untouched, and `--info` is not used.

The one place a rule could have been broken is a "cloud reporting" indicator in
the Mac's run surface. The mocks draw none, so none is built (§8).

## 11. Security

- **The credential is read at call time and never stored by the reporter.** It is
  a closure returning `String?`, applied to exactly one header in one place, so a
  request built without it is impossible to construct rather than merely unlikely.
- **The endpoint is validated before use.** A non-`http(s)` or relative endpoint
  yields no request at all; `URL(string:)` alone would happily build `file:` and
  `javascript:` URLs, the defect `DOS-app-mcp` found in `z.string().url()`.
- **The run id is percent-encoded into the path**, matching `DossierAPI`'s
  `percentEncoded` for the same reason: an id in a URL path is an injection
  surface.
- **Nothing from a run's output reaches the network unbounded.** `detail` is
  capped at the DTO's own 200 characters and `label` at 60, truncated Mac-side, so
  a runner printing 40 MB cannot become a 40 MB POST.
- **No response body is parsed.** Only the status code is read. The route returns
  a full `Run`, and a client that decoded it would be a second run model on the
  Mac — the duplicate-table failure this orchestrator arbitrated once already.

## 12. Deferred children

1. **The macOS cloud credential.** Until a Mac can authenticate, §5 means the
   reporter is dormant. Owner: whoever lands the Mac's networking path
   (`DOS-fleet-account-link`'s deferred row names it).
2. **Cloud→Mac dispatch.** `DOS-run-host` §9.5. Until then §6 is why a report
   404s, and A6 is the behaviour that makes that harmless.
3. **The phone driving its own Activity from `AppStore`.** §8. It needs a decision
   about which writer wins, not just a projection.
4. **On-device verification of any of it.** Needs a Team ID and a provisioned App
   Group. `DOS-push-transport` §9.2 owns the same blocker.
5. **A surface for a suppressed report.** `TickReport.progressReportsSuppressed`
   carries the reason and nothing renders it — the same shape as `RunHost`'s
   existing unrendered `refusals` (`DOS-run-host` §9.7), and it should get the
   same `Attention` row when that one does.

## 13. What cannot be verified here, stated plainly

- That a real phone's Live Activity updates from a report this Mac sent. It needs
  a Team ID, a provisioned App Group, an APNs environment and a paired Mac
  credential — four things this repo deliberately does not carry.
- That `reconcile()`'s `.read` branch does anything on iOS, because no file ever
  appears at the group path. The `.read` path is exercised in the suite against an
  injected reader; on a phone it is unreachable until the group is provisioned.
- That the route accepts what this Mac encodes, end to end over a socket. A8
  asserts the encoded bytes against the DTO's whitelist, which is the same
  fixture-pinning discipline `push.fixtures.json` uses, but it is not a live
  request. Compilation is not a delivery.

---

## 14. Delivered

Six slices on `feature/DOS-macos-progress`, each committed as it went green.

| Slice | What landed |
|---|---|
| 1 | `RunProgressReport` + `ProgressLedger` — the values and the delta |
| 2 | `ProgressRateLimiter` — the route's own ceiling, held on this side |
| 3 | `ProgressTransport`, `RecordingProgressTransport`, `CloudProgressTransport`, `ProgressEndpoint` |
| 4 | `RunProgressReporter` and the one call in `RunHost.tick` that gives it all a caller |
| 5 | iOS: the absent-source guard, `LiveActivityTicker`, and its wiring in `App.swift` |
| 6 | This note |

`ShellStore.swift` was not edited. The reporter is a defaulted `RunHost`
parameter, so the shell's construction site compiles unchanged and its
read-status/write-intents rule keeps having no exceptions.

### What the build found that this spec did not predict

**The ledger recorded a report at the point it was decided, not sent.** So a
report the rate limiter held back was forgotten for ever — and the case that
breaks is the one this whole feature exists for: a run that settles on a tick
where the ceiling is full never reports its terminal members, so the Live
Activity never ends. The ledger now splits owed from sent (`recordSent`), and
"a report nobody sent is still owed" is a test.

**A delta is not enough to prevent a burst; it prevents a *repeat*.** On a cold
start the ledger remembers nothing, so every run in the journal — including
hundreds of finished ones — is a change. A run that had already settled when the
process first sees it is adopted silently, which is the same judgement
`ActivityLifecycle.directive` makes about an Activity for a run that ended before
the host existed.

**Wiring the phone's driver required fixing it, not just calling it.** The App
Group is unprovisioned, so the reader answers `.absent` and the snapshot is
`.never` — and `ActivityLifecycle.directive`'s orphan rule ends an active
Activity whose run is not in the snapshot. A timer here would not have been
inert; it would have ended every Activity on the tick after it started. That is
now asserted directly (`testTheOrphanRuleIsWhatTheGuardIsProtectingAgainst`)
rather than argued in a comment.

**`clearFailure` had to be computed, not stored.** Derived from the *previous*
report it flips back to false on the tick after a recovery, which manufactures a
report describing nothing. Derived from the current member (`failure == nil`) it
is idempotent, and `Member` can then compare by synthesised equality — which is
what makes a field added to the route automatically a field that can trigger a
report.

**A run id is one path segment, and `.urlPathAllowed` permits `/`.** The phone's
own `DossierAPI.percentEncoded` has the same gap; it is left alone rather than
fixed here, because it is a sibling's surface. Noted rather than swallowed.

**A data race the first draft had.** The ledger is read on the tick's thread and
written on whichever queue the transport answers on. Found by audit, closed with
the reporter's recursive lock, and asserted through behaviour with a transport
that answers off-queue.

### Verified, and how

- `pnpm exec turbo run lint typecheck build test --force` — **24 successful,
  24 total; `Cached: 0 cached, 24 total`.** The count read off the `Cached:`
  line rather than the task count, because a fully replayed run also says 24.
- `pnpm macos:gate` — **`Executed 709 tests, with 0 failures`**, grepped rather
  than read off swift-testing's green zero, then **BUILD SUCCEEDED**.
- `pnpm kit:test` — **285** XCTest cases.
- `pnpm typefaces:test` — **21**.
- `pnpm ios:gate` — xcodegen, unsigned simulator build, widget extension
  embedded, then **70 tests on an iPhone and 70 on an iPad**, `** TEST
  SUCCEEDED **`.
- A10 re-run by name on both sides rather than assumed:
  `LiveActivityWireTests.testEveryTerminalNoteMatchesTheSettlementHeadline`
  passed, and `push.test.ts`'s terminal-note case passed.
- `packages/mcp` — **0 diff lines** against the integration branch
  (`git diff --stat ai/monorepo-and-design-contract...HEAD -- packages/mcp`).
- `docs/features-to-triage/LEDGER.md` — not edited; the id was pre-allocated.

New tests this feature adds: 44 macOS (13 ledger, 6 rate limiter, 11 wire, 14
host) and 10 iOS.

### Not verified, and stated

Everything §13 said could not be, and one thing it did not:

- **No request has ever been made.** This Mac has no credential, so
  `CloudProgressTransport.send` has never run against a server — only its
  request-building and its status-code mapping are asserted. The transport is
  proved to the same depth `apps/api`'s APNs client was before it met a real
  APNs, and no further.
- **`LiveActivityTicker` has never reconciled anything.** It runs, and the
  driver's guard returns before any directive is applied, because the App Group
  is unprovisioned. The loop is proved to be a no-op; it is not proved to do
  anything.
- **The route has never seen this encoder's output.** A8 pins the key set
  against the DTO by hand. A fixture both languages read — the discipline
  `push.fixtures.json` uses — would be stronger, and is the obvious next step if
  the shape ever changes.
