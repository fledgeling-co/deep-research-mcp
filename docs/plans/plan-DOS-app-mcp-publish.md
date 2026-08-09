# plan-DOS-app-mcp-publish — implementation

**Spec:** `docs/specs/spec-DOS-app-mcp-publish.md` · **Branch:** `feature/DOS-app-mcp-publish`
**Tier:** Standard — one package reworked, one route added, two Swift files added.

## Shape

Bottom-up. Each slice compiles, tests and commits on its own, so an outage costs
a slice rather than the run.

**Surfaces touched, and why each is safe with siblings in flight:**

| Path | Change | Collision risk |
|---|---|---|
| `packages/app-mcp/**` | owned outright by this item | none — no other round-2 brief names it |
| `apps/web/app/api/mcp/route.ts` | new file | none |
| `apps/web/package.json` | one dependency line | small, append-only |
| `apps/macos/Sources/DossierRunners/AppMCPHostPlan.swift` | new file | none |
| `apps/macos/Sources/DossierRunLifecycle/AppMCPHostSupervisor.swift` | new file | `DOS-macos-reports` and `DOS-run-host` are in `apps/macos`, but in other targets and other files |
| `.github/workflows/release-app-mcp.yml` | new file | none |
| `docs/features-to-triage/LEDGER.md`, `CLAUDE.md` | one row, one sentence | expected sibling surface — keep append-only |

**Explicitly not touched:** `packages/mcp` (verified 0 diff lines at the gate),
`packages/contract` (spec D1 — the reconciliation needs no change there, which is
also what keeps this diff off `packages/contract/src/index.ts`),
`apps/api`, `apps/macos/Package.swift`, `apps/macos/project.yml`, `apps/ios`,
`design/`, `ORCHESTRATOR.md`.

## Slices

### S1 — the run seam speaks the contract
`src/runs.ts` deletes `RUN_STATES`, `runStateSchema`, `runSchema`,
`createRefusalSchema`, `dispatchAlternativeSchema` and
`alternativesMatchTheContract`, and imports the contract's instead. Endpoint
shapes corrected: bare `Run` on the item path, `{ runs, now }` on the list,
`startRunResponseSchema` on create. `createRun` composes its body through
`startRunRequestSchema` so an invalid request is refused here with the field
named.
*Tests:* a contract-shaped run parses; `id` not `runId`; every one of the eight
contract states round-trips; a `startRefusal` is surfaced with its `kind` and
`detail`; the list's `now` is read and used as the clock; an outbound body
missing `targetId` is refused before any fetch.

### S2 — a 404 that means two things
`getRun`'s absent path probes `GET /v1/runs?limit=1` once and answers *no such
run* or *no run endpoints* on the evidence.
*Tests:* item-404 + list-200 → "no run with that id"; item-404 + list-404 → the
deployment sentence; the probe fires exactly once and only on that path.

### S3 — render and tools, against eight states
`src/render.ts`: `STATE_WORDS` covers the contract's eight with an exhaustive
`Record`, elapsed comes from the contract's `formatElapsed`, member counts come
from `progressOf`, and `reason` replaces `detail`. `src/tools.ts`: `targetId`
required with a description saying where to get one, state list in
`get_research_status`'s description corrected, `create_research` otherwise
untouched.
*Tests:* the three design-rule assertions re-run against the new render (band
never a quote; no percentage anywhere in a run render; unreachable devices
present); exactly one tool has `readOnlyHint: false` and it says SPENDS MONEY.

### S4 — publishable
`esbuild` bundles `src/index.ts` and `src/server.ts` into `dist/`, inlining
`@dossier/contract` and externalising `fastmcp` and `zod`; `tsc` emits types
beside it. `@dossier/contract` moves to `devDependencies`; `private` comes off;
`repository`, `homepage`, `keywords`, `engines` and `publishConfig` go on.
*Tests:* a Node-level test that packs the tarball, installs it into a scratch
directory outside the workspace, and asserts — no `workspace:` specifier in the
manifest, no `@dossier/contract` runtime dependency, no unresolved import of it
in the bundle, and the installed binary answers `--version` and refuses to start
with a named variable when unconfigured. Marked slow and skippable by env for
local runs, and run in the gate.

### S5 — the transport-free handler
`src/rpc.ts`: `handleRpcMessage` over the same `buildTools` table —
`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`,
with an exhaustive switch and JSON-RPC error codes for the rest.
`createFetchHandler` wraps it as `(Request) => Promise<Response>` with bearer
auth, `405` on `GET`, `415` on a non-JSON content type, and a body-size ceiling.
*Tests:* the three methods answer; a paid tool's annotations survive
`tools/list`; a notification returns no body; an unknown method is `-32601`; a
malformed body is `-32700`; a bad token is `401` and a constant-time compare is
used; `tools/call` on an unknown tool is an error result, not a throw.

### S6 — `apps/web` hosts it
`app/api/mcp/route.ts` — POST through `createFetchHandler`, config from the web
app's environment, `503` when no token is configured, `runtime = 'nodejs'`.
*Tests:* a vitest suite calling the route function directly with a `Request`.

### S7 — `apps/macos` hosts it
`AppMCPHostPlan` (value: resolution, invocation, config snippet, credential in
env never argv) and `AppMCPHostSupervisor` (spawn through the existing seam,
one state, bounded stderr tail).
*Tests:* in the two existing test targets, every one with an injected spawner.

### S8 — docs, workflow, gate
`packages/app-mcp/README.md`, `.env.example`, the `app-mcp-v*` release workflow,
the ledger row, `CLAUDE.md`'s one stale sentence ("Not published yet"). Then
`pnpm gate --force`, `pnpm swift:gate`, `pnpm mcp:gate`, and the pack proof.

## Risks

| Risk | Handling |
|---|---|
| `esbuild` bundling a Zod-heavy package changes runtime behaviour | The pack test runs the built binary out-of-workspace, and `interop.test.ts` already spawns real Node against the built entry — both run against the bundle, not the source |
| A sibling changes `apps/macos` under us | Two new files in two existing targets; no `Package.swift`, no `project.yml`, no shared file |
| Hand-rolled JSON-RPC diverges from the spec | Scoped to five methods with an exhaustive switch; the `npx` path still goes through `fastmcp`'s SDK implementation, so the hand-rolled one is the in-process convenience rather than the reference |
| `apps/api`'s wire moves again under `DOS-run-host` | Confined to `src/runs.ts`, as it was before; the difference is that it is now confined to a file that imports rather than declares |

## Delivered

Eight slices became five commits. `packages/contract` was not touched, as S1
predicted, so the diff stays off `packages/contract/src/index.ts` entirely.

Two things the plan did not anticipate:

- **`--host` had to be added to the CLI.** The Mac host binds loopback, and
  fastmcp's `httpStream` takes a `host` the entry point was not passing. Without
  it a Mac hosting this for its own agents would have put a money-spending tool
  on whatever network the laptop had joined.
- **`identity.ts` and `auth.ts` were split out of `server.ts`.** `rpc.ts` must
  not import `fastmcp`, and it needed the constant-time token compare and the
  three identity constants that lived beside it.
