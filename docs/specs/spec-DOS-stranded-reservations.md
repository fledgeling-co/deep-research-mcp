# spec-DOS-stranded-reservations — releasing money held against runs that never ran

**Status:** Triaged · **Brief:** `docs/features-to-triage/DOS-stranded-reservations.md`
**Surface:** `apps/api` only. No UI, no mock, no Swift. · **Priority:** P1
**Branch:** `feature/DOS-stranded-reservations` · **Base:** `ai/monorepo-and-design-contract`
**Deferred by:** `DOS-run-persistence` §9, second bullet

---

## 1. What this is

A stranded reservation is a hold against a budget or a credit balance for a run
that no longer exists. It makes somebody's remaining budget permanently smaller
than the truth, for a run they were never charged for.

`DOS-run-persistence` removed the cause and deliberately left the damage. This
feature reconciles the damage — and **the safety argument is the feature, not the
sweep.** Releasing a reservation for a run that is merely quiet is worse than
leaving it held: that releases money against a run that may still land. So this
spec spends most of its length on what counts as evidence that a run never ran
and can never land, and the code releases only on that.

## 2. The premise, verified rather than assumed

The brief asserts that previous restarts stranded reservations. That is checkable
from the tree and it checks out:

| Store | Durable adapter arrived in |
|---|---|
| `budget.mongo.stores.ts` (usage, where `openRuns[]` lives) | `947dc77` — `DOS-keys-budgets` |
| `credit.mongo.store.ts` (the balance, where `openRuns[]` lives) | `6bcf803` — `DOS-credits` |
| `ledger.mongo.store.ts` | `DOS-ledger` |
| **`run.mongo.stores.ts`** | **`7edd9bc` — `DOS-run-persistence`, "The durable adapter the three run ports never had"** |

So in any deployment with `MONGODB_URI` set, the money was durable while the run
record was in memory. An API restart destroyed the run and left the hold. That
asymmetry is the stranding mechanism, and **"a reservation whose run record is
absent" is its exact fingerprint** rather than a heuristic for it.

In a deployment with no `MONGODB_URI` every store is in memory and a restart
loses the reservation too, so nothing is stranded and nothing is swept. There is
no mixed configuration: `PersistenceModule.forRoot()` binds every store from the
one `mongoUri` check.

## 3. The evidence, which is the feature

A reservation may be released only when **all** of the following hold. Each is a
separate verdict in the response, so an operator can see which test a reservation
failed rather than being told only that it was skipped.

### 3.1 The run record is absent from the durable `RunStore`

The ordering makes this decisive. `RunsService.start` mints the id server-side
(`run_${cryptoId()}`, from `crypto.randomUUID`) and **durably upserts the record
before returning it**, so a caller cannot learn a run id until its record is
stored. A reservation naming `R` therefore implies `R` was minted and stored. If
`R` has no record now, the record was lost — and the only thing that lost records
was the pre-persistence restart.

### 3.2 Nothing can bring the record back

Three properties, and this spec asserts each with a test rather than trusting it,
because each is exactly the kind of fact a later feature can quietly revoke:

- **`RunStore` has no delete.** Its port is `listByFleet` / `find` / `upsert`. No
  code path removes a run record.
- **`POST /v1/admin/fleet/detach` does not touch runs.** It reconciles the link
  row, nothing else.
- **No route accepts a client-supplied run id for creation.** `POST /v1/runs`
  mints it; `POST /v1/budgets/commit` accepts a `runId` but only ever *spends*
  against it, and creates no run.

A test fails the day `RunStore` gains a delete method, and a test fails the day a
route mints a run from a caller-supplied id. Those two tests are the guard this
feature needs most — everything else here is arithmetic.

### 3.3 An operator-supplied cutoff, never a default

The route **requires** `before` (epoch ms) and there is no default. Only
reservations whose ledger row predates it are eligible.

