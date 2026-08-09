# spec-DOS-e2e-hardening — the paths that are typechecked but never run

**Status:** In Review · **Branch** `worktree-wf_0b55863f-43d-3` · **Base** `ai/monorepo-and-design-contract`
**Brief:** `docs/features-to-triage/DOS-e2e-hardening.md` · **Priority** P2
**Surfaces:** `apps/api`, `apps/web`, `apps/admin`, `.github/workflows`. No UI change, no contract change, no Swift, no `packages/mcp`.

---

## 1. What this is

A coverage feature, not a product feature. Nothing a user can see changes. What
changes is how much a green suite is worth.

Three runners — `DOS-admin`, `DOS-reports`, `DOS-cloud-sync` — each closed with a
"what could not be verified here" section rather than a claim. Those sections
name five holes. This item closes the ones that can be closed from this machine
and wires the rest to a secret, so that a hole becomes a *skip that says so*
instead of a silence.

The load-bearing sentence in the brief is *"a green suite means less than it
looks like it means."* Everything below is in service of making the suite's
green mean what a reader assumes it means.

## 2. The finding that justifies the whole item

Not a hypothesis. Measured on this branch, on 2026-08-09, against the `mongo:7`
on `127.0.0.1:27017`, with a throwaway probe that was then deleted:

```
MONGO  upsert keys: ["_id","fleetId","envelope","updatedAt"]
MEMORY upsert keys: ["fleetId","envelope","updatedAt"]
MONGO  find   keys: ["_id","fleetId","envelope","updatedAt"]
```

`MongoSyncStore` returns Mongo's own primary key to its caller. `MemorySyncStore`
does not. **These two are not interchangeable, and every service test in this app
runs against the one that behaves.**

The same probe printed this, once, on the first call:

```
(node:44269) [MONGOOSE] Warning: mongoose: the `new` option for
`findOneAndUpdate()` and `findOneAndReplace()` is deprecated.
```

That warning is the proof of the brief's premise. It fires on the first
`findOneAndUpdate` in the process. Nobody had ever seen it, because until this
branch **no Mongo adapter in this repository outside `run.mongo.stores.ts` had
ever executed a single statement.**

`run.mongo.stores.ts` is the exception, and it is the exception for a reason:
`DOS-run-persistence` wrote it *against a contract suite run on a real mongod*,
and its header records all three of the mistakes it had to avoid — the `_id`
leak, the reversed sort, and mongoose casting an update in place. Its siblings
were written from the same pattern by eye and inherited none of the corrections.

So the gap is not "these are untested". It is "these were written from a
description of a correct adapter, and the description was lossy".

## 3. Scope — the five holes, and what each honestly gets

| # | Brief's hole | What it gets here | Why that and not more |
|---|---|---|---|
| 1 | Mongo adapters run against a real MongoDB | A shared contract suite per store family, executed **twice** — memory and real `mongod` — plus the adapter fixes those suites force | Fully achievable on this machine. The largest hole and the one carrying money. |
| 2 | A Blob token in CI, closing the 200 render | A route-level 200-render test that always runs, **plus** a real-Blob round-trip gated on `BLOB_READ_WRITE_TOKEN` that skips out loud | No Blob credential exists in this repo or this environment, and minting one is not something a runner may do. Splitting the hole is what makes the always-run half honest. |
| 3 | The admin → api hop over a real network | The real `apps/admin` client driving a **live `apps/api` over a real socket**, signature and Zod parse included | Fully achievable. Boots Nest on an ephemeral port. |
| 4 | Resend delivery | A wired delivery test gated on `RESEND_API_KEY`, skipping out loud | Same as #2: no credential, and sending real mail from a test run is not a thing to arrange casually. |
| 5 | A Playwright suite for `apps/admin` | A persisted harness plus a first suite against the built app | `apps/web` already has one; `apps/admin` has 51 unit tests and no harness at all. |
| — | *Open question:* does CI exist for the apps? | **Answered: yes, and this item creates it.** A workflow with a `mongo:7` service, gated jobs for the two secrets | The brief's acceptance sketch says "runs the store suites **in CI**". Without the workflow, #1 is only true on this laptop. |

### Out of scope, stated

- `packages/mcp` — this fleet may not modify it. Verified 0 diff lines.
- Any production behaviour change that is not forced by a contract suite. Where
  a suite fails, the adapter is corrected to match the memory store, because the
  memory store is the one whose behaviour every service test already encodes.
