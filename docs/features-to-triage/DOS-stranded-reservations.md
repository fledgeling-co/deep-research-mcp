# DOS-stranded-reservations — money held against runs that never ran

**Surface:** api · **Priority: P1** · Deferred by `DOS-run-persistence` (§9,
second bullet). **This is real money, not a hygiene item.**

## The ask

`DOS-run-persistence` fixed the *cause*: a cloud run's progress now survives an
API restart, so a restart no longer strands a reservation. It deliberately did
not clean up **what previous restarts already stranded**, and said so:

> "This feature removes the cause; it does not clean up what previous restarts
> stranded on `usage.openRuns[]`, in the ledger and on the credit balance. Those
> rows are real money and the only safe release is one that knows the run never
> ran, which is a budgets-side judgement."

A stranded reservation is a hold against a budget for a run that no longer
exists. It makes a person's remaining budget smaller than the truth, for ever,
and every one is a run they were never charged for.

## What "done" looks like

- **The safety argument is the feature.** Releasing a reservation for a run that
  is merely quiet is worse than leaving it held — that releases money against a
  run that may still land. State the evidence that a run never ran and can never
  land, and release only on that.
- Both places a reservation lives are reconciled: `usage.openRuns[]` and the
  credit balance. Releasing one and not the other trades a wrong balance for a
  different wrong balance.
- Every release is a ledger row with a label. `DOS-ledger`'s rule holds: a charge
  cannot be unlabelled, and neither can its reversal.
- Runs that are genuinely in flight are untouched, and that is asserted rather
  than assumed — a sweeper that races a live run is how a person's research dies
  for accounting reasons.
- The sweep is idempotent. Running it twice must not credit twice.

## Read first

`spec-DOS-run-persistence.md` §9 · `spec-DOS-spend-commit.md` for the reserve →
commit → settle shape · `apps/api/src/persistence/credit.memory.stores.ts` and
`budget.memory.stores.ts` for `openRuns` · `spec-DOS-ledger.md` for labelling.
