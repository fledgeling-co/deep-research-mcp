# spec-DOS-run-store-concurrency — a losing write must fail loudly

**Surface:** api · **Priority:** P1 · **Status:** In progress
**Parent:** `spec-DOS-run-persistence.md` §9, third bullet.

## 1. What this is

`RunStore.upsert` is a whole-document read-modify-write with no condition on it.
Two writers that both read revision *r* and both write produce one survivor and
one silent loss, and both report success. `DOS-run-persistence` recorded what
durability did to the size of that window:

> "Mongo widens it from microseconds to a network round trip, so two writers
> racing (a progress update and a question) can now lose one of the two more
> easily. … Named here because durability changed the size of the window, not
> its existence."

The race is not hypothetical. `POST /v1/runs/:id/progress` is throttled at 240
per minute and a panel of five members reports independently; `POST
/v1/runs/:id/questions` can arrive at any instant. Both read the run and write it
back whole. The question path's write is the one that flips the run to
`awaitingAnswer` — losing it leaves a run that is waiting on a person while
reporting that it is running, and nothing ever asks again.

**The deliverable is a guarantee, stated on the port**, because the port is what
both stores must honour: *a write based on a document that has since moved on is
rejected, not applied.*

### Verified against the tree, not the brief

Checked at `b087fe2`. The brief's claims all still hold:

| Claim | State |
|---|---|
| `RunStore.upsert` is whole-document RMW | True — `run.mongo.stores.ts:114`, `run.memory.stores.ts:59` |
| Both stores share the window | True — neither has any condition beyond `{ fleetId, id }` |
| Contract suites exist and are the harness | True — `run.stores.contract.ts`, run twice |
| Every caller must be accounted for | Five production call sites, all in `RunsService`; `ReconciliationService` reads only |

Nothing here was already closed.

## 2. The guarantee

Both documents carry a `revision`, and both stores honour one rule:

> A `save` is applied only if the stored document's revision is the one the
> caller read. Otherwise it is rejected with `RevisionConflictError` and **nothing
> is written**.

`revision: 0` (`UNSTORED_REVISION`) means *I did not read this from the store*,
so a save carrying it is an insert and conflicts if the row already exists. A
stored revision is always ≥ 1. `find` and `listByFleet` return it, which is what
lets a caller carry it back.

A conflict is loud and retryable: `RunsService` re-reads and re-applies, bounded;
what survives that surfaces as **409 Conflict**, never a 500 and never a 200 over
a write that did not happen.

## 3. Decisions

### D1 — A revision, not a narrowed update

The alternative was per-field patch methods. It does not close the window:
`members` is genuinely a whole array (`mergeMembers` folds a partial report into
it), so two concurrent member patches still collide, and a patch API would need a
method per field pair while leaving that one unsolved. A revision is one field,
one condition, and it covers every field including the array.

### D2 — `upsert` is renamed to `save`

The brief's stated failure mode is *"changing a port and leaving one caller on
the old shape moves the window rather than closes it."* Adding a required
`revision` to `RunDoc` makes every **literal** construction site a compile error,
but a caller deriving a doc by spread (`{ ...stale, id: 'other' }`) carries a
stale revision and would still compile. The rename makes every call site a
compile error unconditionally, which is the only mechanism that enumerates them
for certain. `upsert` is also no longer true: the write is conditional.

### D3 — `QuestionStore` is held to the same rule

`answerQuestion` reads a question, checks `answeredAt === null`, then writes —
a textbook TOCTOU. Two devices answering within the round trip both pass the
check and the second silently replaces the first, which is a lost update
reporting success: the defect this feature is defined by, in the interview flow
the brief's own motivation is about. It is the same mechanism, the same file and
the same contract suite, so it is in scope. Under the revision rule the loser
conflicts, re-reads, sees `answeredAt` set and returns the stored answer — the
existing guard becomes correct rather than advisory.

### D4 — A retried ask is idempotent rather than a conflict

`questionId` is client-supplied. Today a re-posted ask blindly overwrites, which
erases an answer that arrived in between. Under D3 it would conflict. Neither is
right for an executor retrying after a timeout, so `askQuestion` catches the
conflict, reads the stored question and carries on with it. The answer is never
erased and the retry is not an error.

### D5 — The retry lives in the service, not the store

A store that retried internally would be deciding what the new document should be
— it cannot, because the merge is `RunsService`'s (`mergeMembers`,
`decideRunState`). The store rejects; the service re-reads, re-derives and
re-writes. `reviseRun` is that loop, and it is the reason a conflict almost never
reaches a client.

### D6 — `revision` never leaves the server

`toRun` and `toQuestion` are explicit mappers precisely so a storage field cannot
ship to a client. No contract type changes and no client changes.

## 4. Files owned

| File | Change |
|---|---|
| `apps/api/src/runs/ports.ts` | `revision` on both docs, `save` replacing `upsert`, `RevisionConflictError`, `UNSTORED_REVISION` |
| `apps/api/src/persistence/run.memory.stores.ts` | conditional `save` on both memory stores |
| `apps/api/src/persistence/run.mongo.stores.ts` | conditional `save` on both Mongo stores, E11000 → conflict |
| `apps/api/src/persistence/run.schemas.ts` | `revision` path on `runSchema` and `questionSchema` |
| `apps/api/src/persistence/run.stores.contract.ts` | the guarantee, as cases run against both adapters |
| `apps/api/src/runs/runs.service.ts` | `reviseRun` / `reviseQuestion`, five call sites |
| `apps/api/src/runs/runs.controller.ts` | `RevisionConflictError` → 409 |
| `apps/api/src/runs/revision-conflict.spec.ts` | the retry and the 409, above the store |
| `apps/api/src/runs/runs.service.spec.ts` | fixtures gain `revision` |
| `apps/api/src/runs/run.restart.spec.ts` | two derived-doc writes gain `UNSTORED_REVISION` |
| `apps/api/src/reconciliation/reconciliation.service.spec.ts` | fixture gains `revision` |

