# plan-DOS-app-mcp-tools — two tools, two seam functions, one new predicate

**Spec:** `docs/specs/spec-DOS-app-mcp-tools.md` · **Size tier:** Small
**Branch:** `feature/DOS-app-mcp-tools` · **Worktree:** `.worktrees/DOS-app-mcp-tools`
**Owner:** `packages/app-mcp` only. No `apps/*` change (spec A3 — a sibling holds `apps/api` this wave).

---

## Shape of the change

Five files touched, all in `packages/app-mcp/src`. Nothing new is invented that
the package or `@dossier/contract` already provides.

| File | Change |
|---|---|
| `runs.ts` | `+ isStoppable`, `+ stopPath`, `+ stopRun`, `+ StopOutcome` |
| `credits.ts` | **new** — `CREDITS_PATH`, `getCredits`, re-exported types |
| `render.ts` | `+ renderStopOutcome`, `+ renderCredits` |
| `tools.ts` | `+ DESTROYS_WORK`, `+ stop_research`, `+ get_credits`, `app_doctor` gains a credits row and a widened runs row |
| tests | `runs.test.ts`, `render.test.ts`, `tools.test.ts`, `server.test.ts` (count 10 → 12) |

---

## Slice 1 — `isStoppable`, exhaustive over `RunState` (spec D3)

In `runs.ts`, beside `dispositionOf`, with the same `const exhaustive: never`
tail. Stoppable: `running`, `retrying`, `awaitingAnswer`, `paused`. Not:
`done`, `failed`, `cancelled`, `stalled`.

It mirrors `apps/api`'s `TERMINAL_RUN_STATES`, which is not importable from here
(it lives in `apps/api/src/runs/ports.ts`, outside this package's deps). A test
enumerates all eight states and pins the partition, so drift is red rather than
silent.

**Green when:** `runs.test.ts` proves the eight-state partition and that
`stalled` is *not* stoppable while `dispositionOf('stalled')` is still
`waitingOnYou` — the exact disagreement spec §2 documents.

## Slice 2 — `stopRun` and its four-branch disambiguation (spec D2)

```
stopPath = (runId) => `${runPath(runId)}/stop`     // runPath already safeSegments
```

`StopOutcome` is a discriminated union on `kind`, rendered exhaustively:

| `kind` | Reached when | Rendered as |
|---|---|---|
| `stopped` | the POST answered 200 | the cancelled `Run` via `renderRun` |
| `already-settled` | POST 404 → `getRun` found a **not-stoppable** run | a stated result, worded per state |
| `raced` | POST 404 → `getRun` found a **stoppable** run | stated honestly; never success |

`run-not-found` and `runs-unavailable` are **not** new kinds — they are the
existing `RunsFailure` values, returned unchanged from `getRun`. That is the
"no seventh channel" requirement: `stopRun` returns `StopOutcome | RunsFailure`.

The 200 body is parsed with `runResponseSchema` (a bare `Run` — spec A1), so a
shape mismatch is a field-path sentence, not a crash.

**Green when:** `runs.test.ts` drives all five outcomes through a fake fetch and
asserts the ordinary stop is **one** request while only the error path makes two.

## Slice 3 — `credits.ts` (spec D4)

One function, modelled on `control.ts`'s `read` helper: `GET /v1/credits`,
parsed with `creditsResponseSchema`, failures as `ControlFailure` (field paths
only — a credits body carries money figures). No other path is reachable from
this file; `POST /v1/credits/top-up` is deliberately absent.

**Green when:** a test asserts exactly one request, method `GET`, URL ending
`/v1/credits`, and that no test in the suite ever produces a `/top-up` URL.

## Slice 4 — the two renders (spec D5)

`renderStopOutcome` switches exhaustively on `StopOutcome['kind']`.
`renderCredits` switches exhaustively on `view.access` with a `never` tail, uses
the server's own `balanceText` and `runsEstimate` verbatim, and renders the
gated arm as reason + plans + Apple note with **no balance figure anywhere**.

**Green when:** `render.test.ts` asserts the gated arm contains no `$0.00` and no
`balance` wording, and that the entitled arm reproduces the server's strings
rather than recomputing them.

## Slice 5 — the tools and the annotation partition (spec D1)

`DESTROYS_WORK = 'DESTROYS WORK IN FLIGHT'`, exported beside `SPENDS_MONEY`.

`tools.test.ts`'s partition splits in two:

```ts
const PAID   = ['create_research'];                     // says SPENDS MONEY
const WRITES = ['create_research', 'stop_research'];    // readOnlyHint: false
```

and gains: exactly `WRITES` are not read-only; exactly `PAID` say `SPENDS
MONEY`; `stop_research` says `DESTROYS_WORK`, carries `destructiveHint: true`
and does **not** say `SPENDS MONEY`; `create_research` stays
`destructiveHint: false`.

`stop_research`'s description states the three things an agent gets wrong
otherwise: it destroys work in flight; it does **not** refund what has already
been spent; stopping an already-stopped run is fine.

`app_doctor` gains a probed credits row and widens the runs row to name
`stop_research`.

**Green when:** the table is twelve, `server.test.ts` agrees, and `pack.test.ts`
still shows no `@dossier/contract` runtime dependency in the tarball.

---

## Risks

- **`server.test.ts:28` hardcodes 10.** Must move to 12 in the same slice, or the
  suite is red for a reason unrelated to the new tools.
- **The existing "every other tool is read-only" assertion fails the moment
  `stop_research` lands** — slice 5 must change the test and the table together.
- **`pack.test.ts` runs a real build.** It is the slowest test in the package and
  the machine is loaded; a timeout there is contention, not a defect. Re-run
  alone before diagnosing.

## Gate

`pnpm exec turbo run lint typecheck build test --force`, asserting
`Cached:  0 cached`. Baseline 24/24, `dossier-app-mcp` 241 passed | 1 skipped;
expect the app-mcp count to rise with the new tests.