Two things this buys. Everything after run persistence landed has a durable run
record by construction, so a missing record *after* that date is an anomaly to
investigate rather than money to release — the cutoff is what stops this sweep
quietly becoming the thing that hides a new bug. And it decouples the feature
from `DOS-retention-sweepers` (queued this round): **if a retention sweeper ever
deletes run records, "record absent" stops meaning "never existed"**, and an
operator-set cutoff in the pre-persistence past is unaffected by it.

> **Named for `DOS-retention-sweepers`:** a retention sweep must not delete a run
> record while any reservation still names it, or it manufactures exactly the
> evidence this feature releases money on. If run retention ships, it either
> excludes runs with open reservations or this route grows a second test.

### 3.4 The ledger row is the only age oracle

`openRuns[]` entries are `{ runId, cents }` — **no timestamp**. The reservation
cannot date itself. The ledger row can: `LedgerDoc.at`, keyed `entryId === runId`,
written by `LedgerService.record` inside the same commit that took the money.

So the ledger row is read for two purposes: the age against the cutoff, and the
state.

**A reservation with no ledger row is reported and never released.** It fails the
cutoff test for want of a date, and — more to the point — money held with no row
saying what it bought is precisely the unlabelled charge `DOS-ledger` exists to
abolish. Releasing it silently would delete the evidence of a second, unrelated
defect. It gets its own verdict so it lands in front of a human.

A row whose state is not `committed` is also left alone. A `cancelled` row means
the run stopped and the commitment stands by design (`DOS-keys-budgets` §6); a
`settled` row means the money already reconciled and the open entry is a
different inconsistency. Neither is this feature's judgement.

### 3.5 A run record that exists is never touched, whatever its state

Including a terminal one. A `failed` run holding an open reservation is a real
question — the estimate was committed and never settled — but the answer is
governed by *"never refunds a committed estimate on failure"*, which is a
different rule from this one. Deferred as a child (§8), not decided here.

This is also what makes the live-run guarantee cheap: a live run has a record, so
it fails the very first test. §7 asserts it directly anyway.

## 4. Decisions

### 4.1 The ledger records the reversal without a new state

`LEDGER_RUN_STATES` is `['committed', 'settled', 'cancelled']` and the contract
says *"A run is never `refunded`: a committed estimate is not given back."* That
rule is about runs that **ran**. A run that never existed did no work, spent no
tokens and produced no report; releasing its hold is not a refund, and reading
the rule as forbidding it is the round-6 trap of encoding the defect as an
invariant.

**No enum case is added, and the reason is concrete rather than cautious.**
`packages/dossier-kit/Sources/DossierKit/Ledger.swift:175` mirrors these as
`String`-raw-value `Codable` Swift enums. A Swift `String` enum **throws on
decoding an unknown raw value**, so a fourth server-side state would make every
shipped Mac fail to decode the whole ledger page — not degrade one row, fail the
response. That is a guaranteed break, not a risk.

Instead the existing row is amended, following `LedgerStore.cancel`'s established
shape (replace state and summary in one conditional update):

| Field | After a release |
|---|---|
| `state` | `settled` — reconciled to actuals, and the actuals are zero because nothing ran |
| `amountCents` | `0` |
| `charges` | `[]` |
| `summary` | **replaced**, and states the reversal in words |
| `title`, `provenance` | **untouched** — the label survives |

The row stays, labelled, and the period total drops by the estimate, so the
ledger and the budget position keep telling one story. `title` surviving is what
satisfies the brief's rule that a reversal cannot be unlabelled.

### 4.2 Idempotence is anchored on the money store, not on a read

`UsageStore.release` and `CreditStore.release` do the removal inside a conditional
update (`$elemMatch` on the run id in the filter) and return `null` when no open
reservation names the run. **Releasing twice therefore cannot credit twice**, and
that is a property of the store rather than of the sweeper's care.

The order is money first, ledger second — the same order `BudgetsService.settle`
already uses. The ledger amendment runs only when the money actually moved, so a
second sweep amends nothing either.

### 4.3 A release is its own store method, not `settle(0)`

