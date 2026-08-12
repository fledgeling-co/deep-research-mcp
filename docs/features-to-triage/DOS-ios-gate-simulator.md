# DOS-ios-gate-simulator — the iOS gate cannot be run twice at once

**Surface:** tooling / ios · **Priority: P2** · Hit independently by
`DOS-budget-period-picker` and by the orchestrator on `DOS-mac-unpair`, within an
hour of each other, on two different branches.

## The ask

`apps/ios/scripts/gate.sh` resolves its device with

```bash
SIM_ID=$(xcrun simctl list devices available --json | ... )
```

and takes the **first** available iPhone and the **first** available iPad. That is
deterministic, which is the defect: every concurrent runner picks the *same two
simulators*, and they fight.

Two distinct failure shapes were measured, both with **zero** assertion failures:

| What was seen | Where |
|---|---|
| `Early unexpected exit, operation never finished bootstrapping ... The test runner exited with code 0 before establishing connection.` | orchestrator, iPad leg, with 318 xcodebuild/CoreSimulator processes live |
| `Command CodeSign failed with a nonzero exit code` / `Testing cancelled because the build failed` | orchestrator, retargeted to a *free* iPad, at load average 1010 |
| 5 s of CPU in **30 minutes** of wall clock, never advancing a line | `DOS-budget-period-picker`, until it retargeted to a free simulator, where it passed in seconds |
| `** TEST SUCCEEDED **` and `Executed 75 tests, with 0 failures` — then `exit 65` from the *same command* run again seconds later | orchestrator, `DOS-mac-unpair` cold gate, at load 792 |

The script also runs `xcodebuild test` **twice per destination**, doubling the
window in which two runners can collide.

### The doubling is not vestigial, and the pair is inverted

It is deliberate, and the script says why at `apps/ios/scripts/gate.sh:78`:
`swift test` prints a green zero beside the real counts, *"and xcodebuild's tail
is no more trustworthy — so the exit status is taken from xcodebuild itself
rather than read off the output."* The reasoning is sound. The construction is
not, in two ways:

- **The evidence and the authority are in different runs.** The first invocation
  is `xcodebuild … | grep -E 'Executed [0-9]+ tests|\*\* TEST' || true` — it
  carries every number a reader will quote, and `|| true` discards its status by
  design. The second is `xcodebuild … >/dev/null 2>&1` — it decides the lane
  under `set -euo pipefail`, and **discards stdout and stderr**. So a real
  failure arrives as a bare exit code with no diagnosis anywhere, while the
  green numbers above it are from a run that does not count.
- **Absent evidence reads as failure, and present evidence reads as success.**
  Both directions fired in one run. The iPhone leg's display invocation was
  killed (`** BUILD INTERRUPTED **`, no `Executed` line, status swallowed), yet
  the leg *passed* — provable only because `set -e` let `==> [5/5]` print. The
  iPad leg then did the opposite: display green at 75/0 and `** TEST
  SUCCEEDED **`, authoritative run `exit 65`, cause undiagnosable from the log.
  It took discovering that a concurrent session had deleted the worktree
  mid-gate to explain it.

The fix is one line rather than a second test run: keep the piped invocation and
read `PIPESTATUS[0]` — the script is `#!/usr/bin/env bash`, so that is the
xcodebuild leg's own status (in zsh the array is `pipestatus` and 1-indexed) —
so the run that prints the numbers is the run that decides. That removes half
the collision window as a side effect.

## Why it is worth an item

**It manufactures red gates that look like defects.** This fleet's whole
discriminator for a red gate — *"grep the failure lines; if every one is a
timeout and not one is an assertion, it is contention"* — was built for vitest.
The iOS failures do not match that shape: they are build and bootstrap errors, so
a runner applying the documented rule finds no timeouts, no assertions, and no
guidance. Two runners have now spent real time on it, and one of them wrote off
30 minutes.

It also interacts badly with the other thing this round learned: a background
notification reported **`exit code 0`** for an iOS gate that had been killed and
had never printed its `5/5` line. So the lane can fail *and* be reported as
passing, which is the exact class `CLAUDE.md` §"Gates, and the seven that lie"
exists to catalogue.

## What "done" looks like

- The gate picks a simulator that is **not already booted or in use**, or creates
  a private one per run and deletes it afterwards. `simctl create` with a
  run-scoped name is the usual answer; a lockfile is not, because a lock makes
  concurrent runs serial rather than parallel.
- ~~Name why `xcodebuild test` runs twice per destination, and drop one if it is
  vestigial.~~ **Answered above: it is deliberate, not vestigial, and the pair is
  inverted.** Collapse it to one piped invocation whose `PIPESTATUS[0]` decides
  the lane, so the numbers a reader quotes come from the run that counts.
- The failure messages above are recognised and reported as environmental, so a
  runner is told "this is the simulator, not your code" rather than deducing it.
  A one-line grep in the script is enough.
- **A run that is killed or never completes must not report success.** The gate
  prints `iOS gate green` only on the real end of the real path, and anything
  reading its result keys off that rather than an exit code that can be reported
  by a dead process.
- Say whether parallel iOS gates are wanted at all. If the answer is that this
  machine should only ever run one, that is a legitimate outcome — but then it
  needs to be enforced, not assumed.

## Read first

`apps/ios/scripts/gate.sh` (the `SIM_ID`/`PAD_ID` resolution and the doubled
`xcodebuild test`) · `spec-DOS-budget-period-picker.md`'s flags section, which
carries the 5s-in-30min measurement and the killed-gate notification ·
`CLAUDE.md` §"Gates, and the seven that lie".
