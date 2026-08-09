# spec-DOS-run-persistence — cloud runs that survive a restart

**Status:** In progress · **Branch** `feature/DOS-run-persistence` · **Base** `ai/monorepo-and-design-contract`
**Brief:** `docs/features-to-triage/DOS-run-persistence.md` · **Priority** P1
**Surfaces:** `apps/api` only. No UI, no contract change, no Swift.

---

## 1. What this is

Three of `apps/api`'s storage tokens are bound to in-memory classes in **every**
configuration, outside the branch that chooses Mongo:

```ts
// persistence.module.ts, in the common providers array
{ provide: RUN_STORE,     useClass: MemoryRunStore },
{ provide: QUESTION_STORE, useClass: MemoryQuestionStore },
{ provide: RUN_NOTIFIER,  useClass: RecordingRunNotifier },
```

Every other store in that file has a Mongo adapter and is bound to it when
`MONGODB_URI` is set. These three have none. This feature writes them.

The ports already exist, already carry the guarantees, and do not change. What
is added is the adapter behind them, a suite that proves the two adapters are
interchangeable, and a restart test that runs against a real MongoDB.

## 2. Why this is the one that loses money

The brief and `persistence.module.ts` both say "a cloud run's progress does not
survive an API restart". That is true and it undersells it. The precise defect
is an **asymmetry**, not a gap:

| Collection | Keyed by | Durable today |
|---|---|---|
| `usage.openRuns[]` | `runId` | **yes** — `MongoUsageStore` |
| `ledger` (`entryId`) | `runId` | **yes** — `MongoLedgerStore` |
| `credits` reservation | `runId` | **yes** — `MongoCreditStore` |
| `runs` | `runId` | **no** — memory, always |

`POST /v1/runs` mints the run id. `POST /v1/budgets/commit` takes that id and
writes a durable reservation on the usage row, a durable ledger entry and, for
an unkeyed provider, a durable draw on the credit balance. `POST /v1/budgets/settle`
is the only thing that releases them, and it is driven by the run reaching a
terminal state.

So an API restart between the two calls leaves **money reserved against a run id
that no longer exists anywhere**. `settle` for it takes the branch that logs
*"found no open commitment"* and does nothing; the reservation sits on
`openRuns` for the rest of the period, permanently reducing the user's remaining
budget for a run that never happened. The ledger row stays `committed` and is
displayed. Nothing sweeps either.

That is the money loss, and it is caused by exactly one thing: the run row is
the only participant in that join that is not durable.

### 2.1 Spend ordering — measured, not assumed

The orchestrator's note is *"committed BEFORE the dispatch it authorises, so a
crash over-counts rather than under-counts."* The ordering as built:

1. `POST /v1/runs` → `RunsService.start` calls `BudgetsService.preflight`, which
   is **advisory and reserves nothing** (its own doc comment says so). It
   refuses with `charged: false` — a literal type in `@dossier/contract`, so a
   refusal claiming a charge would not compile. It then writes the run row and
   returns the id.
2. The executor calls `POST /v1/budgets/commit` with that `runId`. **This** is
   where money moves.
3. The executor dispatches.

**`apps/api` must not commit inside `start`, and this feature does not add one.**
The Mac holds the keys and commits through its own `BudgetGuard`; a second
commit here would charge the same run twice. `spec-DOS-run-lifecycle` §7 puts
cloud execution out of scope for the same reason. Verified by grep: no
non-test caller of `BudgetsService.commit` exists other than the controller
route.

What this feature therefore owes the ordering is narrower and is the whole
point: **the run row must be durable before its id is handed out**, so that
step 2 can never reserve against something that has vanished. `start` already
awaits the upsert before returning; with Mongo behind it that await becomes a
real durable write. A crash then over-counts — a reservation for a run that
exists and can be settled or swept — rather than under-counting into a
reservation nothing can ever release.

## 3. What is not re-derived

