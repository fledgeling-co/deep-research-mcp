# spec-DOS-app-mcp — the `dossier-app-mcp` package

**Status:** In Review
**Id:** `DOS-app-mcp` (pre-allocated by the fleet; see `ORCHESTRATOR.md`)
**Surface:** `packages/app-mcp` (new). Consumes `apps/api` and `apps/web`; hosted by `apps/macos` and `apps/web` later.
**Integration branch:** `ai/monorepo-and-design-contract`
**Branch:** `feature/DOS-app-mcp` · **Worktree:** `.worktrees/DOS-app-mcp`
**Design authority:** `design/DESIGN.md`; behaviour authority `design/mocks/html/dossier-macos-mock.html` (run states, the refusal card) and `dossier-web-mock.html` (the published report page)
**Triaged:** 9 August 2026

---

## 1. The original details, verbatim

From `docs/features-to-triage/DOS-app-mcp.md`:

> **What** — A second MCP server, published as `dossier-app-mcp`, layered above
> the research server and also served from inside the Mac app and the web app.
> It exposes app actions rather than research primitives: create a run, return
> the web app URL for the generated report, return each available MD file
> individually, and surface any errors and any budget issues. It takes a
> configurable cloud URL so it can point at our cloud, a self-hosted deployment,
> or localhost.
>
> **Why** — It is what lets an agent drive the product rather than only the
> engine. Shipping it separately keeps cloud-client dependencies and auth out of
> the research server, which is a single deployable with no database by design.
>
> **Acceptance sketch**
> - `create_research` returns a handle immediately and never blocks for the run.
> - A completed run returns the report URL plus each MD file as a distinct entry.
> - A run blocked by a budget returns the budget issue in the tool result — not
>   an opaque failure.
> - Pointing the server at a self-hosted URL works with no code change.
> - Tool descriptions state which tools spend money (`readOnlyHint: false`).
>
> **Open questions**
> - One package with two transports, or two? (APPS-00 open question 4.)
> - Whether it re-exports any research tools or strictly composes over them.

`APPS-00-product-brief.md` § The app MCP server adds the read side:

> Read operations follow: fleet state, run status, budgets and usage, credits.

and § Budgeting adds the criterion this feature is the machine-readable half of:

> A budget that would be exceeded blocks the run *before* spend, and the reason
> surfaces through the app MCP server's result (see above) as well as the UI.

---

## 2. Codebase grounding

### What exists and is therefore not in scope to build

| Thing | Where | What it gives this feature |
|---|---|---|
| Device credential auth | `apps/api/src/auth/device-credential.guard.ts` | `Authorization: Bearer <credential>`; establishes the fleet every query is scoped by |
| Fleet state | `GET /v1/fleet` (`devices.controller.ts`) | `Fleet` — devices, `isSelf`, cloud entry |
| Dispatch guard | `POST /v1/dispatch/preflight` | `DispatchDecision`, 200 either way, `charged: false` on refusal |
| Per-key budgets | `GET /v1/budgets`, `POST /v1/budgets/preflight` | `BudgetsResponse`, `SpendDecision` |
| Report publishing + listing | `POST/GET /api/reports` (`apps/web`) | bearer-authenticated via `resolveOwner`; returns `url` per report |
| Published report page | `GET /r/<slug>` (`apps/web`) | the shareable artifact |
| Artifact downloads | `GET /r/<slug>/download/<kind>`, `kind ∈ {source, distilled, html}` | the MD files, proxied not redirected, availability-gated |
| Shared vocabulary | `packages/contract` | `Device`, `Fleet`, `CostBand`, `BudgetRow`, `SpendDecision`, `DispatchDecision`, `formatCostBand`, `formatDeviceDetail`, `formatMoney` |
| MCP idiom | `packages/mcp/src/server.ts` | `fastmcp` `addTool({ name, description, annotations, parameters, execute })` |

### What does not exist

**Run creation and run status.** There is no run model, no `POST /v1/runs`, no
run id anywhere in merged code. `DOS-run-lifecycle` owns it and is **in flight in
a sibling worktree as this is written** (`.worktrees/DOS-run-lifecycle`, created
9 August 00:23). Section 4 states how this feature handles that.

**Credits.** `DOS-credits` is Wave 4 and gated on `DOS-auth-billing`. No credit
balance exists to read. No credits tool ships here; a tool whose only possible
answer is "not available in this deployment" is noise, not a read operation.

---

## 3. Decisions

### D1 — `packages/app-mcp`, inside the pnpm workspace

`CLAUDE.md` already names the path and the package name. The package is
`dossier-app-mcp` and it lives at `packages/app-mcp/`.

