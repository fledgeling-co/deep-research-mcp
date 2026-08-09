# plan-DOS-cli-spawn — implementation

**Spec:** `docs/specs/spec-DOS-cli-spawn.md` · **Branch:** `feature/DOS-cli-spawn`
**Tier:** Standard — six slices, each independently green.

Every slice ends with `swift build && swift test` in `apps/macos` and a commit.
`pnpm swift:gate` runs at slice 6 (it is the only gate that reaches
`packages/dossier-kit`, which slice 5 touches indirectly through `DossierKit`
imports). `pnpm gate --force` runs at the end; no slice touches the JS workspace,
so it is a proof of no-regression rather than of new work. `pnpm macos:gate`
(xcodegen + xcodebuild) runs at the end because the new files land in an SPM
target the app links.

Nothing in this plan edits `packages/mcp`.

---

## Slice 1 — the seam

`Sources/DossierRunLifecycle/Spawn/ProcessSpawning.swift`.

Values only, no `Process`, no `posix_spawn`:

- `OutputChannel` — `.standardOutput` / `.standardError`.
- `ProcessExit` — `code: Int32?`, `signalName: String?`, plus
  `wasSignalled`. Shaped so it maps onto `FailureEvidence` without a translation
  table.
- `SpawnedChild` — a protocol with `pid`, `terminateGroup(graceSeconds:)`, and
  `isRunning`. A protocol rather than a struct because the fake must be able to
  answer `isRunning` from a variable.
- `ProcessSpawning` — one method taking a `RunnerInvocation`, a line handler and
  an exit handler, returning a `SpawnedChild`.
- `SpawnError` — `couldNotSpawn(String)`, `pipeFailed(String)`.

Test: none of its own; it is a vocabulary. It compiles or it does not.

## Slice 2 — the real spawner

`Sources/DossierRunLifecycle/Spawn/SystemProcessSpawner.swift`.

`posix_spawn` with:
- `posix_spawnattr_setflags(POSIX_SPAWN_SETPGROUP)` +
  `posix_spawnattr_setpgroup(0)` — the child leads its own group.
- `posix_spawn_file_actions`: `adddup2` for two pipes, `addopen` `/dev/null` on
  fd 0.
- argv built from `invocation.executableURL.path` + `invocation.arguments`; envp
  built from `invocation.environment` **only**.
- Reading on a background queue per channel, splitting on `\n`, emitting whole
  lines and flushing a trailing partial at EOF.
- A reaper on a background queue: `waitpid`, decode `WIFEXITED` / `WIFSIGNALED`
  into `ProcessExit`, call the exit handler exactly once.
- `terminateGroup`: `kill(-pgid, SIGTERM)`, then after the grace period
  `kill(-pgid, SIGKILL)`, both guarded so a reaped pid is not signalled.

Tests (`SystemProcessSpawnerTests`, real children):
1. `/bin/echo hello` — the line arrives on `.standardOutput`, exit code 0.
2. `/usr/bin/false` — exit code 1, `signalName` nil.
3. `/bin/sleep 300` — `getpgid(pid) == pid`; `terminateGroup` ends it; the exit
   reports a signal.
4. `/bin/sh -c 'sleep 300 & wait'` — the **grandchild** is gone after
   `terminateGroup`. Asserted by capturing the grandchild's pid from the child's
   own stdout and polling `kill(gpid, 0)`.
5. The environment is exactly what was passed: `/usr/bin/env` with a one-key
   environment prints one key.

## Slice 3 — the transcript

`Sources/DossierRunLifecycle/Spawn/RunTranscript.swift`.

Appends lines to `<runStore>/<runId>/<memberId>.log`. Path derived through
`RunStorePaths`; a malformed run id or member id yields nil and writes nothing.
Byte ceiling of 8 MiB, after which one truncation line is written and the handle
closes.

Tests: writes and reads back; refuses `../escape`; caps and says it capped;
a second open appends rather than truncates.

## Slice 4 — the refusal bridge and the sleep detector

`Sources/DossierRunLifecycle/Spawn/RefusalBridge.swift` — a total switch over
`RunnerState`, and over `AmbiguityCause` inside it. Carries the §3.2 table as its
doc comment.

`Sources/DossierRunLifecycle/Spawn/SleepDetector.swift` — `observe(now:uptime:)`
returning the slept interval when the wall/uptime divergence exceeds a threshold
(default 60s, so ordinary scheduling jitter is never mistaken for sleep).

`Sources/DossierRunLifecycle/RunEngine.swift` — the two additive methods.

Tests: every `RunnerState` maps as the table says, and the timed-out cause is the
one that stays transient; a 4-hour wall jump with a 2-second uptime jump reports
~4 hours, a 3-second jitter reports nil; `machineWoke` restarts a run's stall
window and leaves a settled run alone.

## Slice 5 — the dispatcher

`Sources/DossierRunLifecycle/Spawn/RunDispatcher.swift`.

- `MemberPlan` (runner id + `RunnerJob`) and `RunPlanning`, with a
  `CataloguePlanner` that resolves a member id to a `RunnerID` by raw value and
  takes the question from the record.
- `perform(_ actions:)` — loops; `.dispatch` is the only case it acts on,
  `.notify` and `.settled` are returned to the caller untouched.
- Per dispatch: plan → `RunnerGuard.decide` → refuse (bridge → `engine.failed`)
  or accept → `engine.dispatched` (journal before the spawn) → spawn → register.
- Line handler: transcript always; journal at most every 5 s; the final line
  always.
- Exit handler: `.success` → `engine.succeeded`; non-zero or signalled →
  `FailureEvidence` → `engine.failed`; a child killed by our own cancel is
  ignored, because the run is already settled.
- `cancel(runId:)` — terminate every registered child's group, then
  `engine.cancel`.
- `tick(now:uptime:)` — sleep detection, then `engine.tick`, then `perform`.

Tests (`RunDispatcherTests`, fake spawner): the guard is re-probed on every
dispatch and its refusal never spawns; each refusal state produces the classed
outcome; effort and model flags reach the argv; a killed child becomes a retry;
a cancelled run's child is group-terminated and its exit does not fail the run;
progress is throttled and the last line always lands.

## Slice 6 — acceptance, end to end, with a real child

`RunSpawnAcceptanceTests`: `RunEngine.start` → `RunDispatcher.perform` →
`/bin/echo` writes → journal → record → `StatusWriter.write` →
`StatusReader.load` → the run's `lines` contain the child's output and the run
settles `done`. Temporary `ShellPaths` root, no mock anywhere in the chain.

Then: `pnpm swift:gate`, `pnpm macos:gate`, `pnpm gate --force`, and a diff check
that `packages/mcp` has zero changed lines.
