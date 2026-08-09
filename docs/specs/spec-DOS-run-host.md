# spec-DOS-run-host — the last thing between the UI and a run

**Status:** In progress · **Brief:** `docs/features-to-triage/DOS-run-host.md`
**Surface:** macOS · native, one process and one screen · **Priority:** P0
**Branch:** `feature/DOS-run-host` · **Base:** `ai/monorepo-and-design-contract`

---

## 1. What this is

Twenty-one items are merged and the product still cannot be told to run research.
`DOS-runners` made an execution a value, `DOS-run-lifecycle` made an action a
value, and `DOS-cli-spawn` made an action a real child process. All three stop at
the same two absences:

1. **Nothing calls `tick()`.** `RunEngine.tick()` is a pure function over time and
   no process advances it, so a retry scheduled for T+30s never fires, a stall
   window never closes, a parked member never resumes, and `status.json` — whose
   only writer is `RunEngine.publish` — is never written at all.
2. **`Intent.startResearch` carries an empty payload.** `IntentWriter.record`
   accepts one and every call site passes `[:]`, because the composer that would
   supply a question, a runner, a target and a depth does not exist.

This feature is the host process and the composer. Together they are the first
end-to-end path in the product: a person types a question, presses one button,
and a real `claude` runs and prints into the dark terminal block.

## 2. The seam, drawn

Everything left of `IntentWriter` and right of `RunDispatcher` already exists.

```
 New research composer  ──▶ ComposerModel ──▶ IntentWriter ──▶ ~/.dossier/intents/*.json
 (DossierUI, this item)     (AppCore, pure)                            │
                                  │                                    │  polled
                          ResearchEstimate                             ▼
                          (one band, two callers)              ┌──────────────┐
                                  │                            │  IntentInbox │
                                  └───────────────────────────▶│   + Router   │  ← this item
                                                               └──────┬───────┘
                                                                      ▼
   HostTicker ──(injected clock)──▶  RunHost.tick()  ──▶ StartRequest ──▶ RunEngine.start
   (AppMain owns the timer)               │                                   │
                                          ├──▶ RunDispatcher.tick() ──▶ posix_spawn  (DOS-cli-spawn)
                                          │        (sleep detect, engine.tick, perform)
                                          └──▶ RunEngine.publish ──▶ status.json
                                                                        │
                                                                        ▼
                                                     ShellStore ▶ RunTerminalBlock
```

`RunEngine`'s decisions and its clock are untouched. The one edit to that file is
a defaulted `runners:` parameter on `publish`, passed straight through to the
writer for the same reason budgets and the fleet already are: the host measures,
the engine publishes, and nothing in between forms an opinion. No existing caller
changes, and the brief's fourth criterion holds literally — `RunStoreTests` runs
with no host, no timer and no subprocess exactly as before.

## 3. Decisions, and why each is the way it is

### 3.1 The host is the app process. The launchd agent is a later, smaller change.

The brief's open question. Both readings have evidence and the app wins on the
evidence this repo actually carries:

- The app already ships **"keep running when the window is closed"**, which
  `TerminationPolicy` honours and `ShellAppDelegate` enforces. That setting exists
  precisely so the app can behave as an agent, and it would be pointless beside a
  launchd agent that did the work anyway.
- `MenuBarExtra` is a co-equal surface by owner instruction, and a menu bar that
  breathes while a *separate* process runs the work needs an IPC channel that does
  not exist.
- A launchd agent survives a crash and the app does not. That is a real advantage
  and it is smaller than it sounds here, because the run store is a journal:
  `recover()` replays every run on the next start, and a member with a dispatch
  and no terminal event is *visibly* unaccounted for rather than lost.

So the cost of choosing wrong is bounded and recorded, and the shape of the code
does not prejudge it: `RunHost` owns no timer. It exposes `tick(now:)` and
nothing else, `HostTicker` is the only piece that knows about wall-clock
scheduling, and `AppMain` is the only piece that knows about `RunLoop`. A launchd
agent would keep `RunHost` verbatim and replace nine lines.

**Ticking is 5 seconds**, which is `ShellStore.pollInterval` and
`RunDispatcher.defaultProgressInterval`. A third cadence would mean a retry
becoming visible up to two intervals after it fired.

