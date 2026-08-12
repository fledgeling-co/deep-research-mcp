# plan-DOS-vault-history

**Spec:** `docs/specs/spec-DOS-vault-history.md` · **Tier:** Standard
**Branch:** `feature/DOS-vault-history` · **Worktree:** `.worktrees/DOS-vault-history`

Six slices, each committed green. The order is bottom-up: the vocabulary, then
the store, then the producer, then the reader, then the page, then the wiring
proof. Every slice after the first is independently revertible.

`codex: opted out (ORCHESTRATOR.md) -> claude` — plan review in-family.

---

## Slice 1 — the vocabulary

`packages/contract/src/vault-history.ts` (new), one export line in `index.ts`,
one enum member in `admin.ts`.

```ts
export const VAULT_RELEASE_OUTCOMES = ['released', 'absent', 'revoked', 'unopenable'] as const;
export const MAX_VAULT_EXECUTOR = 120;
export const MAX_VAULT_HISTORY_RETURNED = 50;

vaultReleaseEventSchema  = { id, at, provider, executor, outcome }.strict()   // the admin wire row
vaultReleaseHistorySchema = { provider, events, firstAt, lastAt, released, refused, readAt }.strict()
```

The three refusal outcomes are **the same three strings** `release` already
returns as its `reason`, plus `released`. Written as one array the service maps
onto rather than a second closed set that can drift from the first.

`ADMIN_AUDIT_ACTIONS` gains `'vault.history'`. Verified additive: no Swift
mirror, no exhaustive switch in `apps/admin`, and `admin.schemas.ts` derives its
Mongo enum from the constant.

**Tests:** the outcome set covers every `release` refusal reason; `.strict()`
rejects a `fleetId` or `runId` field; `MAX_VAULT_EXECUTOR` is enforced;
`ADMIN_AUDIT_ACTIONS` contains the new member.

## Slice 2 — the store

`apps/api/src/vault/vault-release-log.ports.ts` (new) — the token, the
`VaultReleaseRecord` type, the two-method interface.

`vault-release-log.memory.store.ts`, `vault-release-log.mongo.store.ts`,
`vault-release-log.schemas.ts`, and a shared `…store.contract.ts` run against
both by `…store.spec.ts` and `…store.mongo.spec.ts` — the pattern
`vault.store.contract.ts` already establishes.

Schema: `{ id, at, fleetId, provider, runId, executor, outcome }`,
`collection: 'vault_release_log'`, index `{ fleetId: 1, provider: 1, at: -1 }`,
**no unique index and no TTL**. `outcome` is a Mongo `enum` derived from the
contract constant (CP §6.3).

**Tests (the contract, both stores):** rows come back newest first; `forKey`
never returns another fleet's or another provider's rows; the limit bounds the
read; an empty key returns `[]` rather than throwing; **the port exposes no
mutation method** — asserted by reflecting over the store's own keys, so adding
one later fails here.

## Slice 3 — the producer

`vault.service.ts`: `release` gains a required `executor` and a private
`note(...)` that void-fires the append with a `.catch` that logs. `note` is
called on all four return paths, before the return.

`vault.module.ts` gains nothing — the store is provided globally by
`PersistenceModule`, like `VAULT_STORE`.

`persistence.module.ts`: one binding in each of the Mongo and memory branches,
one `MongooseModule.forFeature` entry, one export-list entry. Four one-line
additions, matching `VAULT_STORE`'s own four.

**Tests (`vault.service.spec.ts`):** a row per outcome, four cases; the row
carries the executor and the run; **a throwing log still returns the key**, with
a negative control asserting a working log records — without which every case
passes against a service that never writes; the log write happens even when the
release is refused, which the counter path does not do.

## Slice 4 — the reader

`apps/api/src/admin/vault-history.controller.ts` (new file — the
`DeliveryHealthController` precedent: shares the guard and the module, has no
conflict surface). `VaultHistoryService` + `VaultHistoryController`, `POST
v1/admin/vault-history`, `AdminSignatureGuard`, throttled.

DTO: `subject` (kind + id), `provider`, `actor`. An explicit mapper
`toEvent(record)` — written literally, for the reason `toEntry` is: a
rest-destructure would ship `fleetId` and `runId` the day someone adds a field.

The audit fire is a ~12-line private method duplicating `AdminService`'s, with a
comment naming why it is not shared (keeping `admin.service.ts` off the merge
surface). Filed as a deferred extraction in the spec rather than left unexplained.

**Tests:** the A12 shape — seed a distinctive `fleetId` and `runId`, serialise
the whole response, assert neither appears, and assert non-vacuously that the
response does carry events and the log's own id; an audit row is written naming
the actor, the subject and `vault.history`; a throwing audit store does not fail
the read; the provider scopes the rows.

## Slice 5 — the page

`apps/admin/app/subject/[kind]/[id]/vault/[provider]/page.tsx` (new),
`fetchVaultHistory` in `lib/api-admin.ts`, and one link per provider row on the
subject page.

Leads with the two facts the page exists for: **when it started** and **what has
been reading it**. Then the rows. Refusals are chips, not fills. The empty state
is the sentence "this key has never been read", because that is an answer.

Reuses `console.module.css` as-is; a new class only if one is genuinely missing.

## Slice 6 — the wiring proof

`app.module.spec.ts` gains an assertion that the new controller and store
resolve from the real container. Nest DI has bitten this repo twice and no gate
instantiates a module — lint, typecheck and build all pass over a container that
cannot boot.

`app.module.ts` is **not** edited: `AdminModule` is already registered, so the
new controller arrives with it. The known additive conflict surface is avoided.

---

## Risks

- **`persistence.module.ts` is a live shared surface** (`DOS-run-store-concurrency`
  was in flight this round). Every edit here is one line and additive.
- **`release`'s signature changes.** Cheap only because it has no production
  caller — verified on base, and the fact that makes the whole item worth doing
  now. Nine call sites, all in one spec file.
- **Mongo suites are load-sensitive.** The machine is at load ~150; a red
  `*.mongo.spec.ts` is contention until proved otherwise by a quiet re-run.
  Never raise a timeout to green it.

## Out of scope

Alerting, a cross-tenant feed, a run-lookup escalation path, and a production
caller. All in the spec's deferred table with reasons.
