# DOS-run-host — the last thing between the UI and a run

**Surface:** macos
**Pipeline:** native / device-gated
**Priority:** P0
**Source:** filed by DOS-cli-spawn as the thing that still blocks a run

## What

Two small pieces with one large consequence:

1. **Nothing calls `tick()` on a timer.** The recovery engine is a pure function
   over time and nothing advances it, so retries never fire, stall windows never
   close and a paused run never resumes on its own.
2. **`Intent.startResearch` carries an empty payload.** The composer that would
   supply the question, the runner, the depth and the cost band does not exist,
   so the intent the UI records cannot become a `StartRequest`.

## Why

`DOS-cli-spawn` closed the gap between a dispatch and a real child process. This
is the gap between a *user* and a dispatch. That item deliberately did not invent
the payload mapping, because inventing it means inventing the composer, and the
composer is a designed surface with a mock.

Until both exist, the product spawns correctly when told to and cannot be told to.

## Acceptance sketch

- A host advances the engine on a timer, and a retry scheduled for T+30s fires at
  T+30s without anyone opening a window.
- The New Research composer collects question, runner, target machine and depth,
  shows the cost band before the button, and produces a populated `StartRequest`.
- Starting a run from the composer reaches a spawned child and its output reaches
  the terminal block — the first end-to-end path in the product.
- The engine remains a pure function over time: the host injects the clock, and
  every existing recovery test still runs without one.
- The composer is built from the mock's New Research frame, which already carries
  the runner picker, the depth select and the estimate card.

## Open questions

- Whether the host is the app process or a launchd agent. The app's own setting
  already offers "keep running when the window is closed", which implies the
  former; a launchd agent would survive a crash, which the former does not.