### 3.2 The intent payload carries choices. It never carries money.

`Intent.payload` is `[String: String]` and the composer could put
`estimateHighCents` in it. It does not, and the precedent is in this repo's own
code: `loadOlderTransactions` deliberately carries no cursor, because *"putting a
client-supplied cursor in an intent file would let the UI ask for a position the
writer never issued"*.

The same argument is stronger for money. An intent file is plain JSON in a
directory anyone can write to; a payload-supplied `estimateHighCents` is a number
the host would commit to the ledger on somebody else's say-so.

So the payload is `question`, `runner`, `tier`, `targetId` — four choices — and
the host derives the estimate itself, through `ResearchEstimate`, **the same pure
function the composer called to draw the card**. One implementation and two
callers is what makes it impossible for the band a person saw and the band that
reaches the ledger to disagree. Two implementations is how they come to.

### 3.3 The band comes from one table, and a subscription runner's band is `$0`

`DossierKit.Credits.tierEstimates` already holds `fast: $1–3, max: $3–7`, and its
own doc comment says these are *"the same two bands the composer's 'Before you
spend' card shows"*. The contract's `TIER_ESTIMATES` says the same thing in
TypeScript, and `credits.test.ts` has a case literally named *"derives the band
from the same tier estimates the composer shows"*. This is the composer that
sentence was written for; it reads the table rather than restating it.

The tier alone is not the whole answer, because the Mac's picker chooses **which
engine executes**, and `RunnerDescriptor.billing` already knows what that costs:

| `billing` | Runners | Band shown | Why |
|---|---|---|---|
| `.subscription` | Claude ×2, Cursor | **`$0`** | Nothing is metered. The first-run screen's own promise is *"You can start without an API key — Dossier will use a coding CLI you already pay for."* Showing `~$1–3` there would contradict the product's central claim and overstate a cost by its whole value. |
| `.metered` | Vercel AI SDK | the tier band | Billed per token against the person's own key. |
| `.unconfirmed` | Codex, eve | the tier band | `RunnerCatalogue` says coverage *"is not stated on the CLI page. Treat coverage as unconfirmed."* `$0` would be a promise nobody verified; the tier band with the note beside it errs against the user's wallet rather than for it. |

`billingNote` is rendered verbatim under the band in every case, so the *reason*
travels with the number. `BillingModel.beatsMeteredBalance` already encodes this
distinction and is not re-derived.

**There is no path here that produces a single figure.** `CostBand` has no
exact-value initialiser, `ResearchEstimate` returns a `CostBand`, and the card
renders `band.formatted`.

### 3.4 Runner availability is published by the host, because the shell may not probe

The picker needs to know whether `claude` is installed and signed in. Finding out
means running `claude --version`, and `ShellStore`'s doc comment is the rule:
*"it reads the status file and writes intents, and it can do nothing else"*. A UI
that spawns probes is a UI that can hang on a wedged binary.

So `RunnerProbe` runs in the **host**, and the result is published as a new
`StatusSnapshot.runners` array. The shell renders what the host measured. Three
consequences worth stating:

- The picker is honest by construction: a row saying "not installed" says so
  because a probe on this machine said so.
- It is at most 5 seconds stale, and `RunnerGuard` re-probes immediately before
  every spawn anyway (CP §6.14) — so a runner that dies between the picture and
  the press is refused at dispatch with a stated reason, not spawned blindly.
- Probing every tick would run six `--version` subprocesses every five seconds.
  It does not: `RunnerAvailabilityCache` re-probes at most every 30 seconds, and
  immediately on the first tick so the composer is never empty at launch.

`StatusSnapshot` gains a hand-written `init(from:)` for this field and this field
only — `decodeIfPresent ?? []`. The synthesised decoder throws on a missing key,
`StatusReader` degrades any throw to `.empty`, and a status file written before
this change would therefore blank the budgets, the fleet and the spend rather
than merely lack a picker. That is the shape of the shipped `KeyStorageState`
defect `DOS-ios-shell` found, and it is cheaper to not write it than to find it.

### 3.5 The router is total over `Intent.Kind`, and consumes what it does not own

Ten kinds exist and this host acts on three. The other seven belong to features
that have no host of their own yet.

