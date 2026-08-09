# DOS-push-transport — the wire under every notification

**Surface:** api · ios · macos
**Pipeline:** web-pipeline + native / device-gated
**Priority:** P1
**Source:** deferred by DOS-widgets, DOS-run-lifecycle and DOS-keys-budgets

## What

The APNs transport: device-token registration, ActivityKit **push** updates for
Live Activities, and the delivery path for budget warnings and clarifying
questions.

## Why

Three merged items depend on a transport none of them built. `DOS-widgets` named
the reason precisely: the common case is a phone dispatching to a Mac, so the
phone is not the writer — a Live Activity started on the phone must be updated
remotely, which needs push rather than local updates.

Budget notices currently resolve recipients via claimed reports and honestly
report `unaddressable: true` rather than faking a delivery. That honesty is
correct and it is also a feature that does not yet work.

## Acceptance sketch

- A run dispatched from the phone to a Mac updates its Live Activity as the run
  progresses.
- A budget warning reaches the device rather than reporting `unaddressable`.
- A clarifying question reaches the origin device and answering it continues the
  run.
- A dead token is detected and pruned rather than retried for ever.

## Open questions

- The App Group is unprovisioned and needs a Team ID before any of this can be
  tested on hardware.
