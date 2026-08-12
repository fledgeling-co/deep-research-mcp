# spec-DOS-app-mcp-tools — stop a run, and read a credit balance

**Status:** In Review
**Id:** `DOS-app-mcp-tools` (allocated in `docs/features-to-triage/LEDGER.md`)
**Surface:** `packages/app-mcp` (sole owner — no `apps/*` change)
**Integration branch:** `ai/monorepo-and-design-contract`
**Branch:** `feature/DOS-app-mcp-tools` · **Worktree:** `.worktrees/DOS-app-mcp-tools`
**Design authority:** `design/DESIGN.md`; behaviour authority `design/mocks/html/dossier-macos-mock.html`. No mock — this is an agent surface.
**Triaged:** 12 August 2026

---

## 1. The original details, verbatim

From `docs/features-to-triage/DOS-app-mcp-tools.md`:

> `dossier-app-mcp` ships ten tools. Two obvious ones are missing and both are now
> buildable over endpoints that exist:
>
> 1. **`stop_research`**, over `POST /v1/runs/:id/stop`. `DOS-app-mcp-publish`
>    deferred it with a good reason — *"a paid run is exactly the thing not to give
>    an agent an unbriefed verb over"* — and this brief is that missing brief.
> 2. **A credits tool.** `DOS-credits` shipped a balance and `DOS-ledger` shipped
>    labelled transactions; the agent surface reads neither.
>
> **What "done" looks like**
> - `stop_research` is a write and declares itself one. Exactly one tool carries
>   `readOnlyHint: false` today and says `SPENDS MONEY`; stopping does not spend,
>   but it *destroys work in flight*. Do not let "not read-only" collapse into
>   "spends money".
> - Stopping a run that has already settled is not an error, and stopping a run on
>   another fleet is refused with a named refusal — the six-kind refusal map in
>   `render.ts` is exhaustive by type. Reuse it; do not add a seventh channel.
> - The credits tool reads and never grants.
> - No URL from a response body is ever fetched (AC6).
> - `app_doctor` reports the new tools' reachability the way it does the rest.

---

## 2. Codebase grounding — what is actually true today

Verified against the tree at `e851d3d`, because the brief warns it may be stale.

| Brief claim | Verified | Where |
|---|---|---|
| Ten tools ship today | **True** | `tools.ts` `buildTools`; `server.test.ts:28` asserts `toHaveLength(10)`; `tools.test.ts` pins the exact list |
| `POST /v1/runs/:id/stop` is live | **True** | `apps/api/src/runs/runs.controller.ts:70` → `RunsService.cancel` |
| `DOS-credits` shipped a balance | **True** | `GET /v1/credits` at `credits.controller.ts:45`, answering `creditsResponseSchema` |
| `render.ts`'s refusal map is exhaustive over six kinds | **True** | `renderCreateRefusal`'s `wayOut: Record<StartRefusal['kind'], string>` |
| `reports.ts` is now re-exports from `@dossier/contract` | **True** | `clampReportText`, `MAX_MAX_CHARS`, `MarkdownArtifactKind` et al. imported, not redeclared |
| Neither tool exists yet | **True** — nothing already closed | no `stop`, no `credits` string in `packages/app-mcp/src` |

**Nothing in this brief was already closed.** All eight of the round's
already-closed claims are elsewhere.

### The two facts the brief does not state, and which decide the build

**1. `POST /v1/runs/:id/stop` answers 404 for three different reasons.**
`RunsService.cancel` returns `null` when the run is missing *or* already
terminal, and the controller maps `null` to `NotFoundException('No such run')`:

```ts
// runs.service.ts:340 — inside reviseRun's revise callback
if (TERMINAL_RUN_STATES.has(run.state)) return null;
```

So one 404 covers: (a) no such run, or a run on another fleet — the query is
fleet-scoped, so another fleet's run is indistinguishable from a missing one;
(b) a run that has already settled; (c) a deployment with no run endpoints at
all. The brief requires (b) to be *not an error* and (a) to be *a named
refusal*. They arrive identically. Disambiguating them is the whole of D2.