- Any UI, mock, token or `design/` change. This item renders no new pixel; the
  Playwright suite asserts against the console `DOS-admin` already built.
- Minting, storing or entering any credential. The two gated legs are wired and
  documented; supplying the secrets is an operator action.

## 4. The design rules, and why this item cannot breach them

Recorded for the reviewer rather than left to inspection. One proof-red filled
moment per viewport, no fake progress percentages, costs as bands, the dark
terminal block only where a run executes, `--info` for provenance only — this
branch adds **no markup and no stylesheet**. The only rendering it does is
assert on markup `DOS-admin` and `DOS-reports` already shipped. A design rule
cannot be breached by a diff that contains no design.

## 5. Acceptance criteria

1. Every Mongo store adapter in `apps/api` executes at least one real round trip
   against a real `mongod`, through a suite that also runs against its memory
   twin — so "interchangeable" is a checked claim.
2. No Mongo adapter returns `_id` to a caller when its memory twin does not.
3. `GET /r/<slug>` returning **200** is exercised: the real store row, the real
   markdown render, the real headers.
4. The `apps/admin` → `apps/api` hop is exercised over a real socket, against a
   booted Nest application, through the console's own client module.
5. `apps/admin` has a persisted Playwright harness with at least one suite that
   passes twice.
6. A CI workflow runs the JS gate and the store suites against a `mongo:7`
   service, and states in its own output when a gated leg was skipped.
7. Every gated leg (Blob, Resend) prints the reason it skipped. A silent skip is
   the failure mode this whole item exists to remove, and reproducing it here
   would be the joke writing itself.

## 6. Assumptions carried forward

- **A real `mongod` is reachable at `127.0.0.1:27017`.** Present on this machine
  (`mongo:7`, container `hopper-mongo-1`). The harness probe already handles its
  absence, and CI supplies its own as a service container.
- **The memory store is the reference implementation.** Where memory and Mongo
  disagree, Mongo is wrong, because every service-level test in this app is
  written against memory and those tests encode the intended behaviour.
- **`external-model-clis: off`.** The triage/plan/work cross-family reviews run
  in-family. Logged: `codex: opted out`.
- **Stop before merge.** The orchestrator serialises merges; this branch reports
  ready-to-merge with gate output and does not merge itself.

## 7. Progress

Delivered in six slices, each committed green. Status: **In Review** — the
branch is rebased on `ai/monorepo-and-design-contract` and stops before the
merge, which the orchestrator serialises.

## 8. Delivered

### The three defects the contracts found

Worth separating from the coverage, because these are bugs that were in the tree
and are now not.

1. **`MongoLedgerStore.setLabel` threw on every call.** Mongoose 9 refuses an
   aggregation-pipeline update without `updatePipeline: true`, so every label
   upgrade in production would have raised `MongooseError: Cannot pass an array
   to query updates`. The pipeline is there for a real reason — it is what keeps
   a cancelled row's summary when a generated label lands late, without a second
   round trip that could interleave — and it had never executed once. This is
   the sharpest vindication of the brief: the method typechecks, reads
   correctly, and is dead.
2. **Eleven adapters returned Mongo's `_id` to their callers.** Every Mongo store
   outside `run.mongo.stores.ts`. It matters beyond tidiness on two paths in
   particular: the sync envelope goes to the merge in `@dossier/contract`, and
   every admin response is Zod-parsed against `.strict()` schemas, which an
   extra field fails.
3. **`MemoryAuditLogStore` was not idempotent on the entry id, and its Mongo
   twin was.** The one divergence running the other way. `MongoAuditLogStore`
   upserts with `$setOnInsert` by deliberate design, because an audit write is
   void-fired and nothing is waiting to catch a duplicate-key error. The memory
   twin appended a second copy, so a test written against it would have encoded
   double-logging as correct. Memory was corrected.

Plus the deprecated `new: true` / `new: false` throughout, whose warning nobody
had ever seen because nothing had ever called these methods.

### Coverage, against the brief's five holes

