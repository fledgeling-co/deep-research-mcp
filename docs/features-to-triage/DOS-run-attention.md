# DOS-run-attention — four producers, no renderer

**Surface:** macos · **Priority: P1** · Deferred by `DOS-run-host` (§9.7),
`DOS-spend-commit` (§8.2), `DOS-macos-progress` (§12.5) and
`DOS-mac-unrendered-states`.

## The ask

The Mac now computes four things a person never sees, and every one of them is a
sentence already written in Swift with nowhere to go.

1. `RunHost.TickReport.refusals` — the host declined to start something. Two
   features produce one (the runner guard and the spend authority), so a refused
   start is a silent no-op twice over.
2. `TickReport.progressReportsSuppressed` — a progress report was not sent, with
   its reason.
3. A spend refusal that reaches the terminal block and settle summary but has no
   card of its own. The mock's `#blocked` card is drawn at
   `dossier-macos-mock.html:889` and built by nobody.
4. A failed networking call, once `DOS-mac-networking` lands — same shape, and it
   should reach the same row rather than invent a fifth channel.

`DOS-run-host` §9.7 already named the answer: *"an `Attention` row is the obvious
one."* Three specs since have agreed with it independently.

## What "done" looks like

- **One `Attention` row, four producers.** Do not add a second path that "also
  shows refusals" — that is how this ends up with four renderers instead of none.
- The refusal is legible where the person asked for the thing that was refused.
  A composer refusal belongs beside Start; a run refusal belongs on the run.
- Design rules bind and are easy to break here: a breached budget is **never** a
  filled red bar, costs are estimate *bands*, and the dark terminal block appears
  only where a run is actually executing — **a refusal is not a run**.
- One proof-red filled moment per viewport. An attention row competing with the
  Start button for the viewport's one red is a review failure.
- The state is reachable from the state itself, not from a debug menu.

## Read first

`spec-DOS-run-host.md` §9.7 · `spec-DOS-spend-commit.md` §8 ·
`spec-DOS-macos-progress.md` §12.5 · `spec-DOS-mac-unrendered-states.md` ·
`design/mocks/html/dossier-macos-mock.html` lines 472, 710, 889, 929 — verified
by line in round 5, so they are known-good citations.
