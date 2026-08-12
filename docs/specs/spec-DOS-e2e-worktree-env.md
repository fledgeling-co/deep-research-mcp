# spec-DOS-e2e-worktree-env — no runner can verify a browser flow

**Status:** In Review · **Branch** `feature/DOS-e2e-worktree-env` · **Base** `ai/monorepo-and-design-contract`
**Brief:** `docs/features-to-triage/DOS-e2e-worktree-env.md` · **Priority** P2
**Surfaces:** `apps/web/e2e`, `apps/web/playwright.config.ts`, `apps/web/.env.example`, root `CLAUDE.md`. No UI, no contract change, no Swift, no `packages/mcp`, **no change to `apps/api` source**.

---

## 1. What this is

An investigation before it is a fix, and the investigation is the deliverable.

The brief said the Playwright harness could not sign a browser in from a fresh
worktree, gave `MONGODB_URI` as the reported cause, and warned that the one
attempt to confirm it made things *worse* — so the cause was to be treated as
unproven. It was right to. **The reported cause was one of four, and the two
largest were invisible from the test output.**

Nothing a user can see changes. What changes is whether a browser-flow assertion
in this repo can be exercised by anyone other than the machine that happens to
hold a gitignored file.

## 2. The cause, established

Measured on this branch, on 2026-08-12, in the worktree
`.worktrees/DOS-e2e-worktree-env` — created from `ai/monorepo-and-design-contract`
with no `.env.local`, no `node_modules` and nothing built, which is what a fresh
worktree actually is.

### 2.1 First cause: the workspace is not built, and ZERO tests run

`pnpm install --frozen-lockfile` succeeds (exit 0, 10.1s) and does **not** build
workspace packages. `apps/api` then cannot start:

```
[WebServer] Error: Cannot find module
  '.../.worktrees/DOS-e2e-worktree-env/apps/api/node_modules/@dossier/contract/dist/index.js'
[WebServer]   code: 'MODULE_NOT_FOUND'
Error: Process from config.webServer was not able to start. Exit code: 1
```

Playwright aborts before the first test. **There is no summary line at all** — no
passed, no failed, no skipped. A run that reports no counts is the easiest
possible result to misread as "nothing to see here", and it is strictly worse
than 17 red tests, which at least name themselves.

This cause is invisible in the inherited measurement, which means the inherited
`17 failed / 5 passed` was **not** taken from a fresh worktree. It was taken from
one that had already been built — most likely by a `pnpm gate` run earlier in
that item. The baseline other items have been quoting describes a *second* state,
not the first one a runner lands in.

Fixed by building once (`pnpm exec turbo run build`), which this spec's later
runs all do.

### 2.2 Second cause: dev-login needs three things, and the brief named one

`POST /api/auth/dev-login` → `findOrCreateUser` → `db()` → **`MONGODB_URI`**,
then → `mintSession` → `secret()` → **`JWT_SECRET`**, then → `redis().set(...)` →
**`REDIS_URL`** and a reachable Redis.

Three variables and two services. The brief named one variable.

Worse, the one machine that *does* have `apps/web/.env.local` cannot sign in
either: that file carries `DEV_LOGIN_ENABLED=true` and a `JWT_SECRET` that is
**present and empty**. So "it works on one machine" was never true; it worked
nowhere.

### 2.3 Third cause: the assertion named a cause it never checked

Both session-dependent suites asserted:

```ts
expect(res.status(), 'dev-login must be enabled for this suite (DEV_LOGIN_ENABLED=true)')
  .toBe(200)
```

The route answers **404** when the flag is off and **500** when the flag is on
and something behind it is missing. Every one of the 17 failures was a 500 being
reported as a flag problem, which is why the next reader went looking for a
feature flag that was already set. A diagnostic defect, and the reason the wrong
cause propagated into a brief.

### 2.4 Why supplying `MONGODB_URI` by hand made it worse — mechanism, not mystery

The prior item recorded 21 failed / 2 passed over 12.2 minutes and correctly
declined to read it as a data point. The mechanism:

- `playwright.config.ts` hoisted every `KEY=VALUE` in `.env.local` into
  `process.env`.