Unlike `packages/mcp`, it is **inside** the pnpm workspace. That is the whole
point: it depends on `@dossier/contract`, so the compiler enforces that it uses
the product's one device model and one budget model rather than describing them
again. `ORCHESTRATOR.md` records a duplicate device table that had an actual
duplicate-key reproduction; a client that re-typed `BudgetRow` would be the same
mistake with the same shape.

**It is `private: true` today and therefore not yet published.** A package with a
`workspace:*` dependency on a private package cannot be `npm publish`ed as-is —
it needs either a bundling build step or `@dossier/contract` published alongside
it, and that is a release-pipeline decision with a provenance story attached, not
a code change. Deferred as **DC-1**. The name is claimed now so nothing else
takes it and so the `bin` entry is stable.

### D2 — One package, two transports (APPS-00 open question 4, answered)

`stdio` for an agent on your own machine (`npx dossier-app-mcp`), and streamable
HTTP (`--http`, `--port`) so `apps/macos` and `apps/web` can host it in-process
behind their own origin.

One package, because the tool table *is* the documentation for this server, and
two packages would be two copies of it that drift. The transports differ by four
lines at the bottom of `index.ts`; the config, the client, the tools and the
tests are shared. `fastmcp` carries both natively.

### D3 — It strictly composes; it re-exports nothing (second open question, answered)

`dossier-app-mcp` exposes no research primitive. Three reasons, in order of
weight:

1. **Different credentials.** This server authenticates with a paired *device*
   credential. The research server authenticates with *provider API keys*. A
   proxy would have to hold both, which is precisely the coupling the brief says
   shipping separately avoids.
2. **Different lifetime.** The research server has ~40 tools and ships on its
   own release cadence. A re-exporting proxy must track every one of them or
   silently lag.
3. **Different job.** An agent that wants `research_plan` installs
   `dossier-research-mcp`. Installing both is normal and each says what it is.

The server's `instructions` string says this plainly, because an agent that
expected research primitives here needs to be told where they are.

### D4 — Two origins, the second defaulting to the first

The brief says "a configurable cloud URL", singular. The deployment is currently
two origins: `apps/web` on `:3100` (`dossier.local`) and `apps/api` on `:3101`
(`api.dossier.local`).

- `DOSSIER_CLOUD_URL` — **required.** The Dossier app origin. Reports live here
  and published report URLs are built on it.
- `DOSSIER_API_URL` — **optional, defaults to `DOSSIER_CLOUD_URL`.** Where the
  `/v1` control plane is served.

Behind one reverse proxy, or hosted inside the Mac app on localhost, one variable
is enough and the brief's sentence is literally true. Where the split exists, the
second variable covers it without pretending it does not. Both accept any origin
— our cloud, a self-hosted deployment, `http://localhost:3100` — and neither is
compiled in, which is the acceptance criterion.

`http://` is permitted (localhost and LAN self-hosting is the free tier's whole
shape). A non-loopback `http://` origin emits a startup warning naming the
credential that would travel in clear.

### D5 — Auth is the paired device credential, and nothing new

`DOSSIER_DEVICE_CREDENTIAL` is the 32 bytes `apps/api` hands back once at
redemption. Sent as `Authorization: Bearer`. `apps/web`'s `resolveOwner` accepts
the same credential and resolves the report owner through `GET /v1/fleet`, so one
secret reaches both origins and there is one device identity in the product.

The credential is never logged, never echoed into a tool result, and never
rendered by the doctor tool — which reports only whether one is *configured* and
whether it *resolved*.

### D6 — The run seam, and how it degrades before `DOS-run-lifecycle` lands

This server speaks three run endpoints on the API origin:

| Call | Endpoint | Returns |
|---|---|---|
| create | `POST /v1/runs` | a run handle, or a stated refusal |
| status | `GET /v1/runs/:runId` | a run |
| list | `GET /v1/runs` | recent runs |

They are declared in exactly one file, `src/runs.ts`, whose header says that
`DOS-run-lifecycle` owns the server side. If that item names a field differently,
that file is the only thing that changes.

**A 404 or 501 from these paths is reported as a stated condition, not an error**:
"this deployment does not expose research runs yet — `DOS-run-lifecycle` builds
that endpoint". The rest of the server is unaffected, because fleet, budgets,
reports and the MD files all run against endpoints that are merged and working
today. That is the difference between shipping a package with one pending seam
and shipping nothing.

Response parsing requires only the fields the tools actually read and ignores
unknown ones, so a richer server response does not break this client.

### D7 — Each MD file individually, and never a report inline by accident

`get_report` returns the report's public URL plus **one entry per available
artifact** — kind, filename, content type, download URL, and whether it is
currently readable. Never concatenated, never summarised into one blob. That is
the brief's second acceptance criterion read literally.

`read_report_file` fetches **one** file and returns its text under a stated
character ceiling, saying when and by how much it truncated. The engine's own
rule applies with the same force here: a ~60,000-token report returned inline is
how a caller's context dies, and `research_read` exists in the other server for
exactly this reason.