The first draft of this spec reused `settle(actualCents: 0)` — the arithmetic is
identical (`committedCents -= open.cents`, `settledCents += 0`, the entry pulled)
and it is already contract-tested against a real `mongod`. **Reading the ports
changed the decision.** Both `UsageStore.settle` and `CreditStore.settle` carry a
deliberate sentence:

> "Never refunds on failure… so **a settle of zero is a settle of zero, not a
> release**."

That is a previous feature stating, on purpose, that the thing I was about to do
is not what this method means. Reusing it would have made a documented money
primitive mean two opposite things depending on the caller, and left the next
reader with contradictory intent in the one place where ambiguity is expensive.

So a distinct port method on each store:

```ts
// budgets/ports.ts
release(input: { fleetId; provider; periodStart; runId }): Promise<UsageDoc | null>;
// credits/ports.ts
release(input: { fleetId; runId }): Promise<CreditDoc | null>;
```

It removes the entry and decrements `committedCents` by the amount **stored on the
row**, and **does not touch `settledCents`** — which is the arithmetic difference
that makes it honest: nothing was spent, so nothing settles. A release is
therefore never counted by a future query that sums settled money, which
`settle(0)` would have made possible.

Idempotence comes from the same mechanism `settle` uses: the removal lives inside
a conditional update (`$elemMatch` on the run id in the filter), so releasing
twice cannot credit twice, and the second call returns `null`.

### 4.4 The trigger is an admin route, dry-run by default

The admin trust domain already exists and fits: `AdminSignatureGuard` (HMAC over
raw request bytes), every route a POST including the reads, per-route throttles,
and an audit log. A money reconciliation is exactly the privileged, occasional,
human-initiated operation that domain is for, and the alternative — a scheduled
background sweep — is the thing the brief warns against, because a sweeper that
runs on its own is a sweeper that races a live run at 3am with nobody reading.

`apply` defaults to **false**. The default call changes nothing and returns the
evidence for every reservation it examined. Releasing is an explicit second call.

### 4.5 The response shape stays in `apps/api`

No client renders it. There is no reconciliation screen in the mocks and
inventing one would exceed the brief; the caller is a signed script or a person.
So the verdict types are declared in the reconciliation module rather than in
`@dossier/contract`, keeping this feature's shared-surface churn to one line
(§6).

## 5. What is built

### 5.1 Enumerating the money — the real work

Neither store can currently find rows holding open reservations.
`UsageStore.listByFleetForPeriod` needs the period starts up front and a stranded
reservation is usually in a **past** period, so it cannot be reached at all.

Two new port methods, both **bounded** — an unbounded scan on a money collection
is the hot-path shape CP §6.14 names, and the limit is a required argument rather
than a default so a caller cannot omit it:

```ts
// budgets/ports.ts
listWithOpenRuns(limit: number): Promise<UsageDoc[]>;
// credits/ports.ts
listWithOpenRuns(limit: number): Promise<CreditDoc[]>;
```

Mongo filters on `'openRuns.0': { $exists: true }` — only rows actually holding
money — backed by a partial index on each collection so the scan touches the
holding rows rather than the collection.

### 5.2 The ledger amendment

```ts
// ledger/ports.ts
release(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null>;
```

Conditional on `kind: 'run'` **and** `state: 'committed'`, so it cannot rewrite a
settled or cancelled row, and returns `null` when it matched nothing.

### 5.3 The route

```
POST /v1/admin/reservations/reconcile
{ actor, before, apply?, limit? }  →  { examined, released, releasedCents, reservations[] }
```

Each element of `reservations[]` carries the fleet, the run id, where the money is
held, the cents, a verdict, and the sentence of evidence behind it.

Verdicts: `stranded` (the only releasable one), `released`, `run-exists`,
`no-ledger-row`, `ledger-not-committed`, `after-cutoff`, `already-released`.

### 5.4 Files this feature owns

