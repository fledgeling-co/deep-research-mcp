# DOS-mac-unpair — the Mac can pair and cannot leave

**Surface:** macos + design · **Priority: P1** · Created by
`DOS-mac-pairing-redeem`, which named it as the child it would run next.

## The ask

`DOS-mac-pairing-redeem` gave the Mac a way into a fleet and **no way out**. Its
own report is blunt about it: *"This item creates a state the UI cannot leave."*
`DeviceCredential.clear()` is built and tested; the control that calls it does
not exist.

Before that item, this cost nothing — a Mac that could never pair could never be
stuck. Now it can.

## Why re-pairing is refused, and why that is not the thing to change

The runner refused re-pairing outright rather than offering confirm-and-replace,
and the argument is right: with no unpair control shipping, confirm-and-replace
would make **abandoning a fleet the primary exit** — destructive, irreversible,
and taking the reports, the budgets and every paired phone with it. A dialogue
that says "are you sure" is not a safeguard when it is the only door.

So this item ships the door. Re-pairing stays refused; unpairing becomes a
deliberate, named action of its own.

## What "done" looks like

- One control, in the Fleet section, that calls the `clear()` already built. No
  second credential path.
- **It states what is lost before it happens**, and the statement is accurate
  rather than reassuring: which reports stop being reachable from this Mac, what
  happens to budgets held here, and what the paired phones see afterwards. If any
  of those answers is "we do not know yet", that is a finding, not a blank.
- The guard `DOS-mac-pairing-redeem` built stays exactly as it is: it reads
  **stored bytes**, not `DeviceCredentialState`. A rejection is a latch that
  clears on relaunch, and a revoked credential is byte-identical to a live one —
  so treating `rejected` as unpaired would let a single transient 401 orphan a
  fleet. Do not "improve" that into a state check.
- Unpairing twice is not an error. Neither is unpairing a Mac whose credential
  the server already revoked.
- **The recovery-attempt budget must not be reset by unpairing.** The code already
  knows this and nothing enforces it: `apps/macos/Sources/AppCore/State/ShellSettings.swift:147`
  carries the comment that the store is *"cleared by unpair — which would silently
  reset this Mac's attempt budget every time somebody unpaired."* A comment naming
  a hazard is not a guard against it. Establish what `clear()` actually removes
  today, and if the attempt budget is inside that blast radius, either move it out
  or assert in a test that unpair leaves it standing. A silent budget reset is a
  free-retries hole that no gate would show.
- The mock gains the frame first, per owner instruction.

## Verified against the tree before this brief was handed over

`clear()` exists at `apps/macos/Sources/AppCore/State/DeviceCredentialStore.swift:174`
(and a second at :300), is covered by `Tests/AppCoreTests/DeviceCredentialStoreTests.swift`,
and the file's own comments already reason about unpair semantics at :137, :154 and
:171. No unpair control exists in any view. So the brief's central claim holds:
the mechanism is built and only the door is missing. Twelve brief claims this
round turned out already-closed, so check the rest the same way rather than
trusting this one line.

## Read first

`docs/specs/spec-DOS-mac-pairing-redeem.md` — especially the three review
findings, which are the constraints this item inherits ·
`spec-DOS-macos-credential.md` §8, which lists `clear()` as delivered and the
control as deferred · `design/mocks/html/dossier-pairing-mock.html`.