Leaving them in the directory is not neutral: `IntentInbox.pending()` re-reads and
re-decodes every file on every tick, so an unconsumed intent is a cost paid twelve
times a minute for ever, and pressing "Set budget" a hundred times leaves a
hundred files nothing will ever remove.

So the router **consumes every intent it reads**, and the switch is total — a
`Kind` added later stops this compiling rather than being silently dropped. Each
unhandled kind names its owning feature at the case. When those features grow
hosts they route through this one; a second consumer of one directory is a race.

| Kind | This host |
|---|---|
| `startResearch` | Builds a `StartRequest` and starts the run. |
| `stopRun` | Cancels, terminating the process group first (§3.6). |
| `shellDidActivate` | Liveness only. Consumed, nothing journalled. |
| `renameDevice` · `setBudget` · `providerKeyChanged` · `loadOlderTransactions` · `startTopUp` · `seePlans` | Consumed, unhandled, owner named at the case. |

### 3.6 `stopRun` needs a run id, or one unambiguous run

The menu's ⌘. records `stopRun` with no payload, and "stop the run" has no answer
when three are live. Guessing is how a person loses the wrong hour of work.

- With `payload["runId"]`, that run is cancelled. The composer's own in-flight
  view carries it, so the button a person actually presses is always specific.
- Without one, the intent cancels a run **only when exactly one is live** — the
  only reading with a single answer.
- Otherwise it is consumed and nothing is cancelled. Nothing is journalled either,
  because there is no run to journal it against.

### 3.7 A remote target is visible and disabled, never hidden

`RunDispatcher` executes locally by design (`spec-DOS-cli-spawn` §9.4 defers
remote dispatch to `DOS-push-transport` and `DOS-run-persistence`, both in flight
now). The mock's "Run on" select nevertheless lists other Macs and Cloud.

Hiding the fleet would contradict DESIGN.md §7 directly — *"an unreachable machine
is dimmed, never hidden: a fleet that silently drops a machine is how a user
concludes the product is broken"* — and hiding the *reachable* ones would be
worse. So every device in `status.json` appears, non-local rows are disabled, and
the reason is stated in mono: **"this Mac starts runs on itself — dispatching to
another machine is not available yet."**

That reason is true, short, and does not name a ticket at a user.

### 3.8 "Plan it first (free)" is not drawn, and that follows this repo's own precedent

The mock's composer has two buttons. The free planning pass needs an adapter for
the engine's plan-then-approve path, and this feature has none — the button could
only record an intent nothing consumes.

The repo already settled how to draw something the product does not offer, on the
credits screen: *"The gated frame draws no balance and no top-up button at all:
showing somebody a `$0.00` balance they cannot add to is the disabled control the
brief forbids wearing a different hat."* A dead button is worse than an absent
one. Deferred as a child, with the mock frame named, rather than faked.

(DESIGN.md's "visible and disabled with the reason stated" governs *runners* and
*machines* — things that exist and are unavailable to you. A feature that is not
built is not that.)

### 3.9 The provisional title is the person's own words, not an invention

`StartRequest` requires a title and APPS-00 requires a run to *"carry a human
label from the moment it costs anything"*, but the AI-generated title does not
exist until a runner has produced one.

The host derives a provisional title from the question itself: first sentence or
first line, trimmed at a word boundary to 60 characters. It is quoted, not
generated — so it cannot be wrong about the run, only terse. `RunEvent.RunMeta`
already carries `title`, and a later `titleGenerated` event overwrites it through
the same replay path that sets it now. The ledger mock's "title generation failed
and says so" state is about *that* later event and is untouched here.

### 3.10 The composer replaces the first-run screen once a runner can run

`ShellSection.research` currently renders the mock's `#firstrun` Welcome block.
That frame's own chips are runner availability — "Claude Code ✓ signed in",
"Cursor — not installed" — so it is the no-runner state, not merely the no-key
state. The composer with every row disabled would be a worse drawing of the same
fact.

So Research renders the composer when **any** runner is selectable, and the
existing Welcome block otherwise. Neither is new UI; the switch is one condition.

## 4. What is *not* here, and why

- **Remote and cloud dispatch.** §3.7. Two sibling items own it and are in flight.
- **The clarifying-questions interview.** `ClarifyingQuestionView` exists and is
  drawn by nobody; wiring it needs a runner that asks questions back, which is an
  engine protocol, not a host. Deferred.
