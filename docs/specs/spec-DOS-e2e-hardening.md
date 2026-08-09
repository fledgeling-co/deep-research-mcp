# spec-DOS-e2e-hardening — the paths that are typechecked but never run

**Status:** In progress · **Branch** `worktree-wf_0b55863f-43d-3` · **Base** `ai/monorepo-and-design-contract`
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

See `## 8. Delivered` below, appended at the close of work.
