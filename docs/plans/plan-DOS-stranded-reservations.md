# plan-DOS-stranded-reservations

**Spec:** `docs/specs/spec-DOS-stranded-reservations.md` · **Tier:** Standard
**Branch:** `feature/DOS-stranded-reservations` · **Worktree:** `.worktrees/DOS-stranded-reservations`
**Surface:** `apps/api` + one line in `packages/contract`. No Swift, no UI, no mock.

Five slices, each committed as it goes green. The order is bottom-up: nothing can
be reconciled until the money can be enumerated, and the route is last because it
is the thinnest part.

---

## Slice 1 — enumerate the money, and release it

The blocker: no store can find rows holding open reservations, and a stranded one
is usually in a past period so `listByFleetForPeriod` cannot reach it at all.

- `apps/api/src/budgets/ports.ts` — `UsageStore.listWithOpenRuns(limit: number): Promise<UsageDoc[]>`
  and `UsageStore.release({ fleetId, provider, periodStart, runId }): Promise<UsageDoc | null>`.
  Limit is a **required argument**, not a defaulted one (CP §6.14 — a caller must
  not be able to omit the bound).
- `apps/api/src/credits/ports.ts` — the same pair on `CreditStore`
  (`release({ fleetId, runId })`), returning `CreditDoc`.
- `budget.memory.stores.ts` / `credit.memory.stores.ts` — `listWithOpenRuns`
  filters `openRuns.length > 0`, clones, slices to the limit; `release` removes
  the entry and decrements `committedCents` by the **stored** amount, leaving
  `settledCents` untouched, returning `null` when nothing was open.
- `budget.mongo.stores.ts` / `credit.mongo.store.ts` — `listWithOpenRuns` is
  `find({ 'openRuns.0': { $exists: true } }, WITHOUT_ID).limit(limit)`; `release`
  is one conditional `findOneAndUpdate` with `openRuns: { $elemMatch: { runId } }`
  in the filter, `$inc: { committedCents: -open.cents }` and
  `$pull: { openRuns: { runId } }` — **no `settledCents` term at all**.
- `budget.schemas.ts` / `credit.schemas.ts` — a partial index per collection:
  `partialFilterExpression: { 'openRuns.0': { $exists: true } }`, so the scan
  touches holding rows rather than the collection.
- `budget.stores.contract.ts` / `credit.store.contract.ts` — contract cases run
  against **both** legs: returns only rows with open runs; respects the limit; a
  row whose last reservation was released stops appearing; a release frees
  `committedCents` and **does not raise `settledCents`**; a second release returns
  `null` and the balance is unchanged.

**Fixture discipline (round-5 lesson).** The fixtures must fail if the filter is
wrong: at least one row with an empty `openRuns` *and* a non-zero `settledCents`,
so a predicate that accidentally keys off "has any money" still fails. A suite
whose fixtures all look alike is a suite that agrees with the bug.

Gate: `pnpm exec turbo run lint typecheck build test --force`, Mongo leg reported
as run-or-skipped explicitly.

## Slice 2 — the labelled reversal

- `apps/api/src/ledger/ports.ts` — `release(input: { fleetId; runId; summary }): Promise<LedgerDoc | null>`.
- `ledger.memory.store.ts` — mirrors `cancel`'s shape: guard `kind === 'run'`,
  guard `state === 'committed'`, then `{ ...existing, state: 'settled', amountCents: 0, charges: [], summary }`.
  `title` and `provenance` untouched.
- `ledger.mongo.store.ts` — one conditional `findOneAndUpdate` with
  `{ fleetId, entryId: runId, kind: 'run', state: 'committed' }` in the filter, so
  it cannot rewrite a settled or cancelled row and returns `null` when it matched
  nothing.
- `ledger.service.ts` — `release` passing through, alongside `settle`/`cancel`.
- `ledger.store.contract.ts` — both legs: releases a committed run row; refuses a
  `settled` row; refuses a `cancelled` row; refuses a `credit-purchase` whose
  `entryId` collides with a run id; the title survives and the summary is replaced;
  a second release returns `null`.

**No contract enum change** — spec §4.1. The Swift mirror
(`dossier-kit/Sources/DossierKit/Ledger.swift:175`) is a `String`-raw-value
`Codable` enum and would throw on an unknown state.

## Slice 3 — the reconciliation service