| File | Change |
|---|---|
| `apps/api/src/reconciliation/reconciliation.module.ts` | new |
| `apps/api/src/reconciliation/reconciliation.service.ts` | new |
| `apps/api/src/reconciliation/reconciliation.controller.ts` | new |
| `apps/api/src/reconciliation/reconciliation.types.ts` | new — verdicts and the response shape |
| `apps/api/src/reconciliation/dto/reconciliation.dto.ts` | new |
| `apps/api/src/reconciliation/reconciliation.service.spec.ts` | new |
| `apps/api/src/reconciliation/reconciliation.module.spec.ts` | new — boots the DI container (§7, N1) |
| `apps/api/src/budgets/ports.ts` · `apps/api/src/credits/ports.ts` | one method each |
| `apps/api/src/ledger/ports.ts` · `ledger.service.ts` | `release` |
| `apps/api/src/persistence/budget.{memory,mongo}.stores.ts` · `budget.schemas.ts` | the query + its index |
| `apps/api/src/persistence/credit.{memory,mongo}.store{s,}.ts` · `credit.schemas.ts` | the query + its index |
| `apps/api/src/persistence/ledger.{memory,mongo}.store.ts` | `release` |
| `apps/api/src/persistence/{budget,credit,ledger}.store*.contract.ts` | contract cases for both legs |
| `apps/api/src/app.module.ts` | one import line |

## 6. Shared surfaces, declared

- **`packages/contract/src/admin.ts`** — one string added to `ADMIN_AUDIT_ACTIONS`
  (`'reservations.reconcile'`), so a release can be audited under CP §6.8. Checked
  before deciding: the enum has **no Swift mirror and no `apps/admin` consumer**,
  so this is additive with no exhaustive switch to break. Nothing else in the
  contract changes.
- **`apps/api/src/app.module.ts`** — one import line. `DOS-api-report-body` is
  adding a module to `apps/api` in this same wave and will add its own line to the
  same array. That is a predictable one-line conflict; both sides are additive and
  the resolution is to keep both.

Everything else this feature touches is a file no other round-7 item names.

## 7. Acceptance criteria

- **A1** A reservation whose run record is absent, whose ledger row is
  `committed` and predates the cutoff, is released — in **both** places it is
  held, and the ledger row is amended to a zero amount with a summary stating the
  reversal and its title intact.
- **A2** A reservation for a **live** run is untouched. Asserted with a real
  running run holding a real reservation, swept, and shown unchanged — not
  inferred from A3.
- **A3** A reservation for a run whose record exists in **any** state — running,
  done, failed, cancelled, stalled — is untouched.
- **A4** Running the sweep twice releases the money once. The second pass reports
  `already-released` and the balances are identical to after the first.
- **A5** A reservation whose ledger row is **newer than the cutoff** is reported
  and not released.
- **A6** A reservation with **no ledger row** is reported and not released.
- **A7** A reservation whose ledger row is `settled` or `cancelled` is reported
  and not released.
- **A8** `apply: false` (the default) changes nothing: every balance, every
  `openRuns[]` and every ledger row is byte-identical afterwards.
- **A9** Both halves of a run held in two places move together — a run holding a
  usage reservation *and* a credit reservation releases both or neither.
- **A10** The route is unreachable without a valid admin signature, and an
  `apply` that releases writes an audit row per fleet whose money moved; an audit
  failure does not fail the operation (CP §6.8).
- **A11** The guards of §3.2 hold: a test fails if `RunStore` gains a delete, and
  a test fails if a route mints a run from a caller-supplied id.
- **A12** The DI container boots with the new module registered.

## 8. Deferred children

| # | Item | Why not here |
|---|---|---|
| 1 | **A terminal run holding an open reservation** | Real, and a different judgement — governed by "never refunds a committed estimate on failure". Wants its own decision about whether an unsettled failed run should be *settled at the estimate* rather than released. |
| 2 | **A reservation with no ledger row** | This feature reports it and stops. Money with no row saying what it bought is a second defect, and its remedy is to find out how it happened, not to release it. |
| 3 | **A cross-fleet operator view** | The route is bounded by `limit`; an operator with more holding rows than the ceiling pages by re-running. A proper cursor is more machinery than the one-time reconciliation this is. |
| 4 | **Run retention and open reservations** | `DOS-retention-sweepers` must not delete a run record that still holds a reservation (§3.3). Named here so its runner sees it. |
| 5 | **A late label upgrade can overwrite a released summary** | `LedgerStore.setLabel` protects a `cancelled` row's summary from a late generated one, and a released row is `settled`, so it has no such protection. Unreachable in practice — a label upgrade is produced by an executor for a live run, and a released run has no executor — and closing it properly needs a way to tell a released row from a genuinely free one, which is the enum change §4.1 rules out. Recorded rather than built. |