- **The AI title and summary.** §3.9. The event that would carry them belongs with
  whoever parses a runner's output.
- **Budget enforcement before a run.** `BudgetGuard` is `DOS-keys-budgets`', and
  this host forms no second opinion about money — the estimate card *shows* the
  remaining budget from `status.json` when one exists and blocks nothing.
- **A launchd plist.** §3.1.

## 5. What is built

| File | What |
|---|---|
| `AppCore/State/StatusSnapshot.swift` | `+ runners: [RunnerOption]`, and a tolerant `init(from:)` (§3.4). |
| `AppCore/State/IntentWriter.swift` | `+ ResearchPayload`, the four keys named once; no new `Kind`. |
| `DossierRunLifecycle/Host/ResearchEstimate.swift` | The band. One function, two callers. |
| `DossierRunLifecycle/Host/ComposerModel.swift` | The composer's decisions as pure values: validity, targets, payload. |
| `DossierRunLifecycle/Host/RunnerProjection.swift` | `RunnerStatus` → `RunnerOption`, restating no string. |
| `DossierRunLifecycle/Host/RunHost.swift` | Recover, drain, tick, publish. |
| `DossierRunLifecycle/Host/IntentRouter.swift` | Total over `Intent.Kind` (§3.5). |
| `DossierRunLifecycle/Host/StartRequestFactory.swift` | Payload → `StartRequest`, or a stated refusal. |
| `DossierRunLifecycle/Host/RunnerAvailabilityCache.swift` | Probe throttling (§3.4). |
| `DossierRunLifecycle/Host/HostTicker.swift` | The only piece that knows about wall-clock scheduling. |
| `DossierRunners/RunnerIdentity.swift` | `+ terminalLabel` on the descriptor — the mono name the block prints. |
| `DossierUI/Runners/RunnerPicker.swift` | A second initialiser over `RunnerOption`; one row renderer, two entry points. |
| `DossierUI/Research/NewResearchView.swift` | The mock's composer frame. |
| `DossierUI/Window/RootWindow.swift` | Renders it; `onIntent` gains a payload. |
| `AppMain/App.swift`, `AppMain/ShellStore.swift` | Owns the timer; records intents with payloads. |

**Where these live, and why it is not `AppCore`.** `ResearchEstimate` needs
`BillingModel` (`DossierRunners`) and `Credits.tierEstimates` (`DossierKit`);
`ComposerModel` needs those plus `RunnerStatus`. `AppCore` sits *below*
`DossierRunners` and cannot import it. `DossierRunLifecycle` is the one target
that already depends on all three, and it is where `StartRequest` lives — which
is what the composer's payload becomes. So no target's dependencies change and
`Package.swift` is untouched.

## 6. Security

- **No shell, still.** This feature composes an argv nowhere. It hands a
  `StartRequest` to `RunEngine`, which hands a member id to `CataloguePlanner`,
  which resolves a `RunnerID`. A question is one argv element from
  `RunnerJob.prompt` onwards and never touches a command string.
- **A payload cannot name a runner this Mac will not run.** `runner` is parsed
  through `RunnerID(rawValue:)` and an unknown value is refused, stated, and
  consumed. It cannot become a path.
- **A payload cannot name money.** §3.2.
- **A payload cannot escape the run store.** The run id is derived from the intent
  id by `IntentInbox.runId(for:)`, which strips everything but letters and digits;
  nothing from the payload reaches a path component.
- **The question is bounded** at 20,000 characters, matching
  `startRunRequestSchema` in `packages/contract`, so an unbounded paste cannot be
  journalled into every replay.
- **No credential is read or held.** The environment is still composed by
  allowlist inside `RunnerEnvironment`, which this feature does not touch.

## 7. Testing

Everything below runs in `swift test` with no window, and the clock is injected
everywhere a decision depends on time.

- **`RunHostTests`** — the brief's first criterion, asserted as a fact about time:
  a member retried at T is not dispatched by a tick at T+29s and *is* dispatched
  by a tick at T+31s, with no window open and nothing but `tick(now:)` called.
- **`HostTickerTests`** — that the ticker actually schedules, with the scheduler
  injected so the suite does not wait 5 seconds to find out.