### D8 — No URL from a response body is ever fetched

Every outbound request is built from a **configured origin** plus path segments
this package validated: a slug that passed `isReportSlug`'s alphabet and length
check, and an artifact kind from a closed set. The report list returns absolute
URLs for the caller to *show a human*; this server never dereferences one.

That is not defensive padding — a server that fetched a URL out of a response
body would let whatever wrote that row make this process issue requests on its
behalf (CP §4 A10). Every fetch also carries `AbortSignal.timeout` (CP §6.12), so
a hung upstream cannot wedge a stdio server that has no other way to be
interrupted.

### D9 — Tool descriptions are the agent's only documentation

The engine's discipline, applied without exception:

- A tool that spends money says **SPENDS MONEY** in its description, states the
  cost band, and carries `readOnlyHint: false`.
- Every read tool carries `readOnlyHint: true`.
- A description says what the tool is *for* and what it costs, not merely what it
  does. `packages/mcp/src/server.ts` records a defect worth repeating here: a
  `readOnlyHint: true` on a paid tool "told callers a paid call was free to
  retry".

This is gated by a test over the tool table, not by review.

### D10 — A refusal is a result, not an exception

A budget refusal, a dispatch refusal, an unreachable target, a withdrawn report:
each is the correct outcome of a correct request and comes back as a successful
tool call carrying the refusal, its reason, its numbers and what to do about it.
`apps/api` already answers 200-with-a-decision for exactly this reason, and an
agent that has to parse a status code to find a message the body already carries
will get it wrong.

Only a transport failure, a missing configuration, or an unparseable response is
an error.

---

## 4. The design contract, for a package that renders no pixels

`DOS-app-mcp` is logic-only and draws nothing, but three of the nine gated rules
have exact textual analogues, and each is enforced by a test:

| Rule (DESIGN.md) | Textual form here | Test |
|---|---|---|
| Costs are estimate **bands**, never quotes | every cost this server prints is `~$3–7` via the contract's `formatCostBand`; no tool ever prints a single number as *the* cost | `renders.test.ts` |
| **No fake progress percentages** | run status prints a state and a mono elapsed time; there is no percentage field in the render and no arithmetic that could produce one | `renders.test.ts` |
| An unreachable machine is **dimmed, never hidden** | `list_devices` lists every paired device including the unreachable ones, each with its stated reason (`unreachable · last seen 3 days ago`) | `renders.test.ts` |

The remaining six rules are about fills, colour and typefaces and have no
counterpart in a text protocol. Recorded here so a reviewer can see they were
considered rather than skipped.

Run-state vocabulary is taken from the macOS mock rather than invented:
`running`, `stalled`, `paused`, `failed`, `cancelled`, `completed`, plus
`queued` — the state a run created by `create_research` occupies before a runner
picks it up, which the acceptance criterion "returns a handle immediately and
never blocks" requires to exist.

---

## 5. The tool table

| Tool | Spends | `readOnlyHint` | Works today? |
|---|---|---|---|
| `create_research` | **yes** | `false` | needs the run seam (D6) |
| `check_budget` | no | `true` | **yes** — `POST /v1/budgets/preflight` |
| `get_research_status` | no | `true` | needs the run seam |
| `list_research_runs` | no | `true` | needs the run seam |
| `list_reports` | no | `true` | **yes** — `GET /api/reports` |
| `get_report` | no | `true` | **yes** |
| `read_report_file` | no | `true` | **yes** — `GET /r/<slug>/download/<kind>` |
| `list_devices` | no | `true` | **yes** — `GET /v1/fleet` |
| `get_budgets` | no | `true` | **yes** — `GET /v1/budgets` |
| `app_doctor` | no | `true` | **yes** |

`create_research` is the only tool in the table that spends money, and it is the
only one with `readOnlyHint: false`.

---

## 6. Acceptance criteria

- **AC1** `create_research` returns a handle immediately. The client never waits
  on run completion; the request carries a bounded timeout and the tool returns
  whatever the create call answered.
- **AC2** A completed run's status carries the report's public URL and each
  available MD file as a distinct entry.
- **AC3** A run refused by a budget comes back as a successful tool result
  carrying the provider, the estimate band, the remainder, the reset date and
  `nothing has been charged` — every offending provider, not only the first.
- **AC4** Changing `DOSSIER_CLOUD_URL` re-points the whole server. No origin is
  compiled in; a self-hosted or localhost URL works with no code change.
- **AC5** Every money-spending tool says so in its description and carries
  `readOnlyHint: false`; every other tool carries `readOnlyHint: true`.
- **AC6** No URL taken from a response body is ever fetched.
- **AC7** With the run endpoints absent, every other tool still works and the run
  tools state the reason rather than failing opaquely.
