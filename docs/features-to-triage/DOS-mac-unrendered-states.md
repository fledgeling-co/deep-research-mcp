# DOS-mac-unrendered-states — three producers with no renderer, and a refusal that cannot happen

**Surface:** macos · **Priority: P1** · Deferred by `DOS-run-host` (§9.7),
`DOS-spend-commit` (1, 2) and `DOS-macos-progress` (5).

## The ask

The Mac now computes four things a person never sees.

1. **Refusals.** `RunHost` records them; nothing renders them. Two features now
   produce one — the runner guard and the spend authority — so a refused start is
   a silent no-op twice over.
2. **The `#blocked` card.** Drawn in the mock at `dossier-macos-mock.html:889`,
   built by nobody.
3. **A suppressed progress report.** `TickReport.progressReportsSuppressed` has
   no renderer, the same shape as the refusals above.
4. **`budgetLimits` defaults to `{ [] }`** — `RunHost.swift:125`. Nothing on this
   Mac produces a limit, so **no run can ever actually be refused for money**. The
   whole refuse-before-spend path is unreachable in the product, which is why
   `DOS-spend-commit` could only prove it at unit level.

Item 4 is the one that matters: without it the other three describe states the
app cannot reach.

## What "done" looks like

- A budget limit has a producer — the Settings surface `DOS-macos-settings-wires`
  built is the natural home, and its intent channel already exists.
- A refusal is legible where the person asked for the thing that was refused, not
  in a log. The mock's `#blocked` card is the drawn answer for a run; a composer
  refusal belongs beside the Start button.
- Design rules bind and are easy to get wrong here: **a breached budget is never a
  filled red bar**, costs are estimate *bands*, and the dark terminal block
  appears only where a run is actually executing — a refusal is not a run.
- One renderer per state, reachable from the state itself. Do not add a second
  path that "also shows refusals".

## Read first

`design/mocks/html/dossier-macos-mock.html` lines 472, 710, 889, 929 —
`DOS-spend-commit` verified all four by line, so they are known-good citations —
plus `spec-DOS-run-host.md` §9.7 and `spec-DOS-spend-commit.md` §8.