- **`IntentRouterTests`** — every `Intent.Kind`, including the seven it does not
  own, is consumed exactly once; an unreadable payload refuses without starting;
  a replayed `startResearch` intent produces one run, not two.
- **`ComposerModelTests`** — the payload it produces, the estimate per billing
  model per tier, Start disabled on an empty question, the target rows, and that
  no code path yields a single figure.
- **`ResearchEstimateTests`** — pinned against `Credits.tierEstimates` itself
  rather than against `1`, `3`, `7`, so the two cannot drift apart quietly.
- **`RunHostAcceptanceTests`** — the whole path with a real child: the composer
  model's payload → `IntentWriter` → a real intent file → `RunHost.tick` →
  `RunnerGuard` → `posix_spawn` of `/bin/echo` → the journal → `status.json` →
  `StatusReader` → `StatusSnapshot.Run.lines`. The assertion is that the question
  typed into the composer comes back out of a real process and is present in the
  lines `RunTerminalBlock` draws. Nothing in the chain is faked.
- **`StatusSnapshotCompatibilityTests`** — a status file with no `runners` key
  decodes with budgets, fleet and spend intact (§3.4).
- Existing suites are not modified. `RunStoreTests`' 613 lines still run with no
  host and no clock, which is the brief's fourth criterion.

## 8. Design rules this feature draws, and how each is held

It is the first screen in this product that spends money, so most of the rules
land here at once.

- **One proof-red filled moment per viewport.** `Start research` is it.
  `RunnerPicker.accentBudget` already claims none, its selection mark is ink, and
  `ComposerModel` declares the screen's budget so the test asserts a number rather
  than a screenshot.
- **Costs are estimate bands, never quotes.** §3.3. Structural: no type on the
  path can express a single figure.
- **The cost band appears BEFORE the button**, in source order and on screen — the
  mock's own note is *"shown before anything spends"*.
- **No fake progress percentages.** Nothing here computes one; `RunProgress` has
  no field for it.
- **The dark terminal block only where a run executes.** The composer draws none.
  It causes one to be drawn, elsewhere, by a real child.
- **An unavailable runner stays visible and disabled with the reason stated.**
  `RunnerPicker` has no filter and this screen adds none; the reasons are now real
  probe results (§3.4).
- **An unreachable machine is dimmed, never hidden.** §3.7.
- **`--info` marks provenance only.** The composer uses no `--info` at all.
- **Reading register serif, chrome grotesk, numbers mono.** The question editor is
  chrome — it is a form field, not a report — and every number and model id is
  mono.

## 8a. What was found while building this

Recorded because each one passed review before something disagreed.

**Mine, and fixed.**

1. **The composer priced a runner it did not show as chosen.** The picker's
   selection was bound to the raw `@State`, which is nil until somebody touches
   it, while the model falls back to the first usable row — so on first paint no
   row was marked and the card beneath it was quoting *that unmarked runner's*
   billing. A screen that estimates for an engine it is not showing as selected
   is worse than one that estimates for none. The binding now reads
   `resolvedRunnerId`, so what is marked is what would run.

2. **A test that would have reported a working backoff as a broken one.** The
   T+30s case advanced the clock by a hardcoded 31 seconds. The backoff ceiling
   doubles, so the first wait past thirty seconds is thirty-**two**: the tick
   landed inside the window, no dispatch happened, and the assertion read that as
   the host failing to fire. It now advances against the deadline the engine
   actually scheduled.

3. **`jitter: { _ in 0 }` schedules a retry with no delay.** Every existing suite
   passes that, correctly, because they are asserting decisions rather than
   waits — but `Backoff.delay` is *full* jitter, a uniform draw in `[0, ceiling]`,
   so a zero draw is a zero delay and the first version of the retry test was
   asserting a backoff that did not exist. It draws the full ceiling instead.

**Not mine, and left alone (CP §5, diff-scope discipline).**

