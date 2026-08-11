# DOS-run-in-flight — two built screens nobody can reach

**Surface:** macos · **Priority: P1** · Deferred by `DOS-run-host` (§9.8).

## The ask

`RunInFlightView` and `RunStoppedView` are built, tested and **drawn by nobody**.
The composer starts runs; the screen that watches one does not exist as a
destination. A person starts research on the Mac and the app has no answer to
"what is it doing now".

The Stop button lives on that screen. Today the only stop is `⌘.` from the menu,
which `App.swift` deliberately routes with **no run id** — the host stops the one
live run when there is exactly one and stops nothing when there are several,
because *"guessing is how somebody loses the wrong hour"*. A screen that watches
a specific run is what makes a targeted stop possible.

## What "done" looks like

- The Research section switches on **live-run state**, not only on runner
  availability. That is the change `DOS-run-host` §9.8 named as the blocker.
- Stop targets the run being watched, and the menu item's no-id behaviour is left
  exactly as it is — two paths with different guarantees, both stated.
- The dark terminal block appears here and only here: this is the one surface
  where a run is actually executing.
- **No fake progress percentages.** The run reports phases and elapsed time; a
  percentage would be invented. `RunStoppedView`'s stalled card already states
  duration and stops there.
- The mock's `Panel · 1 paid + 4 free` line stays omitted until a run really has
  more than one member (`DOS-run-host` §9.9) — printing a five-member panel above
  a one-member run puts a fiction in the one card whose job is honesty.

## Read first

`spec-DOS-run-host.md` §9.8, §9.9 and §3.7 · the run frames in
`design/mocks/html/dossier-macos-mock.html` · `apps/macos/Sources/AppMain/App.swift`
for the `stopRun` comment this brief must not contradict.