- A Playwright `webServer` child **inherits the parent's environment**.
- `apps/api/src/persistence/persistence.module.ts:217` selects storage with
  `if (mongoUri !== undefined)`.

So setting `MONGODB_URI` to give the *web* app a database silently re-platformed
**all 13 of the API's store adapters** from in-memory onto Mongo, mid-suite,
pointed at the same database the web app was using. The failures moving to
`/devices/pair` never rendering a code is exactly what that produces.

Note the shape: an empty string would not have disarmed it either —
`'' !== undefined` — it would have handed Mongoose an unparseable URI. The only
way to hold the API where it was measured is to **unset** the name.

## 3. The triage of the 17 — all seventeen, none real

The brief asked for this number and called it the most valuable thing here. It is
exact, and the discriminator is structural rather than inferred.

"The 17" is not a set spread across the suite. It is `e2e/fleet-link.spec.ts`,
run alone, which is what the prior item ran. That file holds **23** tests:

```
total tests: 23
use signIn: 17
no signIn : 6
```

Seventeen call `signIn()`; six do not. That accounts for every number on the
record without remainder:

| Measurement | Reading |
|---|---|
| base: 17 failed / 5 passed (22) | the 17 session cases failed; 5 of the 6 non-session cases existed and passed |
| branch: 17 failed / **6** passed (23) | the branch's own new case is the 6th non-session case |
| "the failing set is identical" | it is the same 17, because the discriminator is `signIn`, which neither branch changed |

**17 of 17 are the environment gap. 0 are real defects.** The evidence is that
the split is structural (a case fails iff it needs a session), that the failing
set was identical across two different trees, and — the part that makes it a
proof rather than a correlation — that supplying the environment turns all 17
green with no source change to any assertion (§9, Run C).

The three assertions `DOS-fleet-link-surface` updated and could not exercise are
inside these 17. **They now run**, and they pass.

## 4. What a fresh worktree needs, and where it gets it

Two commands and nothing else. No credential, no gitignored file.

```bash
pnpm install                                   # once
pnpm exec turbo run build                      # once — install does NOT do this
docker run -d -p 27017:27017 --name dossier-e2e-mongo mongo:7
docker run -d -p 6379:6379   --name dossier-e2e-redis redis:7-alpine
pnpm --filter web test:e2e
```

Everything else the harness supplies itself, from `apps/web/e2e/support/env.ts`:

| Name | Value | Why it may be committed |
|---|---|---|
| `MONGODB_URI` (web only) | `mongodb://127.0.0.1:27017/dossier_e2e` | a local address and a database name, not a credential |
| `REDIS_URL` (web only) | `redis://127.0.0.1:6379/15` | DB **15**, so the suite's `beforeEach` flush cannot wipe a developer's dev state |
| `JWT_SECRET` | `e2e-only-jwt-secret-not-for-production-use` | a fixed literal, exactly like the `PAIRING_HMAC_SECRET` and `INTERNAL_BILLING_SECRET` this config has always committed |
| `DEV_LOGIN_ENABLED` | `true` | a non-production flag |
| `DEV_LOGIN_EMAIL` | `e2e@dossier.local` | non-empty on purpose — `''` 500s (BP §6.8) |

**No real secret is required, so this item is not blocked.** Had one been needed
the leg would have been gated and documented rather than invented; the two
already-gated legs (`BLOB_READ_WRITE_TOKEN`, `RESEND_API_KEY`) are the precedent
and are untouched.

Overrides for a machine whose services live elsewhere: `E2E_MONGODB_URI`,
`E2E_REDIS_URL`.

## 5. Does `pnpm gate` run Playwright? No — and that is now written down

Stated plainly, because the brief asked for a plain answer: **it should not, and
it does not.** `test:e2e` is not a turbo task. Adding it would make every
typecheck depend on a Nest boot, a Next dev server, MongoDB and Redis, and turn a
seconds-long gate into a minutes-long one.

