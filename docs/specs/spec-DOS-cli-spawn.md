# spec-DOS-cli-spawn — actually run the CLI

**Status:** In review · **Brief:** `docs/features-to-triage/DOS-cli-spawn.md`
**Surface:** macOS · native, logic + one real subprocess · **Priority:** P0
**Branch:** `feature/DOS-cli-spawn` · **Base:** `ai/monorepo-and-design-contract`

---

## 1. What this is

The adapter behind one line. `DOS-runners` produced a `RunnerExecution` as a
**value** and `DOS-run-lifecycle` produced an `EngineAction` as a **value**, and
both stopped at the same place on purpose: nothing in this product has ever
spawned a process to do research. This feature is what stands between those two
values and a running `claude`.

It is deliberately **additive and injected**. Nothing in `RunEngine`'s recovery
loop is rewritten, no existing test gains a subprocess, and the engine still
returns actions rather than performing them — the difference is that something
now performs them.

## 2. The seam, drawn

```
IntentInbox ──▶ RunEngine ──▶ [EngineAction.dispatch]
                                      │
                                      ▼
                            RunDispatcher            ← this feature
                                      │
                    ┌─────────────────┼────────────────────┐
                    ▼                 ▼                    ▼
             RunnerGuard       ProcessSpawning       RunTranscript
          (re-probe, refuse)   (posix_spawn,        (raw output, capped,
                                own process group)   in the run store)
                                      │
                                      ▼
                       RunEngine.progressed / succeeded / failed
                                      │
                                      ▼
                         journal ▶ RunRecord ▶ StatusWriter
                                      │
                                      ▼
                        status.json ▶ ShellStore ▶ RunTerminalBlock
```

Everything downstream of `RunEngine.progressed` already existed and is untouched.
The acceptance test walks that whole line with a real child process.

## 3. Six decisions, and why each is the way it is

### 3.1 The pre-spend guard re-probes, and the execution is only reachable through it

`RunnerGuard.decide` is called immediately before every spawn, never at plan
time. Its own doc comment is CP §6.14 — *"re-check entity state at process time,
not enqueue time"* — and the shape it exists for is real here: a run may be
parked for an hour behind a rate limit, and a `claude` that was signed in when
the person chose it can be signed out by the time the park elapses.

The dispatcher **cannot** spawn around it, because it never constructs a
`RunnerInvocation`. The only invocation it can reach is the one inside
`RunnerDecision.accepted`, which `RunnerGuard` alone produces.

### 3.2 An ambiguous binary is still never run — and a refusal is not a classified failure

A guard refusal has no process debris to classify. `FailureClassifier` exists to
read the wreckage of a dead child; there is no wreckage, because nothing ran.

So the dispatcher **bridges** the vocabulary `DOS-runners` owns (`RunnerState`,
`AmbiguityCause`) onto the vocabulary `DossierKit` owns (`FailureClass`). It
introduces **no new class and makes no new decision**: `RecoveryGuard` still
decides what to do with the class, so the money rule, the attempt budget and the
backoff schedule all still apply unchanged.

| Refusal state | Class | Why that is honest |
|---|---|---|
| `.absent` | `permanent` | The binary is not on this Mac. The mock's own answer to this screen is a person pressing **Run setup**, not a retry loop. |
| `.presentUnauthed` | `permanent` | *"run `claude` once and sign in"* — a person acts, or nothing changes. The classifier's own permanent list already carries `not signed in` and `authentication required`. |
| `.ambiguous(.versionDoesNotIdentify)` | `permanent` | The mock: *"a binary that resolves but cannot prove what it is … is never run"*. A different vendor's `grok` will not become xAI's in two seconds. |
| `.ambiguous(.versionProbeFailed)` | `permanent` | The binary answered wrongly. Identity is unconfirmed for a reason a retry does not address. |
| `.ambiguous(.versionProbeTimedOut)` | **`transient`** | `RunnerStatus.detail` says it in words: *"usually a busy machine rather than a broken install — check again when the load drops."* Classifying this permanently would contradict the sentence the product shows the user. |

That last row is the point of the table. "Permanence proven, never assumed" cuts
both ways: the guard re-probing and finding no binary **is** proof; a probe that
timed out under load proves nothing, and gets the transient default.

