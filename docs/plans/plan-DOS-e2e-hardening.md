# plan-DOS-e2e-hardening — the paths that are typechecked but never run

**Spec:** `docs/specs/spec-DOS-e2e-hardening.md` · **Branch** `worktree-wf_0b55863f-43d-3`

Six slices, ordered by the value of what they close and by what each needs from
the one before. Slice 1 is the bulk and carries the money; slice 6 is what makes
slice 1 true anywhere but this laptop.

**Commit at the end of every slice, green.** This fleet has lost 43 minutes to a
runner that died before committing and lost nothing to one that committed as it
went.

**No fan-out.** The stage-level `Workflow`/`Task` tools are not available to this
runner, so the slices run sequentially in-session. Recorded because the parent
skill assumes a fan-out is available and the absence changes the shape, not the
scope.

---

## Slice 1 — the Mongo adapters, against a real `mongod`

The largest hole. Thirteen adapters across eight families, none of which has
executed a statement.

| Family | Contract file | Adapters under test |
|---|---|---|
| admin | `admin.stores.contract.ts` | `Mongo/MemorySuspensionStore`, `Mongo/MemoryAuditLogStore` |
| budget | `budget.stores.contract.ts` | `Mongo/MemoryBudgetStore`, `Mongo/MemoryUsageStore` |
| billing | `billing.stores.contract.ts` | `Mongo/MemoryEntitlementStore`, `Mongo/MemoryFleetLinkStore` |
| credit | `credit.store.contract.ts` | `Mongo/MemoryCreditStore` |
| ledger | `ledger.store.contract.ts` | `Mongo/MemoryLedgerStore` |
| sync | `sync.store.contract.ts` | `Mongo/MemorySyncStore` |
| vault | `vault.store.contract.ts` | `Mongo/MemoryVaultStore` |
| pairing | `pairing.stores.contract.ts` | `Mongo/MemoryPairingCodeStore`, `Mongo/MemoryDeviceStore` |

**Shape, per family — three files, copying the shape `DOS-run-persistence`
established** and which is the only reason its adapter is correct:

1. `<family>.stores.contract.ts` — the cases, exported as
   `describe<Family>StoreContract(label, harness)`. Never imports mongoose.
2. `<family>.stores.spec.ts` — the memory leg. Hermetic, always runs.
3. `<family>.stores.mongo.spec.ts` — the Mongo leg, `describeMongo` + a harness.

**What each contract asserts** — the port's own stated guarantees, not coverage
for its own sake. Every case below exists because a plausible adapter gets it
wrong, which is the bar `run.stores.contract.ts` set:

- **Detachment on the way out.** No `_id`, no `__v`. *Already measured failing on
  `MongoSyncStore`* (spec §2) and expected to fail on most of the eight.
- **Detachment on the way in.** Mongoose casts a `$set` update in place; a store
  that hands the caller's object to `$set` mutates it. `run.mongo.stores.ts`
  clones first and says why; its siblings do not.
- **Upsert is idempotent on its identity** — the same subject/fleet/provider
  twice is one row, not two.
- **Deletes delete.** `SuspensionStore.reinstate` and `VaultStore.remove` are
  documented as removing a row rather than flagging one; a flag is what silently
  refuses a reinstated customer.
- **Ordering is the documented one**, per port. Newest-first where the port says
  newest-first.
- **Scope filters are applied by the store**, not trusted from the caller —
  `fleetId` on every read (CP §4 A01).
- **Atomic increments are atomic** where the port says so (`UsageStore.commit`,
  `VaultStore.recordRelease`), asserted by racing concurrent calls and checking
  the total, which is the only assertion that can tell `$inc` from read-modify-write.

**Harness.** `mongo.test-harness.ts` today builds exactly the three run models.
Generalise it: keep `openMongoHarness` working unchanged for the existing caller,
and add `openModelHarness(dbName, {name, schema}[])` returning the models plus
`clear`/`close`. Additive — `run.stores.mongo.spec.ts` is not edited.

**Fixes are in scope and expected.** Where a contract fails, correct the Mongo
adapter to match its memory twin; the memory twin is what every service test in
this app already encodes. Expect: `_id` projections, `detach` before `$set`, and
`returnDocument: 'after'` for the deprecated `new: true`.

## Slice 2 — the admin → api hop, over a real socket

`apps/admin/lib/api-admin.ts` is `import 'server-only'` and unit-tested against a
stubbed `fetch`. `apps/api`'s guard is unit-tested against a synthetic request.
Neither has met the other.

`apps/api/test/admin-hop.e2e-spec.ts`: boot the real Nest app on an ephemeral
port, point `ADMIN_API_URL`/`ADMIN_API_SECRET` at it, and drive
`fetchSubjectView` → `suspendSubject` → `fetchAuditFeed` → `reinstateSubject`
through the console's own module. Asserts the round trip, plus a wrong-secret
call landing 401 — the negative that proves the positive was not a bypass.

Lives in `apps/api` because that is where the app boots; imports the admin
client by relative path, which is what makes it the real hop rather than a
re-implementation of it.

## Slice 3 — the 200 render of a published report

Split, per spec §3, because half of it needs no credential and half cannot run
without one.

- `apps/web/lib/reports/page-render.test.ts` — always runs. A published report
  row, a stubbed artifact fetch, and assertions on **200**, the CSP header, the
  cache-control string, and the prose actually appearing in the markup. Stubs
  only the module boundary the token gates; it changes no production code and
  weakens no guard.
- `apps/web/lib/reports/blob-roundtrip.test.ts` — `describeBlob`, gated on
  `BLOB_READ_WRITE_TOKEN`. `put` → `verifyBlob` → `fetchArtifactText`, asserting
  the bytes survive. Skips with a printed reason.

## Slice 4 — Resend delivery

`apps/web/lib/email.ts` and the admin sign-in code. `describeResend`, gated on
`RESEND_API_KEY` **and** an explicit `RESEND_TEST_TO` address, so a key alone
cannot cause a test run to send mail to a real person. Skips with a printed
reason.

## Slice 5 — Playwright for `apps/admin`

`apps/web` has a harness; `apps/admin` has none. Mirror it: `playwright.config.ts`
with a `webServer` building and starting the console, `e2e/console.spec.ts`
covering the sign-in gate (the unauthenticated redirect — the one flow that needs
no upstream), plus the console's own `/api/health`. Asserts against the console
`DOS-admin` shipped; designs nothing.

## Slice 6 — CI for the apps

Answers the brief's open question in the affirmative.
`.github/workflows/apps.yml`:

- `services: mongo:7` on 27017, so the store suites **run** rather than skip.
- `pnpm install --frozen-lockfile`, then the gate **with `--force`**, and the
  `Cached:` line asserted to read `0 cached` — this repo's own recorded failure.
- `pnpm --filter api test` and `--filter web test` with `MONGODB_TEST_URI` set.
- The two gated legs receive their secrets from repository secrets when present;
  absent, they skip and the log says so.
- Scoped with `paths:` so it does not fire on `packages/mcp`, which has its own
  release-only pipeline by design and which this fleet may not modify.

## Verification

- `pnpm gate --force` with `0 cached` confirmed on the `Cached:` line.
- `pnpm --filter api test` and `--filter web test`, with the `[mongo] reachable`
  line present in the output — a run showing `NOT reachable` proves nothing about
  slice 1.
- `git diff --stat ai/monorepo-and-design-contract -- packages/mcp` reads empty.