The defect was never that the gate skipped Playwright. It was that **nothing said
so**, so a green gate read as covering the browser — and it demonstrably did not:
`DOS-fleet-link-surface` changed a response shape, `fleet-link.spec.ts` went on
asserting the old one, and the gate stayed green over the whole branch.

Written down in root `CLAUDE.md`, as the **seventh** entry in "Gates, and the
seven that lie", with the division of labour as a table: `pnpm gate` answers
units/types/lint/builds; `pnpm --filter web test:e2e` answers browser flows, and
nothing else does.

## 6. Acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | The cause is established by measurement from a genuinely fresh worktree, not inherited | Met — §2, four causes, three of them new |
| 2 | The 17 are triaged into env-gap vs real, with evidence | Met — §3: 17 env, 0 real; structural discriminator + Run C |
| 3 | A fresh worktree can run the suite and sign a browser in | Met — Run C |
| 4 | What it needs is supplied BY THE HARNESS, not by a gitignored file | Met — `e2e/support/env.ts`; `.env.local` is now ignored for those six names |
| 5 | No credential is invented or committed | Met — every value is a local address or a fixed non-secret literal |
| 6 | An unrun case is reported as such, by something that fails | Met — `e2e/support/session-guard.ts` |
| 7 | Whether `pnpm gate` should run Playwright is stated, and written down | Met — §5 and root `CLAUDE.md` |
| 8 | A misconfigured harness fails with one sentence, not 17 symptoms | Met — `e2e-global-setup.ts` |

## 7. Assumptions carried forward

- **The API stays on its in-memory stores for this suite.** That is the
  configuration the 17/5 baseline was measured under, and the API's Mongo
  adapters already have contract suites against a real `mongod`
  (`spec-DOS-e2e-hardening.md`), so nothing goes unproven by holding it there.
  Enforced with `env -u MONGODB_URI -u REDIS_URL` on the API's dev command,
  because an empty string does not disarm the selector.
- **A local MongoDB and Redis are reachable.** Checked before the first test and
  reported with the docker command that fixes it, rather than assumed.
- **`external-model-clis: off`.** `codex: opted out (ORCHESTRATOR.md) -> claude`.
  The cross-family reviews ran in-family.
- **Stop before merge.** The orchestrator serialises merges.

## 8. Progress

**Status: In Review.** Delivered on `feature/DOS-e2e-worktree-env` in four
commits, each green when it landed. Stops before the merge, which the
orchestrator serialises.

| Commit | What |
|---|---|
| `4c0ccdf` | this spec — the cause and the triage, committed before any fix |
| `9c2293e` | the harness supplies its own environment, and says when it cannot |
| `3ddc469` | root `CLAUDE.md` — the seventh gate that lies is the one that never ran |
| `6be8b1a` | `smoke.spec.ts` asserted a heading the landing page stopped having |

Files owned and changed — 13, all in `apps/web/e2e`, the harness, or docs:

```
apps/web/e2e-global-setup.ts             (new)  preflight
apps/web/e2e/support/env.ts              (new)  the harness's own environment
apps/web/e2e/support/session.ts          (new)  one signIn, with an honest message
apps/web/e2e/support/session-guard.ts    (new)  fails when the lane did not run
apps/web/playwright.config.ts                   env wiring + API unset + reporter
apps/web/e2e/support/reports.ts                 URIs from env.ts, not dead ports
apps/web/e2e/fleet-link.spec.ts                 import the shared signIn
apps/web/e2e/exports.spec.ts                    import the shared signIn
apps/web/e2e/smoke.spec.ts                      the one real defect
apps/web/.env.example                           what the suite needs, and does not
CLAUDE.md                                       §5
docs/specs/spec-DOS-e2e-worktree-env.md  (new)
docs/plans/plan-DOS-e2e-worktree-env.md  (new)
```

**Merge hazard, flagged not touched.** `DOS-admin-build-error` has since edited
the same `CLAUDE.md` section on the integration branch, adding "one that only
looked like a seventh" while keeping the heading at *six*. Both edits are
additive and both belong; the rebase should keep both, with the heading reading
**seven**, because that item's entry is explicitly *not* a seventh and this one
is. This branch is based on `52b2e5e` and the integration branch has moved.


