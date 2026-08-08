# DOS-run-lifecycle — dispatch, progress, recovery

**Surface:** macos | ios | web | api
**Pipeline:** native / logic-only + web-pipeline
**Priority:** P0
**Source:** owner ask + measured evidence from ~/Dev/claude-lifeline

## What

A run's whole life: dispatched from any client to a named machine or the cloud,
its progress visible everywhere, clarifying questions routed back to whoever
started it, and a notification when it lands. Temporary failures retry with
backoff; usage caps park and resume when capacity frees; losing the network
pauses rather than fails.

## Why

lifeline measured this exact failure class on this exact kind of work: across
1,054 workflow runs, 646 had quietly lost at least one agent, and of 1,816 dead
agents every cause but one was temporary. A 4–60 minute research run driven
through a CLI is the same shape. A run reporting "completed" having lost work is
the defect this feature exists to prevent.

## Acceptance sketch

- A rate-limited runner retries with growing backoff and the run still completes.
- Killing the network mid-run pauses it; restoring the network resumes it with
  nothing re-charged.
- A stalled run is reported as stalled, distinctly from failed and from running.
- Progress never shows a percentage (DESIGN.md §5).
- A crash of the UI does not affect an in-flight run — the UI holds no state that
  the run depends on (the lifeline file-contract pattern).

## Open questions

- Retry ceiling and whether it differs per runner.
- Whether a paid run that dies after the provider accepted it is ever retried
  automatically. The engine's rule says no: retrying buys a second report.
