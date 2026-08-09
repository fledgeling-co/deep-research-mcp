# spec-DOS-app-mcp-publish — ship the app server, and close its wire

**Status:** In Review
**Id:** `DOS-app-mcp-publish` (allocated in `docs/features-to-triage/LEDGER.md`)
**Surface:** `packages/app-mcp` (owner) · `apps/web` (one new route) · `apps/macos` (two new files, no `Package.swift` change)
**Integration branch:** `ai/monorepo-and-design-contract`
**Branch:** `feature/DOS-app-mcp-publish` · **Worktree:** `.worktrees/DOS-app-mcp-publish`
**Design authority:** `design/DESIGN.md`; behaviour authority `design/mocks/html/dossier-macos-mock.html`
**Triaged:** 9 August 2026

---

## 1. The original details, verbatim

From `docs/features-to-triage/DOS-app-mcp-publish.md`:

> Three things that item deliberately left:
>
> 1. **Reconcile the run wire shape into `packages/contract`** now that
>    `DOS-run-lifecycle` has landed. This was named the highest-value deferral.
> 2. **Publish `dossier-app-mcp` to npm**, which needs bundling or a published
>    `@dossier/contract`.
> 3. **Host it in-process** from `apps/macos` and `apps/web`, so an agent on a
>    machine with the app installed reaches it without a separate install.
>
> **Acceptance sketch**
> - The run tools speak `packages/contract` types rather than a local shape.
> - `npx dossier-app-mcp` works from a clean machine.
> - A locally-hosted instance is reachable from a configured agent without npm.
> - `create_research` still says it spends money and still carries
>   `readOnlyHint: false`.
>
> **Open questions**
> - Whether `@dossier/contract` is published or bundled. Publishing a second
>   package has a maintenance cost; bundling duplicates the types in the tarball.

---

## 2. Codebase grounding — the wire is not merely stale, it is broken