The switch is total over `RunnerState` and over `AmbiguityCause`, so a new
ambiguity cause stops this compiling rather than silently defaulting.

### 3.3 A killed child is classified by the existing rules, and nothing else

The exit of a real child produces real evidence, and it is handed to the existing
classifier verbatim:

```
FailureEvidence(exitCode: exit.code, signal: exit.signalName, stderr: <tail of stderr>)
```

There is no second table for signals. `FailureClassifier` already answers this —
*"a killed process is temporary — an OOM kill, a closed lid, a parent going away.
It is never evidence that the job itself is impossible"* — so a `SIGKILL` returns
`.transient` by the default branch, and a child that printed `unknown option
--effort` returns `.permanent` by a pattern that was already there. The
dispatcher supplies evidence honestly and forms no opinion.

**The stderr tail, not the whole of it.** Classification reads patterns; a
40 MB transcript in a `FailureEvidence` would be carried into a journal event and
into `status.json`. The last 4 KiB is what is passed, which is where a CLI's
fatal line lives.

### 3.4 Cancelling terminates the process group

A CLI runner is a Node program that spawns its own children. `kill(pid)` on the
parent leaves those children running against a provider, spending quota for a run
the person stopped — the exact defect this brief calls out.

So every child is spawned with `POSIX_SPAWN_SETPGROUP` and
`posix_spawnattr_setpgroup(&attr, 0)`, which makes it the **leader of a new
process group whose id equals its pid**. Cancelling then sends `SIGTERM` to
`-pgid`, waits a grace period, and sends `SIGKILL` to `-pgid`.

This is why the spawner is written on `posix_spawn` rather than `Process`.
Foundation's `Process` exposes no way to set the child's process group, and the
parent-side `setpgid(pid, pid)` alternative races the child's `exec`. A property
the product depends on cannot rest on winning a race.

Both halves are asserted against a real child: that `getpgid(child) == child`,
and that a **grandchild** started by a child is gone after the cancel.

### 3.5 Output streams to two places, because the journal is not a transcript

The brief's first open question — *"whether output is streamed or polled, and what
the run store does with a multi-megabyte transcript"* — is answered by splitting
it in two.

**The raw transcript** is streamed, line by line, to
`~/.dossier/runs/<runId>/<memberId>.log`, capped at 8 MiB. On reaching the cap it
writes one final line saying so and stops. A capped file that says it was capped
is honest; an unbounded one fills a disk during a 60-minute panel.

**The journal gets a coalesced progress event at most every 5 seconds**, carrying
the newest non-empty line, trimmed to 240 characters. Three reasons, and the
first is the load-bearing one:

1. **`RunEngine.commit` reloads and replays the whole journal on every append.**
   That is correct for durability and quadratic in event count. A CLI emitting
   200 lines a second would turn a one-hour run into millions of replays. Nothing
   in the engine is changed to fix that; the adapter simply does not generate the
   load.
2. **Five seconds is the shell's own poll interval** (`ShellStore.pollInterval`).
   Emitting progress faster than the UI reads it is work nobody can see.
3. **The mock's terminal block is a log of events, not a tty.** Seven lines over
   twelve minutes. Piping raw stdout into it verbatim would not match the design
   contract even if it were free.

The last line before a child exits is always journalled, whatever the interval —
so the sentence that explains a failure is never the one the throttle ate.

### 3.6 A Mac that sleeps mid-run does not lose the run

The scenario the whole fleet metaphor rests on, and it had a real defect waiting.

A macOS sleep suspends the machine; the child survives it and keeps running on
wake. But `RunSettler` marks a run `stalled` after 15 minutes with no forward
progress, and a Mac that slept for eight hours wakes with every live run's
`lastProgressAt` eight hours stale. Every one of them would settle `stalled`,
raise the menu bar, and end a Live Activity — for runs that are alive.

That is *"a run reporting a terminal state having lost work"*, which is the
defect `DOS-run-lifecycle` was written against, arriving through a side door.

**Detection** compares two clocks: wall time (`Date`) advances across sleep, and
Darwin's uptime clock (`mach_absolute_time`, behind `DispatchTime`) does not. A
wall-clock delta exceeding the uptime delta by more than a threshold *is* the
sleep, and its size is how long the Mac slept. Both clocks are injected, so this
is asserted without sleeping anything.