**2. `TERMINAL_RUN_STATES` and `RunDisposition` disagree about `stalled`.**

| | `done` | `failed` | `cancelled` | `stalled` | `awaitingAnswer` | `running` | `retrying` | `paused` |
|---|---|---|---|---|---|---|---|---|
| `apps/api` `TERMINAL_RUN_STATES` | ✓ | ✓ | ✓ | **✓** | — | — | — | — |
| `app-mcp` `dispositionOf` | settled | settled | settled | **waitingOnYou** | waitingOnYou | live | live | live |

Both are right about their own question — `TERMINAL_RUN_STATES` asks *may this
run still be written to*, `dispositionOf` asks *should you wait for it* — and
they answer differently for `stalled`. A `stop_research` that tested
`isSettled(state)` would take the stall branch of a 404 as "this raced" and
report a stated inconsistency for the most ordinary case there is. D3 names the
third predicate rather than bending either of the two.

### What already exists and is therefore not in scope to build

The failure channel (`RunsFailure`, `isRunsFailure`, `toFailure`), the
collection probe that separates *absent endpoint* from *absent run*
(`getRun`), `safeSegment`, the credential attachment point, `renderRun`, and
`@dossier/contract`'s `creditsResponseSchema`, `creditsViewSchema` and
`formatMoney`. This item adds two tools and the two seam functions under them.

---

## 3. Decisions

### D1 — Three kinds of tool, on two annotation axes (the brief's central ask)

The table is binary today: `readOnlyHint: false` ⟺ says `SPENDS MONEY`, and
`tools.test.ts` asserts the biconditional in both directions. `stop_research`
breaks it, and the fix is not to widen "paid" — it is to notice that MCP's
annotation vocabulary already carries two independent axes and this package has
only ever used one.

| Tool | `readOnlyHint` | `destructiveHint` | `idempotentHint` | Says |
|---|---|---|---|---|
| `create_research` | `false` | **`false`** | — | `SPENDS MONEY` |
| `stop_research` | `false` | **`true`** | `true` | `DESTROYS WORK IN FLIGHT` |
| the other nine | `true` | — | — | neither phrase |

- `readOnlyHint: false` is the shared fact: **both write.**
- `destructiveHint` is the axis that separates them. `create_research` is
  additive — it brings a run into being and destroys nothing, which is why it is
  `destructiveHint: false` today and stays so. `stop_research` is subtractive:
  it ends work that is running and cannot be un-ended.
- **Money is a sentence, not an annotation.** There is no `costsMoneyHint` in
  the protocol, which is why this package invented the `SPENDS_MONEY` phrase and
  tests for it. `DESTROYS_WORK` is the second phrase, exported and asserted the
  same way, and `stop_research` must *not* contain `SPENDS_MONEY` — the existing
  "every other tool says nothing about spending" assertion keeps holding for it.

So `SPENDS MONEY` stays exactly one tool, `readOnlyHint: false` becomes exactly
two, and the two are told apart by `destructiveHint` and by their own phrase.

**Stopping is not a refund, and the description says so.** `renderBudgets`
already tells agents that "money already committed to a run that then failed is
not refunded — the provider accepted the job." The same is true of a stop, and
an agent that reads `destructiveHint: true` as "undoes the spend" would stop
runs to save money. The description states it: what has already been spent stays
spent; stopping prevents further spend, it does not reverse any.

`idempotentHint: true` is honest here and is the reason the already-settled case
is not an error: stopping twice leaves the same state as stopping once.

### D2 — The 404 is disambiguated by measurement, not guessed

Exactly the shape `spec-DOS-app-mcp-publish` D2 established for `getRun`, for
the same reason: *"rather than guess from a body it does not control, this asks"*.
On a 404 from the stop, `stopRun` re-reads the run — and `getRun` has **already**
solved the third case, because it probes the collection to tell an absent
endpoint from an absent run. So one call resolves all three:

```
POST /v1/runs/:id/stop
  ├─ 200 → the cancelled Run, rendered by renderRun. Stopped.
  ├─ any failure that is not `absent` → toFailure, unchanged
  └─ `absent` (404) → getRun(runId)
        ├─ runs-unavailable → RUNS_UNAVAILABLE_MESSAGE (case c)
        ├─ run-not-found    → runNotFoundMessage(runId)  (case a — the named refusal)
        ├─ a run, not stoppable → `already-settled`: NOT an error (case b)
        └─ a run, stoppable     → `raced`: stated honestly, never as success
```

The extra request is on the error path only, so the ordinary stop is one call.

**The named refusal for another fleet's run is `runNotFoundMessage`, which
already says exactly the right thing** and needs no new text:

> Run ids are scoped to the devices your credential is paired with, and a run
> started elsewhere is not visible here.

That is the brief's "named refusal", and it is named by `RunsFailure`'s existing
`run-not-found` kind. **No seventh `StartRefusal` kind is added.** `StartRefusal`
is the vocabulary of *refusing to start a run* — six ways a run may not begin,
all of them about money, keys or dispatch. None of them can describe a stop, and
adding one would put a kind into `renderCreateRefusal`'s exhaustive `wayOut` map
that no create can ever produce. The stop rides `RunsFailure`, which is the
channel every other run tool already returns on.

### D3 — `isStoppable` is a third predicate, declared exhaustively

Neither `isSettled` nor `TERMINAL_RUN_STATES` (which lives in `apps/api` and is
not importable from here) answers *will the stop endpoint write to this run*.
`runs.ts` gains one exhaustive switch that does:

```ts
export function isStoppable(state: RunState): boolean   // running, retrying, awaitingAnswer, paused
```

Exhaustive over `RunState` with the `const exhaustive: never` tail this file
already uses twice, so a ninth state added to the contract fails to compile here
rather than silently becoming stoppable. It is pinned against the API's set by a
test that lists all eight states, so the two cannot drift without a red test.

The rendered sentence is per-state rather than one phrase, because `stalled` is
terminal to the API but is not "finished" to a person, and telling someone their
stalled run was "already done" is a lie about a run that failed to progress.

### D4 — `get_credits` reads, and there is no route it could use to grant

The tool issues exactly one request: `GET /v1/credits`. `POST /v1/credits/top-up`
exists and is **deliberately not exposed**. It is the one route on that
controller that reaches a payment provider and returns a checkout handoff; an
agent that can call it can begin taking money from a person without one being
present. The controller's own header states the design this preserves:

> **There is no route that adds credits.** … an endpoint taking `{ cents }` and
> adding them, however well guarded, is one refactor away from being reachable
> by anybody who can authenticate a device.

Held by a test, not by review: `get_credits` is asserted to issue exactly one
request, to a URL ending `/v1/credits`, with method `GET` — so a later edit that
reaches the till fails the suite. The description says out loud that the tool
cannot add credits and that topping up is a thing a person does in the app.

### D5 — The gated arm renders as a stated sentence, never a zero balance

`creditsViewSchema` is a discriminated union on `access` whose `not-subscribed`
arm has no balance field at all — `DOS-credits` made that a type-level guarantee
so that "a `$0.00` balance offered to somebody who cannot have one" is
unrepresentable. `renderCredits` switches exhaustively on `access` with a `never`
tail, so a third arm is a compile error, and the gated arm renders the reason,
both plan prices and the Apple note — the same content the macOS card draws.

This is `DESIGN.md`'s "an unreachable machine is dimmed, never hidden" rule in
its textual form, which `render.ts`'s header already claims as rule 3: state the
gate, never render a dead control or an empty number.

`balanceText` and `runsEstimate` are used as the server composed them rather than
re-derived — `formatMoney(availableCents, 'exact')` and the `≈ 8–24 fast runs`
band. Recomputing either here would give the agent surface a third wording for a
number the web and the Mac already agree on, and the estimate is a **band**,
which is `render.ts` rule 1.