New module `apps/api/src/reconciliation/`. Reads `RUN_STORE`, `USAGE_STORE`,
`CREDIT_STORE`, `AUDIT_LOG_STORE` (all global from `PersistenceModule`) and
`LedgerService` (imports `LedgerModule`, which exports it).

`reconciliation.types.ts` — the verdict union and the response shape, local to
`apps/api` (spec §4.5).

`reconciliation.service.ts` — `reconcile({ actor, before, apply, limit, now })`:

1. Enumerate usage rows and credit rows holding open reservations, bounded.
2. Flatten to one candidate per `{ fleetId, runId, where, cents }`.
3. Per candidate, in this order, first failure wins and is the verdict:
   - `runs.find(fleetId, runId) !== null` → **`run-exists`**, stop.
   - `ledger.find(fleetId, runId)`: `null` → **`no-ledger-row`**; `kind !== 'run'`
     → **`no-ledger-row`**; `state !== 'committed'` → **`ledger-not-committed`**.
   - `row.at >= before` → **`after-cutoff`**.
   - otherwise **`stranded`**.
4. If `apply === false`, return the verdicts and **write nothing**.
5. For each `stranded` candidate: release the money (`usage.release` or
   `credits.release` — a distinct port method, **not** `settle(0)`, spec §4.3),
   and only if it returned non-null, amend the ledger. `null` →
   **`already-released`**.
6. One audit row per fleet whose money actually moved, `void`-fired with a
   catching logger (CP §6.8), `id: randomUUID()` — never `Math.random`.

A run held in **both** places produces two candidates with the same verdict inputs,
so they release together or not at all (A9). The ledger amendment is attempted once
per run id, not once per candidate.

`reconciliation.controller.ts` — `POST v1/admin/reservations/reconcile`,
`@UseGuards(AdminSignatureGuard)` on the **class** (deny by default), `@Throttle`
harder than the reads since this one moves money.

`dto/reconciliation.dto.ts` — class-validator decorators on every field:
`actor` `@IsString() @IsNotEmpty()`; `before` `@IsInt()` **required, no default**;
`apply` `@IsOptional() @IsBoolean()`; `limit` `@IsOptional() @IsInt() @Min(1) @Max(500)`.

`app.module.ts` — one import line. Expect a one-line additive conflict with
`DOS-api-report-body`; keep both sides.

## Slice 4 — the structural guards

These are the tests that matter most, because the evidence they protect is what
licenses moving money (spec §3.2, A11).

- `RunStore` exposes no delete — asserted structurally, so the test fails the day
  a delete is added.
- No route mints a run from a caller-supplied id — asserted against the runs
  controller/service surface.
- `reconciliation.module.spec.ts` — **boots the DI container** with
  `Test.createTestingModule({ imports: [...] }).compile()` and resolves the
  service and controller. `pnpm gate` is lint/typecheck/build plus unit tests that
  construct classes directly; none of them instantiate a module, and this repo has
  been taken down twice by wiring that every gate passed over.
- `packages/contract/src/admin.ts` — add `'reservations.reconcile'` to
  `ADMIN_AUDIT_ACTIONS` with a doc line saying what it records.

## Slice 5 — acceptance

`reconciliation.service.spec.ts`, against the **memory stores** (BP §15: hermetic,
no Docker), driving the real store implementations rather than mocks — the
idempotence claim is a property of the stores and a mock cannot exhibit it.

One case per acceptance criterion A1–A12. The two that carry the feature:

- **A2** builds a genuinely live run — a real `RunDoc` in `running` state with a
  real reservation committed through `UsageStore.commit` — sweeps, and asserts the
  reservation, the balance and the ledger row are all unchanged. Not inferred from
  the run-exists branch; constructed and checked.
- **A4** runs `reconcile({ apply: true })` twice and asserts the balances after
  the second pass equal the balances after the first, and that the second pass
  reports `already-released` rather than a second release.

Then the full gate, forced, with the `Cached:` line read rather than the task
count, and every Mongo suite reported as run or skipped.

---

## Risks carried

| Risk | Handling |
|---|---|
| A retention sweeper later deletes run records, manufacturing the evidence this releases on | The required cutoff (spec §3.3) bounds the sweep to the pre-persistence past; named as a deferred child for `DOS-retention-sweepers` |
| The `app.module.ts` line conflicts with the sibling | Additive on both sides; keep both |
| Mongo unavailable on 127.0.0.1:27017 (shared with siblings) | Mongo legs skip and are **reported as skipped**, never as passed |