- **AC8** `read_report_file` never returns more than its stated ceiling and says
  when it truncated.
- **AC9** Both transports start from one binary and serve the same tool table.
- **AC10** The credential appears in no tool output and no log line.

---

## 7. Assumptions

- **A1** The run endpoints are `POST /v1/runs` and `GET /v1/runs/:runId` on the
  API origin, carrying at minimum `{ runId, state }`. Named by this feature
  because `DOS-run-lifecycle` had not landed one when this was written. **This
  is the assumption most likely to need reconciling at merge** (DC-2).
- **A2** `dossier-app-mcp` is not published in this item (D1, DC-1).
- **A3** Credits are out of scope until `DOS-credits` (§2).
- **A4** The web app's `/api/reports` stays bearer-authenticated. Its own
  `lib/devices.ts` names "the native clients and the app MCP server" as the
  publishers that send the header, so this is agreement rather than a new
  requirement.
- **A5** A read-only server does not publish reports. `POST /api/reports` is a
  write performed by whatever executed the run, not by an agent driving the
  product, so no publish tool ships here.

## 8. Deferred children

| Id | What | Why not now |
|---|---|---|
| DC-1 | Publish `dossier-app-mcp` to npm with provenance | Needs a bundling build or a published `@dossier/contract`, plus a release workflow — a pipeline decision |
| DC-2 | Reconcile the run wire shape into `packages/contract` | `DOS-run-lifecycle` owns the server side and is in flight; the shared vocabulary belongs in `packages/contract` once it exists there |
| DC-3 | Host the server in-process from `apps/macos` and `apps/web` | The HTTP transport is built and testable standalone; embedding it is each host's own work |
| DC-4 | A credits tool | `DOS-credits`, Wave 4 |
| DC-5 | Clarifying-question round trip | `/dossier-report`'s interview is `DOS-run-lifecycle`'s push path |

---

## 9. Progress — delivered 9 August 2026

`packages/app-mcp/`, seven source modules and eight test files. Nothing outside
that directory changed except `docs/`, `CLAUDE.md`'s package table, the ledger
row, and `pnpm-lock.yaml`. Verified: **0 diff lines** against
`packages/mcp`, `apps/`, `design/`, `packages/contract` and `ORCHESTRATOR.md`.

| AC | How it is met | Where it is proved |
|---|---|---|
| AC1 handle immediately | `createRun` is one request and one parse; nothing waits on a state change | `runs.test.ts` — one POST, one call |
| AC2 report URL + each file | `renderRun`/`renderReport` list three artifacts as three entries with their own URLs | `render.test.ts`, `reports.test.ts` |
| AC3 budget refusal as a result | `createRefusalSchema` reuses the contract's `spendRefusalSchema`; every offending provider rendered | `runs.test.ts`, `render.test.ts`, `tools.test.ts` |
| AC4 re-pointable | two origins from env, normalised, nothing compiled in | `config.test.ts` (five origin shapes) |
| AC5 paid tools declared | exactly one tool has `readOnlyHint: false` and says `SPENDS MONEY` | `tools.test.ts`, and `tools/list` over live HTTP |
| AC6 no URL from a body is fetched | every request built from a configured origin + validated segment | `reports.test.ts` asserts no request left the configured origin |
| AC7 degrades honestly | 404/501 → a stated sentence naming `DOS-run-lifecycle` and what still works | `runs.test.ts`, `tools.test.ts`, `app_doctor` |
| AC8 truncation stated | ceiling clamped both ends, note non-null exactly when truncated | `reports.test.ts` |
| AC9 one table, two transports | table built once by `buildTools`; both transports register it | `server.test.ts`, and a live HTTP `tools/list` returning all ten |
| AC10 credential never printed | attached in one place; seven failure paths asserted clean, with a negative control | `config.test.ts`, `client.test.ts` |

### Three defects found while building, not after

1. **`z.string().url()` is not a scheme check.** Zod 4 passed
   `javascript:alert(1)` for a report URL this server returns for a human to
   click. Replaced with an explicit protocol check (CP §4 A03).
2. **The startup line advertised an address that refused the connection.**
   `fastmcp` binds the hostname, which resolves to `::1` first on macOS, so
   `http://127.0.0.1:<port>` was wrong. Found by curling it rather than by
   reading the code.
3. **Vitest cannot check the CJS→ESM seam.** Its imports go through Vite's
   resolver, which has its own interop and would pass whatever Node did.
   `interop.test.ts` spawns a real Node process instead.

### Deferred children, unchanged from §8

DC-1 publishing · DC-2 reconcile the run shape into `packages/contract` ·
DC-3 host in-process from `apps/macos` and `apps/web` · DC-4 credits ·
DC-5 clarifying-question round trip.