### D6 — `app_doctor` gains a credits row; stop rides the runs row

`app_doctor` probes rather than assumes. Credits is a distinct capability group
that a self-hosted deployment pinned to an older `apps/api` may not serve, so it
gets its own probed row that degrades to a stated sentence. `stop_research` uses
the same `/v1/runs` endpoints as the other run tools, so it belongs on the
existing runs row, and that row's sentence is widened to name it.

The credits probe is a `GET` like every other probe. `app_doctor` never writes.

### D7 — A ledger tool is deferred, not forgotten

The brief's prose mentions `DOS-ledger`'s labelled transactions, but its title
and its "done" list both name **two** tools, and `GET /v1/ledger` is a different
surface with its own shape (labelled entries, per-run cancel). Building it here
would be scope this item was not given. DC-1 records it.

---

## 4. The design contract, for a change that draws no pixels

`render.ts`'s three textual analogues of `DESIGN.md`, applied to the two new
renders:

1. **Costs are bands, never quotes.** `renderCredits` prints `runsEstimate` — a
   band — verbatim, and `balanceText` exactly, because a balance is a fact and a
   forecast is not. No arithmetic here turns one into the other.
2. **No fake progress percentages.** `renderStopped` delegates the run body to
   `renderRun`, which already cannot produce one.
3. **Stated, never hidden.** The gated credits arm is rendered in full rather
   than reduced to an empty balance; an already-settled stop is stated rather
   than reported as either success or failure.

And one this item adds, from the brief: **a write says which kind of write it
is.** Two phrases, two annotations, asserted over the table.

---

## 5. Acceptance criteria

- **AC-T1** `stop_research` carries `readOnlyHint: false` and `destructiveHint:
  true`, says `DESTROYS WORK IN FLIGHT`, and does **not** say `SPENDS MONEY`.
- **AC-T2** `create_research` remains the only tool that says `SPENDS MONEY`,
  and remains `destructiveHint: false`. Exactly two tools are not read-only.
- **AC-T3** Stopping an already-settled run is a stated result, not an error, and
  names the state it was already in. `stalled` is worded as stalled, not as done.
- **AC-T4** Stopping a run on another fleet returns the `run-not-found` refusal,
  which names fleet scoping. No new `StartRefusal` kind exists.
- **AC-T5** With the run endpoints absent, `stop_research` returns
  `RUNS_UNAVAILABLE_MESSAGE` naming `DOS-run-lifecycle`, like every run tool.
- **AC-T6** `get_credits` issues exactly one request, `GET /v1/credits`, and
  never `/credits/top-up` or any non-GET.
- **AC-T7** A `not-subscribed` view renders the reason and the plans and carries
  no balance figure. An `entitled` view renders the server's own `balanceText`
  and `runsEstimate`.
- **AC-T8** No URL from any response body is fetched (AC6), and the credential
  appears in no output of either tool (AC10).
- **AC-T9** `app_doctor` probes credits and reports it per capability group.
- **AC-T10** The table is twelve tools; `pack.test.ts` still proves the tarball
  carries no `@dossier/contract` runtime dependency.

### Traceability

| AC | How it is held | Test |
|---|---|---|
| AC-T1 / AC-T2 | two exported phrases; `WRITES`, `PAID` and `DESTRUCTIVE` are three separate lists | `tools.test.ts`, `rpc.test.ts`, `apps/web` `route.test.ts` |
| AC-T3 | `isStoppable`, exhaustive over `RunState`; `STOP_SETTLED_WORDS` worded per state | `runs.test.ts`, `tools.test.ts` |
| AC-T4 | `getRun`'s existing `run-not-found`; `RunsFailure` reused | `runs.test.ts`, `tools.test.ts` |
| AC-T5 | `getRun`'s collection probe, unchanged | `runs.test.ts`, `tools.test.ts` |
| AC-T6 | one request asserted by URL and method | `tools.test.ts`, `rpc.test.ts` |
| AC-T7 | exhaustive switch on `access` with a `never` tail | `tools.test.ts`, `rpc.test.ts` |
| AC-T8 | every request built from a configured origin + validated segment | `tools.test.ts` origin assertion |
| AC-T9 | probed row, degrading to a sentence | `tools.test.ts` |
| AC-T10 | table length | `server.test.ts`, `pack.test.ts`, `apps/web` `route.test.ts` |

