# DOS-macos-progress — close the loop from the Mac to the phone

**Surface:** macos · ios · **Priority: P1** · Deferred by `DOS-push-transport`
(§9.1 and §9.5) and `DOS-run-lifecycle`.

## The ask

Two ends of one wire are built and nothing connects them.

`DOS-push-transport` shipped `POST /v1/runs/:id/progress` on the API — the
trigger a Live Activity needs — and **nothing calls it**. The Mac is where a run
actually executes; it is the only thing that knows a member advanced.

On the phone, `LiveActivityDriver` exists at
`apps/ios/Sources/App/LiveActivityDriver.swift` and is **instantiated by nobody**.
It reads a `WidgetSnapshot` and reconciles, and the timer loop that would call
`reconcile()` was left to this item.

So: a run on the Mac progresses, and a phone watching it learns nothing until the
run ends.

## What "done" looks like

- The Mac reports forward progress as it happens, from the host — not from the
  UI, which under `ShellStore`'s rule reads status and writes intents and must
  not make network calls.
- Reporting is best-effort and never blocks or fails a run. A dead network is a
  quiet Live Activity, not a broken research run.
- The rate respects the route's ceiling (240/min) and the reason for it: a panel
  of five members reports independently over a run lasting minutes.
- `LiveActivityDriver` gets its caller, and the App Group problem is stated
  rather than worked around — it reads a snapshot from a container this phone
  does not have provisioned. If that blocks the iOS half, ship the Mac half and
  say so; do not fake the container.
- A settled run ends its Activity through the path `DOS-push-transport` already
  pinned: the four ending strings are asserted against
  `ActivityLifecycle.Settlement.headline` from both sides.

## Read first

`spec-DOS-push-transport.md` §6 and §9, `spec-DOS-run-host.md` (the host that
would do the reporting), `apps/macos/Sources/DossierRunLifecycle/Host/`, and
`apps/ios/Sources/App/LiveActivityDriver.swift`.

## Known blocker, to be stated not solved

On-device verification needs a Team ID and a provisioned App Group. Scope to what
is testable here, and say plainly what could not be verified.