| Merged surface | What this feature does with it |
|---|---|
| `apps/api/src/runs/ports.ts` | `RunStore`, `QuestionStore`, `RunNotifier` — unchanged. No method added, no signature widened. |
| `MemoryRunStore` / `MemoryQuestionStore` | The behavioural reference. Where the two could differ, memory is right and Mongo conforms. |
| `MongoUsageStore`, `MongoLedgerStore` | The house pattern: `findOneAndUpdate` + `$set` + `upsert`, `.lean()`, a compound unique index matching the access-control filter. Copied in shape, not in substance. |
| `budget.schemas.ts` / `ledger.schemas.ts` | Index and sub-schema conventions (`_id: false` on subdocuments, `versionKey: false`, unique compound on the read filter). |
| `RunsService.withCurrentState` | State is re-derived at READ time from `lastProgressAt`. Nothing here stores a state that read has to trust — which is why "resumes rather than vanishes" needs no boot-time recovery pass. |

Three things this feature must not do: change a port, commit spend, or invent a
run state.

## 4. Decisions

### D1 — Interchangeable, proven by one suite run twice

The brief: *"The Mongo store passes the same suite the memory store does, run
against a real MongoDB rather than typechecked only."* There is no such suite
today — `runs.service.spec.ts` drives the memory stores through the service and
asserts service behaviour, not store behaviour.

So the suite is written once, parameterised by a factory, and executed against
both. The memory leg is hermetic and always runs. The Mongo leg runs against a
real `mongod`.

The differences a naive Mongo adapter would introduce, each of which the suite
catches:

- **`_id` leaking.** `.lean()` returns `_id`. `RunsService` maps through
  `toRun` / `toQuestion` so it never reaches a client, but a store returning an
  extra field is not the same store. Projected out at every read.
- **Ordering.** `listByFleet` is newest-first on `startedAt`; `open` is
  **oldest-first** on `askedAt`. Getting `open` backwards would answer the wrong
  question first and no service test would notice.
- **Detachment.** Memory `structuredClone`s so a caller cannot mutate the store.
  `.lean()` is naturally detached — asserted rather than assumed.
- **Fleet scoping.** Every method filters on `fleetId` (CP §4 A01). Asserted
  with a second fleet holding the same run id.
- **Idempotent upsert.** Same `{ fleetId, id }` twice is one document.

### D2 — `id` is a Mongoose reserved pathname, and both new schemas use it

CP §6.3 names `id` in the reserved list. `RunDoc.id` and `QuestionDoc.id` are
the run and question ids and cannot be renamed without changing the port.

`deviceSchema` already declares an `id` path and gets away with it. The correct
form, which this feature uses and the device schema does not, is
`{ id: false }` in the schema options — that suppresses Mongoose's default `id`
virtual so the declared path is unambiguous. Recorded as a finding against
`schemas.ts` rather than fixed there (diff scope, CP §5).

### D3 — The notifier becomes an outbox, not a sender

The brief's open question: *"Whether questions and notifications need the same
durability or can be rebuilt from run state."*

**Questions: yes, durably.** A question is not derivable from run state. Its
prompt, ordinal, `deliveredTo` and the answer are the only record that an
interview happened, and `answerQuestion` is idempotent only because it can read
back the answered row.

**Notifications: durably, but as an outbox with no sender.** `RecordingRunNotifier`
records into a process-local array. The transport is `DOS-push-transport` and
does not exist. Two honest options:

- rebuild notices from run state at read time — but a notice is an *event*, and
  "a question was asked at 14:02" is not recoverable from a run whose question
  has since been answered;
- append the intent durably and let the transport drain it.

The second, minimally: one row per notice carrying the port's own `deviceIds`
array verbatim, `sentAt: null`, and nothing this feature invents about delivery.
Fan-out semantics (per-device rows, retry, backoff) belong to the transport, and
guessing them here would be a contract the transport then has to break.

`RecordingRunNotifier` stays and is what runs without `MONGODB_URI`; its `sent`
array is what makes "the question reached the origin device" assertable.

### D4 — A terminal run cannot be reopened by a late question

`RunsService.askQuestion` upserts `{ ...run, state: 'awaitingAnswer' }` with no
terminal-state guard. An executor raising a question on a run that was cancelled
a moment earlier flips `cancelled` → `awaitingAnswer`, and `withCurrentState`
then reports it live.