---

## 9. Progress — delivered 12 August 2026

Branch `feature/DOS-app-mcp-tools`, worktree `.worktrees/DOS-app-mcp-tools`.
Both tools built as specified; no `apps/api` change was needed (A3 held).

### Two defects found while building

**1. The package was double-counting its own test suite.** `render.test.ts`
carried `import { aRun } from './runs.test.js'`. Vitest registers the tests in
any module a spec file imports, so every test in `runs.test.ts` was being
registered a second time under `render.test.ts` — the suite was green and the
count was fiction. The reported baseline of 241 contained **23 phantom
duplicates**; the real figure was 219. Adding a second importer would have made
it three copies, which is how it was noticed: the count rose by 67 for 24 new
tests.

The fixture moved to `runs.fixture.ts`, a module that is not itself a test, and
all three spec files import it from there. It is still validated against the
contract's own `runSchema` in `runs.test.ts`, so the property that mattered when
it lived there is unchanged. 242 passed is therefore a **real** 242 where the
old 241 was a real 219.

**2. `apps/web` pinned the tool count at ten.** `/api/mcp` serves the same table
in-process, and its route test is the one place the partition is proved over
real HTTP rather than over the table object. It now asserts both axes there too.
The "ten tools" wording in `route.ts` and `.env.example` had gone stale in the
same edit.

### Acceptance, for a surface with no pixels

There is no Playwright lane here — the product surface is a tool table an agent
reads. The equivalent is the transport: `rpc.test.ts` drives `stop_research` and
`get_credits` end-to-end through real `tools/call` messages and asserts the
rendered text and the exact URLs reached, and `apps/web`'s route test does the
same over HTTP. `pack.test.ts` still builds the real tarball and proves no
`@dossier/contract` runtime dependency.

### Gate

`pnpm exec turbo run lint typecheck build test --force` — 24 successful, 24
total; `Cached: 0 cached, 24 total`. `dossier-app-mcp` 242 passed | 1 skipped
(the skip is `pack.test.ts`'s, pre-existing). `packages/mcp`: 0 diff lines.

Stopped before merge, as instructed.

### Out-of-family gates

`codex: opted out (ORCHESTRATOR.md) -> claude`. The three cross-family reviews
this pipeline routes to `gpt-5.6-sol` (triage spec review, plan review, the
Phase-D completeness critic) ran in-family under the fleet's
`external-model-clis: off` policy. A logged downgrade, not a skipped gate.

---

## 6. Assumptions

- **A1** `POST /v1/runs/:id/stop` answering a bare `Run` (not `{ run }`) — read
  from the controller's return type, and parsed with `runResponseSchema`, so a
  mismatch is a stated field-path sentence rather than a crash.
- **A2** A deployment that serves `/v1/runs` serves `/v1/runs/:id/stop`. If a
  pinned older deployment serves the collection but not the stop, the 404 falls
  to the `getRun` probe and reports the run's live state as a race (D2's fourth
  branch) rather than as "no such run". Stated, never silent.
- **A3** `apps/api` is not modified. A sibling holds it this wave.

---

## 7. Deferred children

| Id | What | Why not now |
|---|---|---|
| DC-1 | A ledger tool over `GET /v1/ledger` | The brief's title and "done" list name two tools; the ledger is a third surface with its own shape (D7) |
| DC-2 | `POST /v1/ledger/:runId/cancel` as a tool | A second destructive verb, and the money one. Wants the same explicit briefing this item gave the stop |
| DC-3 | The clarifying-question round trip | `DOS-app-mcp` DC-5 / `DOS-app-mcp-publish` DC-2, still unbuilt. `awaitingAnswer` is now stoppable *and* answerable, and only one of those is offered |