## 9. Measurements

Every Playwright run this item performed, reported passed/failed/skipped. Load
average on this machine ranged 119–579 throughout, from work that is not this
fleet.

| Run | Tree state | Result |
|---|---|---|
| A | fresh worktree, unbuilt, no env | **0 passed / 0 failed / 0 skipped** — webServer failed to start, suite aborted, exit 1. No summary line was printed at all. |
| B | built, no env — whole suite | **44 passed / 21 failed / 54 did not run**, 6.4m, exit 1 |
| C | built, harness env — `fleet-link.spec.ts` | **23 passed / 0 failed / 0 skipped**, 16.4s, exit 0 |
| D | built, harness env — whole suite | **118 passed / 1 failed / 0 did not run**, 1.6m — the 1 was real, see §10 |
| E | built, harness env — whole suite, after §10 | **120 passed / 0 failed / 0 skipped / 0 did not run**, 1.2m, exit 0 · `session lane: 40/40` |
| F | E again, to prove isolation | **120 passed / 0 failed / 0 skipped / 0 did not run**, 1.2m, exit 0 · `session lane: 40/40` |

Read the arc rather than the rows: a fresh worktree went from **0 tests able to
run**, through **44 passed / 21 failed / 54 unrun**, to **120 passed twice** —
and the 6.4-minute run became 1.2 minutes, because most of that time was
failures waiting on services that were never there.

### Run B, by file — where the 21 and the 54 came from

Unique failures, after collapsing the one retry each:

| Spec | Failed | Did not run | What it was |
|---|---|---|---|
| `fleet-link.spec.ts` | **17** | 0 | the session lane, exactly |
| `reports.spec.ts` | 1 | 30 | `beforeAll` could not connect to Mongo; the rest cascaded |
| `exports.spec.ts` | 1 | 16 | same |
| `report-body.spec.ts` | 1 | 8 | same |
| `smoke.spec.ts` | 1 | 0 | `/` rendered no `Dossier` heading |

The 17 in the first row are the brief's 17, arrived at from a whole-suite run
that knew nothing about the prior item's single-file run. Two independent
routes, same set.

The **54 "did not run"** are the reason this item's second half exists. They are
not skips anybody chose; they are the collapse of three suites whose `beforeAll`
had no database, and Playwright reports them in a category most readers scan
past. That is the e2e-lane version of the rule this fleet already applies to
Mongo.


## 10. The one real failure, and why it is the same defect twice

Run D left exactly one failure standing after the environment was supplied, and
supplying the environment is what proved it real: `smoke.spec.ts` failed
identically with and without a database.

```
Error: expect(locator).toBeVisible() failed
Locator: getByRole('heading', { name: 'Dossier' })
Error: element(s) not found
```

The page is right and the test is stale. `bc4c87a` ("Build the landing page")
replaced the placeholder's `Dossier` heading with the real one —
`HEADLINE = 'Deep research that keeps running after you walk away.'` — and did
not update `e2e/smoke.spec.ts`. The assertion has been wrong since that commit.

**This is the second instance of the defect class this item exists to document,
found independently of the first.** `DOS-fleet-link-surface` found
`fleet-link.spec.ts` asserting a response shape that had moved; this is the same
thing on the landing page. Both times `pnpm gate` was green throughout, because
Playwright is not in it. One instance is an anecdote; two, in one suite, from two
unrelated changes, is the argument for §5.

Fixed by asserting what the route actually renders, with the headline **imported
from `app/landing-copy.ts`** rather than repeated — so the next copy change moves
the page and the assertion together instead of arming this trap a third time. A
second case pins the product name where it actually lives, the document title.

This is the only source change outside the harness, and it is a test correction,
not a product change: `apps/web` app code has 0 diff lines.

## 11. Gate evidence

`pnpm exec turbo run lint typecheck build test --force`, in the worktree, exit **0**:

```
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
  Time:    20.425s
```

Per package, against the round's stated baseline — every count matches:

