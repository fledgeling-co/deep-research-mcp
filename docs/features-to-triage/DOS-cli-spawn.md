# DOS-cli-spawn — actually run the CLI

**Surface:** macos
**Pipeline:** native / device-gated
**Priority:** P0
**Source:** deferred by DOS-run-lifecycle and DOS-runners, both explicitly

## What

Implement the `Process` adapter behind `EngineAction.dispatch`, and the argv
execution behind `RunnerExecution.subprocess`, so a dispatched run actually
spawns `claude`, `codex` or `cursor` and streams its output back into the run
store.

## Why

**The product cannot currently run any research.** `DOS-runners` built the
execution seam and `DOS-run-lifecycle` built the recovery engine, and both
deliberately stopped at the same line: the engine *returns actions* rather than
spawning, which is precisely what let the whole recovery loop be asserted with no
subprocess, no network and no clock. That was the right call for testability and
it leaves one adapter between the product and its own purpose.

Both items named this as deferred rather than done. `DOS-runners` reported "no
real CLI was ever spawned"; `DOS-run-lifecycle` listed "the `Process` adapter
behind `EngineAction.dispatch`".

## Acceptance sketch

- A dispatched run spawns the selected runner and its output reaches the run
  store and the UI's terminal block.
- The pre-spend guard still re-probes before the spawn, and an ambiguous binary
  is still never run.
- A killed child is classified by the existing rules rather than a new set —
  transient by default, permanence proven.
- Cancelling a run terminates the process group, not just the parent.
- The spawn honours the effort and model flags the runner descriptor carries.
- Every existing recovery test still passes without a subprocess; this adapter is
  additive and injected, never a rewrite of the engine.

## Open questions

- Whether output is streamed or polled, and what the run store does with a
  multi-megabyte transcript.
- What happens to a spawned child when the Mac sleeps mid-run — this is the case
  the whole fleet metaphor is built on.