**Response** uses an event that already exists. `RunEngine.machineWoke(after:)`
commits a `.resumed` event for every live run, whose replay calls `touch(at)` and
therefore restarts the stall window from wake. No new event kind, no new run
state, no change to the settler — one stated line in the terminal block saying
the Mac slept and that nothing was lost.

## 4. What is *not* here, and why

- **`RunnerExecution.hostedSDK`.** It has no argv, so a process spawner cannot run
  it; the dispatcher says so explicitly rather than failing opaquely. The Vercel
  AI SDK path is a library call against a key this feature is not allowed to
  read.
- **A host process.** Nothing calls `tick()` on a timer, and nothing turns a
  `startResearch` intent into a `StartRequest` — the composer that would supply a
  question, a runner and a cost band is not built, and `Intent.startResearch`
  carries an empty payload today. Inventing that mapping here would be inventing
  the composer's design. Deferred as `DOS-run-host`, named in §9.
- **Budget re-check.** `BudgetGuard` belongs to `DOS-keys-budgets` and the
  dispatcher does not form a second opinion about money. The guard it does run is
  the runner guard, which is the one the brief names.

## 5. What is built

| File | What |
|---|---|
| `Sources/DossierRunLifecycle/Spawn/ProcessSpawning.swift` | The seam: `SpawnedChild`, `ProcessExit`, `OutputChannel`, `ProcessSpawning`, and the errors. Values only. |
| `Sources/DossierRunLifecycle/Spawn/SystemProcessSpawner.swift` | `posix_spawn`, own process group, two pipes, line splitting, reaping, group termination. |
| `Sources/DossierRunLifecycle/Spawn/RunTranscript.swift` | The capped raw log in the run store. |
| `Sources/DossierRunLifecycle/Spawn/RefusalBridge.swift` | `RunnerState` → `FailureClass`, total, with the table of §3.2 as its doc comment. |
| `Sources/DossierRunLifecycle/Spawn/SleepDetector.swift` | Two clocks, one answer. |
| `Sources/DossierRunLifecycle/Spawn/RunDispatcher.swift` | The adapter itself. |
| `Sources/DossierRunLifecycle/RunEngine.swift` | Two additive methods; no existing behaviour changed. |

### The two additions to `RunEngine`

1. `failed(runId:memberId:classification:detail:phase:retryAfter:)` — the
   existing `failed(evidence:…)` now classifies and delegates to it. Byte for
   byte the same decisions; the refusal path needs an entry that does not require
   fabricated process debris.
2. `machineWoke(after:)` — §3.6.

Everything else in that file is untouched, which is why all 613 lines of
`RunStoreTests` still pass without a subprocess.

## 6. Security

- **No shell, anywhere.** `posix_spawn` takes an argv array and a resolved
  executable URL. There is no code path in this feature that builds a command
  string, and `RunnerInvocation` has no string-command initialiser to offer one.
- **The environment is composed by allowlist**, by `RunnerEnvironment`, before it
  reaches this feature. The spawner passes exactly the map it is given and adds
  nothing — in particular it does not fall back to `ProcessInfo.environment`,
  which holds provider keys.
- **The transcript path is derived from `RunStorePaths`**, which admits only
  letters, digits, `_` and `-` in a run id. A member id is constrained the same
  way, so a member id arriving over the wire cannot write a log outside the store
  (CP §4 A03).
- **stdin is `/dev/null`.** Carried from `SystemVersionProbe`'s recorded lesson:
  a CLI handed everything it needs in argv may still wait on stdin, and an open
  pipe leaves it waiting forever.
- **No credential is read, held or logged.** The transcript is a CLI's own
  stdout; the environment arrives pre-filtered; nothing here opens an auth file.

## 7. Testing

`DossierRunLifecycleTests` gains three files. Two of them use a fake spawner and
no process at all. The third spawns real system binaries, deliberately:

**A fake-only suite proves nothing about `posix_spawn`.** The entire value of
this feature is that a process genuinely runs, in its own group, and dies when
told to. That is asserted against `/bin/echo`, `/usr/bin/false`, `/bin/sleep` and
one `/bin/sh -c 'sleep 300 & wait'` fixture whose only job is to produce a
grandchild. None of these is a model CLI; the fleet's `external-model-clis: off`
rule is about transmitting this repo to a third party, and `/bin/echo` transmits
nothing.