---

## 9. Delivered

**Status: in review.** Seven commits on `feature/DOS-stranded-reservations`, based
on `ai/monorepo-and-design-contract` at `9ced1aa`. Not merged.

| AC | Where it is proved |
|---|---|
| A1 both places, label survives | `releases a stranded reservation and amends its row, keeping the label` |
| A2 a live run is untouched | `leaves a live run's reservation completely untouched` — a real `running` record holding a real reservation, swept with `apply: true` |
| A3 any state | `never releases a reservation whose run exists and is %s`, over all six run states |
| A4 twice credits once | `releases once however many times the sweep runs` · `reports already-released when the money moves between the verdict and the release` |
| A5 the cutoff | `reports but does not release a charge dated after the cutoff` |
| A6 no ledger row | `reports but does not release a reservation with no ledger row` |
| A7 settled or cancelled | two cases, one each |
| A8 the dry run changes nothing | `changes nothing at all when apply is false` — usage row, ledger row and audit log all compared |
| A9 both halves together | `releases both halves of a run held in two places` · `gives both halves of one run the same verdict` |
| A10 signed, audited, and audit-failure-tolerant | `protects the reconciliation route with the admin signature guard` · `audits a release per fleet whose money moved` · `releases the money even when the audit write fails` |
| A11 the structural guards | `evidence.guards.spec.ts` — no delete on the port or either adapter, and every run id minted server-side |
| A12 the container boots | `reconciliation.module.spec.ts` — the real `AppModule`, mapping `/v1/admin/reservations/reconcile` |

### The guards were mutation-checked rather than assumed

A suite that passes first time has not yet earned the claim that it would fail,
and round 5 paid for that lesson on this exact subsystem. Each guard was disabled
in turn and the suite re-run:

| Guard removed | Cases that failed |
|---|---|
| the run-exists check | **8** |
| the ledger-state check | **2** |
| the cutoff check | **1** |
| the dry-run early return | **1** |
| `@UseGuards(AdminSignatureGuard)` | **1** |
| adding `remove()` to the `RunStore` port | **1** |

### Two decisions the code changed

1. **`release` is a separate store method, not `settle(0)`** (§4.3). The spec
   originally reused `settle`; reading the ports found both of them already
   saying, deliberately, *"a settle of zero is a settle of zero, not a release"*.
2. **No `@nestjs/testing`.** The DI boot test uses `NestFactory.create(AppModule)`,
   the pattern `app.module.spec.ts` established to avoid touching `pnpm-lock.yaml`
   while sibling branches are in flight. Booting the real application is the
   stronger check anyway.

### Gate evidence

| Surface | Result |
|---|---|
| JS workspace, forced | `Tasks: 24 successful, 24 total` · **`Cached: 0 cached, 24 total`** · exit 0 |
| `apps/api` | **1,074** tests, 54 suites — Mongo **reachable and run**, not skipped |
| `@dossier/contract` | **635** |
| `apps/web` | **371** passed, 7 skipped (`blob-roundtrip`, `resend-delivery` — pre-existing external-service skips) |
| `dossier-app-mcp` | **241** passed, 1 skipped (`pack.test.ts`) |
| `apps/admin` | **51** |
| `packages/mcp` | **0 diff lines** |
| `pnpm-lock.yaml`, `design/`, Swift, `ORCHESTRATOR.md`, `LEDGER.md` | **0 diff lines** |

`codex: opted out (ORCHESTRATOR.md) -> claude` at all three out-of-family gates.