| Brief's hole | Delivered | Runs |
|---|---|---|
| Mongo adapters against a real MongoDB | 8 contract modules, each executed twice — memory and real `mongod`. 13 adapters. | Always (memory); on a reachable `mongod` (Mongo), and CI supplies one |
| The 200 render of a published report | 11 route-level cases incl. the 200 with prose, CSP, cache-control, 404/410/502 | Always |
| …its real Blob leg | `put` → `verifyBlob` → `fetchArtifactText`, 4 cases | Gated on `BLOB_READ_WRITE_TOKEN` |
| The admin → api hop over a real network | 8 cases against a booted Nest app on an ephemeral port, through the real console client | Always |
| Resend delivery | 3 cases: admin code, code template, export zip with attachment | Gated on `RESEND_API_KEY` **and** `RESEND_TEST_TO` |
| A Playwright suite for `apps/admin` | 10 cases on the deny-by-default gate; green twice | Always |
| *Open question:* CI for the apps | `.github/workflows/apps.yml` — answered yes | — |

The concurrency guarantees are the ones no unit test could reach, and all held
on the first execution against a database:

- Ten commits racing a 4000-cent budget limit admit exactly four. Same for a
  credit balance.
- Six deliveries of one payment webhook grant exactly once.
- Six workers crossing one notice threshold: exactly one sees the null
  before-image that entitles it to send.
- Six concurrent claims of one pairing code: exactly one wins.
- Eight concurrent `recordRelease` calls total eight.

### Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Every Mongo adapter executes a real round trip under a shared contract | Met — 13 adapters, 8 families |
| 2 | No Mongo adapter returns `_id` where its memory twin does not | Met — asserted per family |
| 3 | The 200 of `GET /r/<slug>` is exercised | Met at route level, always; the Blob leg gated |
| 4 | The admin → api hop runs over a real socket | Met |
| 5 | `apps/admin` has a Playwright harness passing twice | Met |
| 6 | CI runs the gate and the store suites against `mongo:7` | Met — and **fails** if the Mongo legs skipped |
| 7 | Every gated leg prints why it skipped | Met — verified by running without the secrets |

### Gate evidence (post-rebase)

```
pnpm exec turbo run lint typecheck build --force
 Tasks:    19 successful, 19 total
Cached:    0 cached, 19 total

pnpm exec turbo run test --force
 Tasks:    8 successful, 8 total
Cached:    0 cached, 8 total

pnpm --filter api test
[mongo] reachable at mongodb://127.0.0.1:27017 — the Mongo store and restart suites will run.
Test Suites: 41 passed, 41 total
Tests:       706 passed, 706 total

apps/admin Playwright: 10 passed, twice (ports 3254 and 3255)
git diff --stat ai/monorepo-and-design-contract -- packages/mcp   → empty
```

### Deferred children discovered

| Child | Reason |
|---|---|
| Contract suites for `RedisWebhookEventLog` and `RedisRedeemAttemptStore` | Their memory twins are a `Set` and a `Map`. A shared contract would assert that two different backends agree about a TTL, which is a claim about Redis rather than about our code. Both have unit tests; a real-Redis suite is its own brief. |
| The `apps/web` Mongo stores | This item's contracts cover `apps/api`. `apps/web` reads Mongo directly through mongoose models rather than behind ports, so there is no memory twin to run a contract against — giving it one is a refactor, not a test. |
| An `apps/admin` Playwright suite covering a signed-in session | Needs Redis, a Resend delivery and a live `apps/api` — three dependencies before the first assertion. The signed-in half of the console is driven over a real socket by `apps/api/test/admin-hop.spec.ts` instead. |
| The Edge Runtime warning in `apps/admin/instrumentation.ts` | `lib/auth-admin.ts` imports `node:crypto` and is pulled into the Edge instrumentation bundle. Pre-existing, builds fine, and unrelated to this branch — mentioned rather than fixed. |

### What could not be verified here

- **The two gated legs did not run.** No Vercel Blob token and no Resend key
  exist in this repository or this environment, and minting one is an operator
  action a runner may not take. Both suites are written, wired into CI behind
  repository secrets, and skip with a printed reason — which is the honest state,
  not a passing test. **Their assertions have never executed.**
- **The CI workflow has not run.** It is committed but no push has triggered it.
  Its individual commands were each executed locally — the forced turbo run and
  its `Cached: 0 cached` line, both app suites, the packages filter, the
  Playwright suite — but the workflow as GitHub assembles it has not.
- **Resend acceptance is not delivery.** Were the key present, the suite would
  assert that Resend returns an id rather than an error. Whether a message
  reaches an inbox is not observable from a test run and is not claimed.