The acceptance test is the brief's first criterion end to end: `RunEngine.start`
→ `RunDispatcher.perform` → a real child writes to stdout → the journal → the
record → `StatusWriter` → `status.json` → `StatusReader` → a
`StatusSnapshot.Run` whose `lines` contain the child's output. No mock in the
chain.

**Both cancel tests were rewritten after they passed while proving nothing.** The
first spawned `/bin/sleep` with eve's `-p` flag, which `sleep` rejects — the
child had already exited before the cancel arrived, and the assertion that
nothing was running afterwards was satisfied by a process that never ran. The
second waited for streamed output first, and then failed for a better reason:
macOS `yes` repeats only its **first** argument, so the marker it streams back is
eve's own `-p`. That is now what the test looks for, which is a stronger check
than a marker of our own choosing — it is an argument this dispatcher composed
reaching a real process and coming back out of it.

## 8. Design rules this feature can break, and does not

It draws no pixels, but it feeds three that do.

- **No fake progress percentages.** The only quantities it produces are a line of
  text and a timestamp. `RunProgress` has no percentage field to fill.
- **The dark terminal block only where a run actually executes.** This feature is
  what makes that true rather than staged: the lines in the block are now a real
  child's output.
- **A retrying member is a warning.** A killed child returns `.transient` and
  becomes `memberRetrying`, which the projection deliberately does not raise as
  attention.

## 8a. Four defects found while building this, three of them mine

Recorded because each one passed review before a test disagreed.

1. **A weakly-captured dispatcher loses a child's exit.** The handlers first read
   `[weak self]`, which is the reflex. A dispatcher released while a child is
   still running then silently drops that child's exit: the member stays
   `running`, the run stalls fifteen minutes later, and a completed report is
   reported as lost work — the defect this whole feature exists to prevent,
   reintroduced by a memory-management habit. Captured strongly, with the reason
   written at the capture.

2. **Asynchronous settlements had nowhere to go.** A child exits long after
   `perform` returned, and the `Report ready` notice its settlement produces was
   being discarded by `_ =`. A run that landed while nobody was looking would
   have notified nobody. There is now a `deliver` sink; its default still drops
   them, because this repo has no notifier yet — but it is a parameter rather
   than a silence.

3. **Nothing stopped a second spawn for a member already executing.**
   `dispatchesReady` should make it unreachable, and "should be unreachable" is
   how a run ends up with two children against one provider. The cost of that is
   a second charge, and the guard is one lookup.

4. **Two cancel tests passed while proving nothing** — see §7.

**And one finding outside this branch, left alone.** `RunRecord.replay` sets
`Member.failure` on `memberFailed` but not on `memberRetrying`, although the
event carries the class either way. A retrying member therefore reports a nil
failure class. Nothing user-visible depends on it — the detail line reads
`transient, attempt 2 of 30` — and the record belongs to `DOS-run-lifecycle`, so
it is flagged rather than fixed (CP §5, diff-scope discipline).

## 9. Deferred children

| # | Item | Why not here |
|---|---|---|
| 1 | **`DOS-run-host`** — the process that calls `tick()`, consumes intents on a timer, and publishes status. Plus the `startResearch` payload the composer must write. | §4. The composer's design does not exist; a host that invents the question, the runner and the cost band would be inventing it. **This is what still stands between the product and running research from the UI.** |
| 2 | **The hosted-SDK execution path** | No argv to spawn. It is a library call against a Vercel key, and belongs with whoever owns keys. |
| 3 | **`RunEngine.commit` replays the whole journal per append** | Quadratic, and the adapter's throttle keeps it far from mattering. Fixing it means changing the engine's durability path, which is out of scope for an additive adapter and would need its own evidence. |
| 4 | **Cloud/remote dispatch** | `EngineAction.dispatch` on a run targeting another machine is `DOS-push-transport` and `DOS-run-persistence`. This dispatcher executes locally. |
| 5 | **A transcript reader surface** | The capped `.log` files are written and never read by any UI. The Mac's Reports section is `DOS-macos-reports`. |