4. **`RunSpawnAcceptanceTests.testStoppingARunKillsALiveChildAndDoesNotBlameTheJob`
   asserts a race it does not control.** It caps the transcript at 4,096 bytes,
   spawns `yes`, waits only until the first `-p\n-p\n` appears, cancels
   immediately, and then asserts the transcript says `transcript truncated`.
   Whether 4 KiB was written before the `SIGTERM` landed depends on how quickly
   the 20 ms poll catches the first bytes and how quickly the signal is delivered
   — nothing synchronises the two.

   **Measured rather than asserted, because the first measurement was wrong.**
   One run at the base commit passed, and on that basis this was nearly reported
   as a regression of mine. Repeating it properly — clean rebuild at `ce172f1`,
   five consecutive runs — it fails **5 of 5**, in 0.11 s to 2.69 s. The single
   pass happened while an `xcodebuild` was saturating the machine, which slowed
   the cancel enough for the child to overrun the cap. So the failure is
   pre-existing and load-dependent in the direction opposite to the intuitive
   one: it passes when the machine is *busy*.

   The code it exercises and the test itself are byte-identical to base on this
   branch (`git diff --numstat` over `Sources/DossierRunLifecycle/Spawn/` and that
   file: zero lines). The other four assertions in it — the group is killed, the
   run is `cancelled` and not `failed`, the composed argv came back out, the
   transcript survived the cancel — pass, so the product behaviour it guards is
   intact and only the ceiling line is unsound. It belongs to `DOS-cli-spawn`; the
   fix is to keep reading until the transcript passes the cap before cancelling,
   rather than cancelling on first sight of output.

   The general lesson is the one this repo keeps relearning: a single green or red
   run of a timing-dependent test is not a measurement.

5. **Nothing calls `RunEngine.commitSpend`.** Its own doc comment says *"call
   this BEFORE the dispatch it authorises"*, and no caller exists — so
   `Member.spendCommitted` is always false and the money rule's refusal to
   re-dispatch a committed member can never fire. It costs nothing today: the
   only runners this host can start are subprocess CLIs, and the two that are
   `.subscription` commit `$0`. It would cost real money the first time a metered
   runner is spawned. It belongs with whoever owns money (`DOS-keys-budgets`),
   and deciding it here would be forming the second opinion about spend that
   `RunDispatcher` deliberately refuses to form.

6. **`RunRecord.replay` still sets `Member.failure` on `memberFailed` but not on
   `memberRetrying`**, so a retrying member reports a nil failure class.
   Already recorded by `spec-DOS-cli-spawn` §8a and still true; re-recorded
   because it is now reachable from a real UI path rather than only from a test.

## 9. Deferred children

| # | Item | Why not here |
|---|---|---|
| 1 | **"Plan it first (free)"** — the free planning pass and its approval step | §3.8. Needs a plan-then-approve adapter against the engine; the button would otherwise record an intent nothing consumes. |
| 2 | **The clarifying-questions interview, wired** | `ClarifyingQuestionView` is built and unreached. It needs a runner protocol that asks questions back mid-run, which is engine work, not host work. |
| 3 | **The AI title and summary** | §3.9. A provisional title is the person's own words; the generated pair needs whoever parses a runner's output. |
| 4 | **A launchd agent** | §3.1. `RunHost` is written so this is a nine-line change plus a plist, and the trade is recorded rather than assumed. |
| 5 | **Remote and cloud dispatch from the composer** | §3.7. `DOS-push-transport` and `DOS-run-persistence` own it. |
| 6 | **Budget enforcement before the spawn** | `BudgetGuard` is `DOS-keys-budgets`'. The card shows what is left; nothing here blocks. |
| 7 | **A surface for a refused intent** | `RunHost.TickReport.refusals` carries the sentence and nothing renders it. The composer validates before writing, so a refusal means a stale or hand-written intent — but "the host declined to start something" currently has no home in `status.json`, and an `Attention` row is the obvious one. |
| 8 | **A run's Stop button, and the run-in-flight surface it sits on** | `RunInFlightView` and `RunStoppedView` are built and drawn by nobody. The composer starts runs; the screen that watches one is a separate frame in the same mock, and wiring it needs the section to switch on live-run state rather than only on runner availability. |
| 9 | **The panel line the mock's card carries** | The mock writes `Panel · 1 paid + 4 free`. This Mac starts **one** CLI, and the multi-backend panel is the engine's own composition — printing a five-member panel above a one-member run would put a fiction in the one card whose whole job is honesty about what is about to be spent. The row is omitted rather than invented. |
