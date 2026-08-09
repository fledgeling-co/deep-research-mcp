# DOS-spend-commit — charge for what we dispatch

**Surface:** macos · **Priority: P0** · Deferred by `DOS-run-host`, named again by
`DOS-keys-budgets`.

## The ask

`RunEngine.commitSpend(runId:memberId:cents:)` exists at
`apps/macos/Sources/DossierRunLifecycle/RunEngine.swift:226` and **nothing in the
product calls it**. Its own doc comment says to call it before the dispatch it
authorises. Give it its caller.

## Why this is P0 despite costing nothing today

It is free *right now* for one reason only: the sole startable runners are
subscription CLIs priced at `$0`, so every dispatch commits zero. The first time a
metered runner is spawned — an API-key path, a credits path, anything with a real
rate — the product spends money it never recorded. A budget that is never debited
is not a budget; it refuses nothing, and `DOS-keys-budgets` shipped its whole
refuse-before-spend machinery on the assumption that something upstream commits.

The failure is silent by construction: a run succeeds, the report arrives, and the
ledger simply has a hole in it.

## What "done" looks like

- The commit happens **before** the dispatch it authorises, not after the run
  lands. A commit after the fact authorises nothing and cannot refuse.
- The estimate committed is the one the composer's "Before you spend" card showed
  — `ResearchEstimate` over `DossierKit.Credits.tierEstimates` — recomputed host
  side, never read from an intent payload a caller could write.
- A refusal is a value the composer can render, not an exception.
- Settlement reconciles the reservation when the run ends, including when it ends
  badly: a cancelled or crashed run must not strand a reservation. `settle`'s
  "found no open commitment" branch already exists and does nothing — check what
  it should do here.
- A `$0` subscription runner still takes the path; it commits zero rather than
  skipping the call, so the metered case is not a separate untested branch.

## Read first

`docs/specs/spec-DOS-run-host.md` §9 (which deferred this), `spec-DOS-keys-budgets.md`
(the refusal machinery), `spec-DOS-run-persistence.md` (the reservation asymmetry it
fixed on the API side — the same shape of bug, one layer out).

## Out of scope

Cloud-side spend. `apps/api` has its own commit path and does not commit in
`start`; that is deliberate and documented, and adding one there would charge
every Mac run twice.