Its sibling already guards: `answerQuestion` only moves the run when
`run.state === 'awaitingAnswer'`. `cancel` guards on `TERMINAL_RUN_STATES`. So
this is an inconsistency, not a new opinion.

It is fixed here rather than filed because **durability is what makes it
permanent**. In memory a resurrected `done` run dies at the next restart; in
Mongo it stays resurrected, and a settled run reading live is the
"reports a state it is no longer in" shape this whole area exists to prevent.
Three lines and a test.

### D5 — The integration leg skips loudly, never silently

BP §15: *"a default `test` must never accidentally require Docker."* But a suite
that reports green while having exercised nothing is the failure this repo has
already recorded twice (`FULL TURBO`, `Test run with 0 tests`).

So: a Jest `globalSetup` probes the Mongo URI once, before any worker forks, and
publishes the answer on `process.env`. The Mongo describe block reads it
synchronously and is either registered or `describe.skip`ped with the reason
printed. When the flag says available, `beforeAll` still connects and **throws**
on failure — a false-positive flag fails the run rather than skipping quietly.

`MONGODB_TEST_URI` overrides; the default is `mongodb://127.0.0.1:27017`, which
is what `docker-compose.dev.yml` already publishes.

### D6 — No boot-time recovery pass

"Resumes rather than vanishing" needs no sweep, and adding one would be a second
opinion about run state. `withCurrentState` re-derives from `decideRunState`
against the read-time clock on every read, and `TERMINAL_RUN_STATES` are
returned as stored. So after a restart:

- a run that was live and has had progress inside the stall window reads live;
- one that has not reads `stalled`, with the stated reason — honest, and the
  outcome the macOS mock draws (`no forward progress for 15m — marked stalled`);
- a settled run reads exactly as it settled.

None of those is a vanish, and all three are asserted against a real restart.

## 5. Slices

1. **Schemas** — `apps/api/src/persistence/run.schemas.ts`: `runSchema`,
   `questionSchema`, `runNoticeSchema`, their sub-schemas and indexes.
2. **Stores** — `apps/api/src/persistence/run.mongo.stores.ts`:
   `MongoRunStore`, `MongoQuestionStore`, `MongoRunNotifier`.
3. **The conformance suite** — `run.stores.contract.ts` (the shared cases) plus
   `run.stores.spec.ts` (memory leg, hermetic) and
   `run.stores.mongo.spec.ts` (Mongo leg, real `mongod`).
4. **Wiring** — `persistence.module.ts`: the three tokens move into the two
   branches, the models register, and the comment that says runs are in memory
   in every configuration is replaced by what is now true.
5. **The restart acceptance** — `run.restart.spec.ts`: a real Nest app on a real
   Mongo, a run started, the app closed, a **second** app booted on the same
   database, and the run read back live with its members intact.
6. **D4's guard** and the docs the change owes (`.env.example` is already
   correct; `persistence.module.ts`'s comment is not).

## 6. Out of scope, and why

- **Committing spend in `apps/api`.** §2.1. The Mac commits; a second commit
  double-charges.
- **A sweep for orphaned `openRuns` reservations.** Real, and named in §9 —
  this feature removes the cause going forward and does not clean up what a
  previous restart already stranded. That is a budgets-side job.
- **Optimistic concurrency on `RunStore.upsert`.** The port is whole-document
  read-modify-write and both stores share the lost-update window; Mongo widens
  it from microseconds to a network round trip. Adding a revision would change
  the port and every caller, and the brief is explicit that the ports carry the
  guarantees already. Filed in §9.
- **Redis.** Nothing here is a counter or a lock.
- **`packages/mcp`.** Off limits, untouched, 0 diff lines.

## 7. Progress

**Status: In review.** All six slices delivered. Plan:
`docs/plans/plan-DOS-run-persistence.md`.

### Gate evidence

Recorded in the plan with the real command output, every run forced.

## 8. Defects found while building this

Filled in as they are found.

## 9. Deferred, with reasons

Filled in at completion.