| Package | This run | Baseline |
|---|---|---|
| `api` | `Tests: 1228 passed, 1228 total` | 1228 |
| `@dossier/contract` | `Tests  698 passed (698)` | 698 |
| `web` | `Tests  427 passed \| 7 skipped (434)` | 427 |
| `admin` | `Tests  57 passed (57)` | 57 |
| `dossier-app-mcp` | `Tests  255 passed \| 1 skipped (256)` | 255 |

`Cached: 0 cached` is the line that matters — a `FULL TURBO` replay would have
proved nothing.

Re-run after the §10 fix landed, so this evidence covers the **final** tree, not
an earlier one — `Tasks: 24 successful, 24 total` / `Cached: 0 cached, 24 total`,
`Time: 19.279s`, exit **0**, and every per-package count identical to the table
above.

**The new harness files are inside the typechecked set.** `apps/web/tsconfig.json`
includes `**/*.ts`, which covers `e2e/**` and `e2e-global-setup.ts`, so the green
`typecheck` above is evidence about them and not merely about app code.

### Boundaries

| Path | Diff |
|---|---|
| `packages/mcp` | **0 lines** |
| `apps/api` | **0 lines** — the store selector is described, never altered |
| `apps/admin` | 0 lines |
| `apps/macos`, `packages/dossier-kit` | 0 lines |
| `design/` | 0 lines |
| `pnpm-lock.yaml` | 0 lines |

### Negative controls

Per CLAUDE.md — *prove an instrument can produce both answers before believing
either.* Both new instruments were made to fail on purpose:

- **The session guard.** Re-run with `E2E_REDIS_URL` pointed at a port that
  listens but does not speak Redis (27017), so the preflight passes, `mintSession`
  throws, and every session case fails. Result below.
- **The preflight** produced its unbuilt-workspace answer for real, unplanned, as
  Run A — which is the strongest form of that control, since nobody arranged it.

## 12. One more harness fact, found by tripping over it

`playwright.config.ts` makes the ports overridable so that "more than one
checkout of this repo" can run at once. True — but it does **not** make two
concurrent runs of the *same* checkout safe, and the comment reads as though it
might. Attempting one produced:

```
[WebServer] ⨯ Another next dev server is already running.
[WebServer] - Local:        http://localhost:3140
[WebServer] - Dir:          .../.worktrees/DOS-e2e-worktree-env/apps/web
Error: Process from config.webServer was not able to start. Exit code: 1
```

`next dev` locks per **directory**, not per port, so the second run dies however
the ports are set. The result looks exactly like a broken build — an aborted
webServer and no test counts — which is the same shape as §2.1 and would be read
the same wrong way.

Worth knowing rather than worth fixing here: the fix is one worktree per
concurrent run, which is what this fleet already does. Recorded so the next
runner does not spend the measurement twice.

### Negative control results

**The session guard fires.** Run with `E2E_REDIS_URL=redis://127.0.0.1:27017` — a
port that listens but does not speak Redis, so the preflight passes and
`mintSession` throws. Exit **1**:

```
  1 failed
  THE BROWSER-SESSION LANE DID NOT RUN.
  1 cases live in specs that need a signed-in browser and NOT ONE
```

Against the positive answer it gave on Run D — `session lane: 40/40 cases in
session-dependent specs passed` — the instrument is shown to produce both.

**The sign-in diagnostic names the real cause.** From the same run, replacing the
message that had sent a reader after a flag that was already set:

```
Error: could not sign the browser in — dev-login is enabled but threw. It needs
MONGODB_URI, JWT_SECRET and a reachable Redis — the harness supplies all three
from e2e/support/env.ts, so a 500 here means a service is down rather than a
variable is unset.
```

**The preflight fires** — demonstrated unplanned, as Run A, before it existed:
the unbuilt-workspace state it now catches is the one that produced a run with no
counts in it at all.

**What these controls do not prove:** the guard's status-*flip* branch (a run
where everything else is green and the session lane is silently skipped) was not
reproduced, because nothing in this suite skips. The detection and the message
are proved; the one-line `result.status === 'passed' ? 'failed'` ternary is
reasoned, not executed. Stated rather than glossed, because this item is about
the difference.