`DOS-app-mcp` shipped against an assumption (its A1: *"the run endpoints are
`POST /v1/runs` and `GET /v1/runs/:runId` … carrying at minimum
`{ runId, state }`"*) and said that assumption was the one most likely to need
reconciling. `DOS-run-lifecycle` merged a different shape. Read side by side:

| | `packages/app-mcp/src/runs.ts` (today) | `@dossier/contract` + `apps/api` (merged) |
|---|---|---|
| run identifier | `runId` | `id` |
| run states | `queued running stalled paused completed failed cancelled` | `running retrying awaitingAnswer paused stalled done failed cancelled` |
| stated sentence | `detail` | `reason` |
| `GET /v1/runs/:id` body | `{ run: … }` | a bare `Run` |
| `GET /v1/runs` body | `{ runs: [] }` | `{ runs: [], now }` |
| `POST /v1/runs` body | `{ question, targetId?, tier? }` | `StartRunDto` — `targetId` is **required** |
| refusal | `{ ok:false, reason, message, charged, refusals[], alternatives[] }` | `{ ok:false, refusal: { kind, message, detail, charged } }` |
| absent from the client | — | `summary`, `tier`, `members[]`, `originDeviceId`, `lastProgressAt` |

Every one of the four run tools fails against the merged API, and each fails in a
way that reads as something else:

- `get_research_status` parses `{ run }` against a bare `Run`, so a **live run
  reports "the deployment answered with a run this server could not read"**.
- `list_research_runs` parses `runId` against `id`, same outcome.
- `create_research` posts no `targetId`, so Nest's `ValidationPipe` answers 400
  and the client renders it as `rejected`, not as the fixable mistake it is.
- Worse, `GET /v1/runs/:id` answers **404 for a run that does not exist**
  (`NotFoundException('No such run')`), and the client maps every 404 on that
  path to `RUNS_UNAVAILABLE_MESSAGE` — so a typo'd run id currently tells an
  agent *"this Dossier deployment does not expose research runs yet"*. That is
  the graceful-degradation sentence, delivered as a lie about a working
  deployment.

So DC-2 is not a tidy-up. The one paid verb in this product is unreachable from
the one server whose purpose is to let an agent reach it.

### What already exists and is therefore not in scope to build

| Thing | Where |
|---|---|
| The run vocabulary — `runSchema`, `runStateSchema`, `startRunRequestSchema`, `startRunResponseSchema`, `startRefusalSchema`, `runListResponseSchema`, `runMemberSchema`, `RUN_TIERS`, `formatElapsed`, `progressOf`, `isLiveRunState` | `packages/contract/src/lifecycle.ts` |
| The endpoints | `apps/api/src/runs/runs.controller.ts` — `GET /v1/runs`, `GET /v1/runs/:id`, `POST /v1/runs`, `POST /v1/runs/:id/stop`, the question routes |
| Ten tools, two transports, the client, the config, 166 tests | `packages/app-mcp` |
| A spawn seam with its own process group, guard-gated | `apps/macos/Sources/DossierRunLifecycle/Spawn/` (`ProcessSpawning`) |
| Invocation-as-a-value, environment by allowlist | `apps/macos/Sources/DossierRunners/RunnerExecution.swift` (`RunnerInvocation`) |
| A bearer-authenticated route-handler idiom | `apps/web/app/api/*/route.ts`, `apps/web/lib/devices.ts` `resolveOwner` |
| A tag-triggered npm release with provenance | `.github/workflows/release.yml` (the engine's) |

---

## 3. Decisions

### D1 — The contract needs **no change**; the client stops speaking a dialect

"Reconcile the run wire shape into `packages/contract`" has a direction, and the
direction is not the one the phrasing suggests. `DOS-run-lifecycle` already put
the whole vocabulary in `packages/contract/src/lifecycle.ts`, pinned to Swift by
`lifecycle.fixtures.json`. There is nothing to move there and nothing to add.

The change is **entirely on the client**: `packages/app-mcp/src/runs.ts` deletes
its parallel declaration and imports the contract's, exactly as
`packages/app-mcp/src/control.ts` already does for the device, budget and spend
vocabulary. Its own header says why this is right — *"there is no local type for
a device, a budget row or a spend decision, and that is the point of this package
living inside the workspace: the compiler refuses a second definition rather
than a reviewer noticing one."* The run seam was the one place that rule was
suspended, for a stated reason that has now expired.

**This also keeps the diff off a named sibling surface.** `packages/contract/src/index.ts`
is one of the files the fleet expects concurrent edits in; zero lines change there.

### D2 — A 404 on the item path is disambiguated, not guessed

`GET /v1/runs/:id` answers 404 for both "no such run" and "this deployment has no
run endpoints", and the two need opposite sentences. The client resolves the
ambiguity by **asking the collection**: on a 404 from the item path it issues one
`GET /v1/runs`, and

- collection answers → the endpoint exists → *"No run with that id on this
  fleet"*, plus the suggestion to call `list_research_runs`;
- collection is **absent** → the deployment genuinely predates run support →
  the existing stated sentence;
- collection is **broken** (5xx, unreachable) → neither of those. That is a third
  condition and gets the collection's own failure message, because reporting a
  broken deployment as "no such run" sends someone to check an id that was never
  the problem.

One extra request, only on an error path, and it replaces an inference with a
measurement. The degradation sentence is kept rather than deleted because a
self-hosted deployment pinned to an older `apps/api` is a first-class case in
this product (APPS-00 § Commercial model), and `app_doctor` reports it.

### D3 — The outbound body is validated against `startRunRequestSchema` before it is sent

`targetId` is required by the API and was optional in the tool. Rather than
silently defaulting it, `create_research` requires it and its description says
where to get one (`list_devices`, or the literal `cloud`). The composed body is
then parsed by the contract's own `startRunRequestSchema` — the same schema the
server's DTO mirrors — so a malformed request is a stated tool error naming the
field, never a 400 an agent has to reverse-engineer.

The alternative considered and rejected: defaulting to `cloud`. `cloud` is not
available to a free user (`fleet.cloud.available` is false without a
subscription), so the default would spend nothing and refuse for a reason the
caller did not choose.

### D4 — Publish by **bundling** the contract, not by publishing it (the open question, answered)

`@dossier/contract` is internal product vocabulary — device, budget, ledger,
lifecycle, sync, entitlement, credits, admin. Publishing it makes every one of
those a public API with a semver obligation, for the sole benefit of one
dependant that ships in the same repo. The maintenance cost is not the release
pipeline, it is that a rename inside `admin.ts` becomes a breaking change to a
package strangers install.

So the build **bundles**: `esbuild` inlines `@dossier/contract` into
`dist/index.js` and `dist/server.js`, leaving `fastmcp` and `zod` as real runtime
dependencies. `@dossier/contract` moves from `dependencies` to `devDependencies`,
because after bundling it is a build-time input and nothing else — a consumer of
`dossier-app-mcp` never installs it, and a `workspace:*` specifier can therefore
never reach a registry as a runtime requirement.

The brief's own objection — *"bundling duplicates the types in the tarball"* — is
true and is the price: the tarball carries the ~4,000 lines of contract logic it
actually calls, tree-shaken. That is the same trade every published bundle makes,
and it buys a package that installs from one `npm i` with no private registry and
no second release to coordinate.

Types are emitted by `tsc` alongside the bundle, with `@dossier/contract`
re-declared as a local `.d.ts` rather than an import, so `dossier-app-mcp/server`
typechecks for an out-of-repo consumer.

**Nothing in this item runs `npm publish`.** Publication is a human act on a tag
(`app-mcp-v*.*.*`), through a workflow this item writes and a gate this item
proves. What is verified here is the artifact: `npm pack`, then installing that
tarball into a scratch directory with no workspace, no pnpm and no repo, and
running the binary.

### D5 — One tool table, three ways in

`DOS-app-mcp` D2 answered "one package, two transports" and the argument was that
the tool table *is* the documentation and two copies drift. Hosting in-process is
a third way in and the same argument decides it: the host does not re-declare
tools, it calls the same `buildTools`.

`src/rpc.ts` adds a **transport-free** JSON-RPC handler over that table —
`initialize`, `tools/list`, `tools/call`, `ping`, `notifications/initialized` —
and `createFetchHandler` wraps it as a standard `(Request) => Promise<Response>`.
Web-standard `Request`/`Response`, so the same function serves a Next.js route
handler, a Nest controller, or anything else, with no framework import in this
package.

It is **stateless**: every POST is a complete JSON-RPC message and the response
is `application/json`. The MCP streamable-HTTP transport permits exactly this; a
`GET` for a server-initiated SSE stream is answered `405` with a stated sentence
rather than left to hang. There is no session id, because there is no session
state to key — every tool call is one HTTP round trip to a deployment.

Hand-rolling five methods was weighed against pulling in
`@modelcontextprotocol/sdk` and adapting its Node-stream transport to Web
`Request`. The five methods are ~150 lines with an exhaustive `switch`; the
adapter is a dependency, a stream shim, and a body of behaviour this package does
not use. The stdio and standalone-HTTP transports still go through `fastmcp`, so
the SDK's own implementation remains the one an `npx` user gets.

### D6 — `apps/web` hosts it at `/api/mcp`, and never anonymously

The route builds its config from the web app's own environment and refuses to
serve unless a token is configured. This is the same reasoning `index.ts` already
applies to the standalone HTTP transport — *"an unauthenticated port here reaches
a tool that spends money AND carries a device credential that speaks for the
whole fleet"* — with one difference that makes it stricter: a Next.js route is on
the public internet by construction, so there is **no anonymous opt-out**. A
deployment with no token configured answers `503` and says which variable to set.

Tokens are compared with `timingSafeEqual` behind a length check, reusing the
same helper shape `server.ts` uses.

### D7 — `apps/macos` hosts it by supervising a Node child, and resolves rather than bundles

The Mac app is Swift and cannot run this server in its own address space. "In
process" for that surface means **the app owns the process**: it starts it on
loopback when the setting is on, stops it when the app quits, and an agent on
that machine points at `http://127.0.0.1:<port>/mcp` with no install step of its
own.

Two files, both in existing targets, so `Package.swift` and `project.yml` are
untouched:

- `DossierRunners/AppMCPHostPlan.swift` — a **value**. Given a resolved server
  entry point, a port and a token it produces the `RunnerInvocation` (executable,
  argv, environment composed by allowlist) and the MCP client-config snippet a
  user pastes. No process, no I/O, fully assertable — the same discipline
  `RunnerExecution` already sets for every runner in this app.
- `DossierRunLifecycle/AppMCPHostSupervisor.swift` — spawns that invocation
  through the existing `ProcessSpawning` seam, keeps the last lines of stderr for
  a diagnostic, and reports one state. Every test injects a fake spawner, so the
  suite starts no process.

The server script is **resolved, never bundled**: committing built JavaScript
into a Swift package as a resource puts a build artifact in git and guarantees it
drifts from `packages/app-mcp`. Resolution order is an explicit override, then a
development path, then `npx dossier-app-mcp` — which is exactly why D4 comes
first: the Mac's host is only a real product path once the package is published.

The credential is passed to the child in its environment and **never in argv**,
because argv is world-readable through `ps` on macOS.

### D8 — `create_research` is unchanged in the ways the brief protects

It still says `SPENDS MONEY`, still states the band through the contract's own
formatter, and still carries `readOnlyHint: false` as the only tool in the table
that does. `tools.test.ts` asserts it over the table, and this item adds the
assertion to the RPC layer too — `tools/list` served over the in-process handler
carries the same annotations, so a host cannot quietly present the paid tool as
free.

---

## 4. The design contract, for a change that draws no pixels

`DOS-app-mcp` §4 mapped three of the nine gated rules onto text and enforced each
with a test. All three are re-verified here because the render changed:

| Rule | Textual form | Test |
|---|---|---|
| Costs are estimate **bands**, never quotes | every cost still goes through `formatCostBand`; `Run.estimate` is now non-nullable in the contract, so the band is always present | `render.test.ts` |
| **No fake progress percentages** | run status prints a state, an elapsed time from `formatElapsed`, and — new — the member counts `progressOf` computes. Those are counts of things, not a fraction of an unknown total; there is still no percentage and no arithmetic that could make one | `render.test.ts` |
| An unreachable machine is **dimmed, never hidden** | unchanged; `renderFleet` still lists every device | `render.test.ts` |

The run-state vocabulary is no longer transcribed from the macOS mock by this
package — it is imported from the contract, which took it from the same mock and
is pinned to the Swift side by fixtures. That is strictly better: the mock is
still the authority, and there is now one reader of it instead of two.

The two states this adds to the render, `retrying` and `awaitingAnswer`, are both
drawn in the mocks (`grok-cli retrying — rate limited, attempt 2 of 30`; the
clarifying-question interview) and neither is a failure state. `paused`,
`stalled` and `retrying` all say plainly that nothing is lost and nothing is
re-charged, because that sentence is what the macOS run-failed frame puts on
screen.

---

## 5. Acceptance criteria

- **AC1** The run tools speak `@dossier/contract` types. `packages/app-mcp`
  declares no run state, no run shape and no refusal shape of its own.
- **AC2** A run created, listed and read against the merged `apps/api` wire
  parses — proved against `lifecycle.fixtures.json` and against the contract's
  own schemas, not against a hand-written fixture this package also authored.
- **AC3** A 404 for an unknown run id says the run does not exist; a 404 because
  the deployment serves no runs says that instead. Neither is guessed.
- **AC4** `npm pack` produces a tarball with no `workspace:` specifier, no
  `@dossier/contract` runtime dependency and no unresolved import of it; that
  tarball installs into a directory with no workspace and its binary runs.
- **AC5** `create_research` says `SPENDS MONEY`, carries `readOnlyHint: false`,
  and is the only tool that does — over the fastmcp table *and* over
  `tools/list` as served by the in-process handler.
- **AC6** `POST /api/mcp` on `apps/web` answers `initialize`, `tools/list` and
  `tools/call` for a request carrying a configured token, and `401` without one.
  With no token configured at all it answers `503`, never anonymously.
- **AC7** The macOS host composes an invocation carrying the credential in the
  environment and never in argv, binds loopback, and reports a stated reason when
  it cannot resolve a server to run.
- **AC8** No URL from a response body is fetched — unchanged from `DOS-app-mcp`
  AC6 and re-asserted, since the run parse now reads more fields.
- **AC9** The credential appears in no tool output, no log line, no error message
  and no rendered config snippet.

## 6. Assumptions

- **A1** `apps/api`'s run wire is stable at the merged shape. `DOS-run-host` and
  `DOS-run-persistence` are in flight and own the *execution* and the *store*
  behind it; neither brief proposes a wire change. If one lands, `src/runs.ts` is
  still the single file that changes.
- **A2** Publication is a human act. This item ships the artifact, the workflow
  and the proof; it does not push to the registry.
- **A3** An agent driving the Mac's hosted server has Node available. It is the
  runtime every MCP client in this category already needs.
- **A4** The web host's device credential is the deployment's own, configured
  server-side. Per-user credentials over one shared route are a different
  feature and would need the fleet identity to come from the session.

## 7. Deferred children

| Id | What | Why not now |
|---|---|---|
| DC-1 | `stop_research`, over `POST /v1/runs/:id/stop` | A write the brief does not ask for. The endpoint exists and the tool is small, but a paid run is exactly the thing not to give an agent an unbriefed verb over. |
| DC-2 | The clarifying-question round trip (`DOS-app-mcp` DC-5) | `POST /v1/runs/:id/questions` and `.../questions/answer` exist now, so this became buildable during this item rather than before it. It is an interview, not a call, and wants its own design. |
| DC-3 | A credits tool | `DOS-credits` shipped a balance; still out of this brief's three items. |
| DC-4 | Wiring the macOS supervisor to a Settings toggle and app lifecycle | `AppMain` and the Settings surface are held by live siblings this round. The supervisor and its plan are complete and tested; the call site is one line in whichever item owns that screen next. |
| DC-5 | Publishing `@dossier/contract` | Reconsider only if a second out-of-repo consumer appears. Bundling is cheaper until then (D4). |

---

## 8. Progress — delivered 9 August 2026

| AC | How it is met | Where it is proved |
|---|---|---|
| AC1 contract types | `packages/app-mcp` declares no run state, shape or refusal; `runs.ts` imports every one from `@dossier/contract` | `runs.test.ts` — the fixture is validated by the contract's own `runSchema` before it is used |
| AC2 the merged wire parses | bare `Run` on the item path, `{ runs, now }` on the list, `startRunResponseSchema` on create | `runs.test.ts` — including a case asserting the OLD wrapper now fails |
| AC3 the 404 is disambiguated | `getRun` probes the collection once, only on the error path | `runs.test.ts` — item-404 + list-200, and item-404 + list-404 |
| AC4 the tarball installs | bundle inlines the contract; declarations are vendored beside it and the specifier rewritten | `pack.test.ts` — packs, extracts outside the workspace, runs the binary, typechecks a consumer |
| AC5 the paid tool is declared paid | one tool with `readOnlyHint: false` saying SPENDS MONEY, over both tables | `tools.test.ts`, `rpc.test.ts`, `apps/web/app/api/mcp/route.test.ts` |
| AC6 `apps/web` hosts it | `POST /api/mcp`, 401 without a token, **503 with none configured** | `route.test.ts` — seven cases including the not-configured one |
| AC7 the Mac hosts it | credential in the environment, never argv; `--host 127.0.0.1`; a stated reason per refusal | `AppMCPHostPlanTests`, `AppMCPHostSupervisorTests` |
| AC8 no URL from a body | unchanged and re-asserted after the run parse grew | `reports.test.ts` |
| AC9 the credential never appears | asserted over tool output, HTTP responses, the config snippet and the supervisor's transcript | `config.test.ts`, `rpc.test.ts`, `route.test.ts`, `AppMCPHostPlanTests` |

### Four defects found while building, not after

1. **The run tools were broken, not merely stale.** Every one of the four failed
   against the merged wire, and `get_research_status` failed by lying: a 404 for
   an unknown run id was rendered as "this deployment does not expose research
   runs yet". Found by reading `runs.controller.ts` beside `runs.ts`, not by a
   test — nothing in this package could have failed, because both sides of its
   only assertion were written here.
2. **The first bundle died on its own first line.** `Dynamic require of "zod" is
   not supported` — esbuild's shim for a CommonJS `require` of an external
   package. Typecheck passed and the pack succeeded. Only running the packed
   binary outside the workspace showed it, which is why `pack.test.ts` does that.
3. **`GET /v1/runs` takes no query parameters.** The client sent `?limit=` and
   told the caller it was the number returned; the server discarded it and
   answered its own ceiling.
4. **`zod` was on `catalog:`, whose specifier is `latest`.** `pnpm publish`
   writes that verbatim, so the tarball would have declared an unpinned runtime
   dependency (CP §4 A06). Caught by the pack test's own pinning assertion.

### One thing deliberately not done

`npm publish` was not run. Publishing is public and irreversible, and this item
ships the artifact, the workflow and the proof rather than the act.

### Acceptance, run against the built bundle rather than the source

`node dist/index.js --transport http --port 8799 --host 127.0.0.1`, out of a
packed tarball's directory:

```
Listening on http://127.0.0.1:8799/mcp
node  88214  TCP 127.0.0.1:8799 (LISTEN)        # lsof — IPv4 loopback, not *:8799
POST /mcp with no token                → 401
POST /mcp initialize with a token      → protocolVersion 2025-06-18,
                                          serverInfo dossier-app 0.1.0
```

The `lsof` line is the evidence for the claim the Mac host makes: `--host` binds
the loopback interface and nothing else, so a laptop on a café network is not
serving a money-spending tool to it.