Not touched: `apps/api/src/app.module.ts`, `apps/api/src/push`, `apps/web`,
`packages/mcp`, `design/DESIGN.md`, `ORCHESTRATOR.md`.

## 5. Not encoding the defect

Round 6 shipped a contract test asserting the behaviour a sibling was removing,
and `DOS-spend-commit` shipped a substring match that every fixture agreed with.
Two of the existing cases in `run.stores.contract.ts` assert the defect directly
and are rewritten rather than kept:

- `'upserts on { fleetId, id } — the second write updates rather than inserts'`
  writes twice from the same unstored fixture. Under the guarantee the second
  write **must** be refused, so the case is re-expressed as *read, then write what
  you read* — which is what a correct caller does — plus a new case asserting the
  blind second write is rejected.
- `'returns the stored document from upsert'` asserted the input equals the
  output. The stored document now carries the next revision, so it asserts the
  document round-trips with its revision advanced.

The load-bearing new case is an **outcome**, not a mechanism: two readers at one
revision, both writing different fields; one wins, the loser is rejected, and the
winner's field is still there afterwards. A mechanism that bumped a counter
without preventing the overwrite passes a "revision increments" test and fails
this one.

**Mutation test.** The guarantee is proved by breaking it: drop the `revision`
from the Mongo filter and the compare from the memory store, and confirm the
suite goes red on both legs. Recorded in §7.

## 6. Slices

1. Port: `revision`, `UNSTORED_REVISION`, `RevisionConflictError`, `save`.
2. Both stores + the schema paths.
3. Contract suite: rewrite the two defect-encoding cases, add the guarantee.
4. `RunsService`: `reviseRun`, `reviseQuestion`, all five call sites; controller 409.
5. Mutation test, then the full gate.

## 7. Progress

All five slices landed. Branch `feature/DOS-run-store-concurrency`, stopped
before merge.

### The mutation test

The guarantee is only worth what breaking it costs. Both stores were reverted to
an unconditional whole-document write — the memory store's revision comparison
deleted, the Mongo store's filter back to `{ fleetId, id }` with `upsert: true` —
and the contract suite was run against both legs:

```
Test Suites: 2 failed, 2 total
Tests:       14 failed, 86 passed, 100 total
```

Seven failures on each leg, symmetrically. The one that matters is
`keeps the winner's change when a progress update and a question race`, which
under the mutation resolved to a document with `state: "awaitingAnswer"` and
`lastProgressAt: 1700000000000` — the question's write applied and the progress
update **gone**, silently, with both calls having reported success. That is the
defect reproduced, on both adapters, from the suite that now refuses it.

Restored, the same two legs are `Tests: 100 passed, 100 total`.

### What the guarantee did NOT need

No contract type changed and no client changed. `revision` is stripped by the
mappers that already existed for exactly this purpose.

## 8. Defects found while building this

- **The metadata assertion that asserted nothing.** The 409 test first read
  Nest's class-level filter list from `__filters__`, which does not exist —
  the key is `__exceptionFilters__`. `Reflect.getMetadata` returns `undefined`
  for an unknown key, the `?? []` turned that into an empty array, and the test
  failed loudly only because the expectation was `toContain`. Had it been written
  as "no unexpected filters" it would have passed for ever while checking
  nothing. Same family as the `DOS-spend-commit` substring: a lookup that cannot
  fail is not a check.
- **Two contract cases that asserted the defect.** Recorded in §5; both wrote the
  same unstored fixture twice and asserted the second silently won.
- **`.lean()` skips schema defaults.** A `revision` default on the schema does
  not reach a read, so a pre-existing row would have come back `undefined` and
  the next write would have computed `undefined + 1`. Handled by `withRevision`
  and, for the filter, by `revisionFilter` matching a missing path at revision 1
  — without which every run stored before this feature would have become
  permanently unwritable.

## 9. Deferred, with reasons

- **`RunNoticeStore` is untouched.** Its writes are already conditional by
  construction: `append` is an insert, `claimDue` is a filtered
  `findOneAndUpdate` that leases in the same operation, and the three delivery
  patches are `$set`s of disjoint fields. There is no whole-document
  read-modify-write to guard.
- **The other stores in `apps/api/src/persistence`.** `vault`, `billing`,
  `sync` and `admin` all have an `upsert` of the same whole-document shape.
  Whether any of them has two concurrent writers is a question about those
  features, not this one, and answering it by changing four more ports would be
  the opposite of a surgical change. Worth a brief of its own.
- **A 409 on `POST /v1/runs/:id/questions` for a re-ask.** D4 makes a retried ask
  idempotent instead, which is better for the executor. It does re-send the
  notice, which is acceptable for a question nobody has answered yet and is
  noted rather than solved.

### Known, and deliberately not fixed here

`evidence.guards.spec.ts` reads the `RunStore` interface as text by slicing to
the first `}` after `export interface RunStore` — which is the one inside the
`` `{ fleetId, id }` `` in a doc comment, so the block it scans stops before the
write method. That was already true before this change (the old `upsert` was
outside the scanned block too), so it is unchanged rather than introduced, and
fixing a guard belonging to `DOS-reconciliation` is not this feature's licence.
Recorded so the next reader of that file knows.

