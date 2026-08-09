# plan-DOS-run-persistence — cloud runs that survive a restart

**Spec:** `docs/specs/spec-DOS-run-persistence.md` · **Branch** `feature/DOS-run-persistence`

Six slices, bottom-up. The schemas exist before the stores, the stores before
the suite that judges them, and the wiring last — so nothing is bound into the
container until something has proved it behaves like the thing it replaces.

Every file is new except three, and those three take small additive edits:
`persistence.module.ts` (the branch bindings), `runs.service.ts` (D4's guard),
`jest.config.js` (one `globalSetup` line). No port changes, no contract
changes, no shared-package edits — so the rebase surface is close to nil.

---

## 1. `apps/api/src/persistence/run.schemas.ts`

`RUN_MODEL`, `QUESTION_MODEL`, `RUN_NOTICE_MODEL` and their schemas.

Load-bearing detail:

- `{ id: false }` in the options of both schemas that declare an `id` path, so
  the declared field is not shadowed by Mongoose's default `id` virtual
  (CP §6.3 names `id` in the reserved list).
- `{ fleetId, id }` unique on runs and on questions — the same shape as
  `deviceSchema`'s, matching the filter the access-control rule requires rather
  than one a handler might drift to.
- `{ fleetId, startedAt: -1 }` on runs, matching `listByFleet`'s sort exactly.
- `{ fleetId, runId, answeredAt, askedAt }` on questions, matching `open`'s
  filter-then-sort. `answeredAt: null` is the filter and `askedAt` ascending is
  the tiebreak; an index that stopped at `runId` would sort in memory.
- `_id: false` on every sub-schema (`members`, `deliveredTo`, `estimate`) so a
  `.lean()` read returns the same object shape the memory store returns.
- Enums derived from the contract's `as const` tuples, never retyped
  (CP §6.3): a member state added there and not here would be rejected at write
  time by a schema nobody thought to update.

**Done.**

## 2. `apps/api/src/persistence/run.mongo.stores.ts`

`MongoRunStore`, `MongoQuestionStore`, `MongoRunNotifier`.

Every read projects `{ _id: 0 }`. Every write is one `findOneAndUpdate` with
`$set` and `upsert: true` on the compound key — the house pattern, and atomic
enough that two concurrent upserts of the same run resolve to one document
rather than an `E11000` (CP §6.3).

`MongoRunNotifier` appends and returns; it never sends and never throws into the
caller, because `RunsService` voids the notify call and a notifier that failed a
run would invert what matters.

**Done.**

## 3. The conformance suite

- `run.stores.contract.ts` — the cases, parameterised by a factory that yields a
  `{ runs, questions }` pair and a teardown.
- `run.stores.spec.ts` — the memory leg. Hermetic, always runs.
- `run.stores.mongo.spec.ts` — the Mongo leg, against a real `mongod`, on a
  per-run database that is dropped afterwards.
- `test/mongo-available.setup.js` — the Jest `globalSetup` probe of D5.

Cases: upsert/find round trip · idempotent re-upsert · fleet scoping on all
three reads · `listByFleet` newest-first · the `limit` honoured ·
`open` **oldest**-first among unanswered · `open` ignores answered ·
`find` on a missing id is `null` · a returned document is detached from the
store · no `_id` on anything returned.

**Done.**

## 4. Wiring — `persistence.module.ts`

`RUN_STORE`, `QUESTION_STORE` and `RUN_NOTIFIER` move out of the common
providers array into the two branches. The three models register beside the
eleven already there. The comment claiming runs are in memory in every
configuration is replaced with what is now true and with the reason the
in-memory leg still exists.

**Done.**

## 5. `apps/api/test/run.restart.spec.ts` — the acceptance

The brief's first criterion, executed rather than argued:

1. boot a real `AppModule` against a real Mongo;
2. start a run through `RunsService` and record its id;
3. `app.close()` — the connection with it;
4. boot a **second** app on the same database;
5. read the run back and assert it is live, with its members, its estimate and
   its question; assert a settled run reads as it settled; assert a run whose
   last progress predates the stall window reads `stalled` rather than
   vanishing or reporting `done`.

Step 5's last assertion is the one worth having: it is the difference between
"the row survived" and "the row survived and still tells the truth".

**Done.**

## 6. D4's guard, and the docs the change owes

`RunsService.askQuestion` refuses to reopen a terminal run, matching
`answerQuestion` and `cancel`. Spec §8 and §9 filled in.

**Done.**

---

## What each slice was NOT allowed to do

- **Commit spend.** Spec §2.1. `apps/api` refuses before spend and does not
  charge; the Mac commits through `POST /v1/budgets/commit` with the run id.
  Adding a commit in `start` would charge every run twice.
- **Change a port.** `RunStore`, `QuestionStore` and `RunNotifier` are what the
  memory stores already satisfy and what `RunsService` is written against. A
  durable adapter that needed a wider port would be a redesign wearing this
  brief's name.
- **Add a boot-time recovery pass.** `withCurrentState` already re-derives state
  at read time; a sweep would be a second opinion about run state, which is the
  thing `spec-DOS-run-lifecycle` §4.2 makes structural.

## Gate evidence

Every command below was run at the branch head, forced, with nothing replayed
from cache.

```
$ npx jest --runInBand          # apps/api, real MongoDB 7.0.39 on 127.0.0.1:27017
[mongo] reachable at mongodb://127.0.0.1:27017 — the Mongo store and restart suites will run.
Test Suites: 17 passed, 17 total
Tests:       285 passed, 285 total
```

229 of those existed before; 56 are new — 25 memory-leg contract cases, the same
25 plus 3 outbox cases on the Mongo leg, 2 restart cases and 1 guard.

### The controls, because a green suite that executed nothing is this repo's
### recorded failure mode

```
$ MONGODB_TEST_URI=mongodb://127.0.0.1:29999 npx jest src/persistence/run.stores
[mongo] NOT reachable at mongodb://127.0.0.1:29999 (connect ECONNREFUSED 127.0.0.1:29999).
[mongo] SKIPPING the Mongo run-store and restart suites — the durable adapter was NOT
[mongo] exercised by this run. ...
Tests:       28 skipped, 25 passed, 53 total
```

The skip is in the counts, not only in the prose. Against a real server the same
command reports `53 passed`.

```
# RUN_STORE and QUESTION_STORE rebound to the memory classes inside the Mongo
# branch, then reverted:
  ● an API restart › keeps an in-flight run … across a restart
    > 164 |       expect(raw).not.toBeNull();          # the direct read from MongoDB
  ● an API restart › leaves a committed reservation pointing at a run that still exists
    > 306 |       expect(found).not.toBeNull();
Tests:       2 failed, 2 total
```

The restart test fails when the durable binding is removed, on exactly the two
assertions the feature is about.

One control was wrong before it was right, and it is worth recording. The first
negative control used port 27099 and the probe reported it *reachable* — which
looked like a credulous probe and was a bad control: a Docker container on this
machine publishes a MongoDB on 27099. Re-run against a port nothing is listening
on, the probe refuses correctly.

### Typecheck and lint

```
$ npx tsgo --noEmit     # exit 0
$ npx eslint .          # exit 0
```

Workspace-wide forced results are in the final report.
