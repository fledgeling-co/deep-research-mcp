# CLAUDE.md — Dossier monorepo root

Guidance for Claude Code working at the **repo root**. Inside `packages/mcp` that
package's own `CLAUDE.md` governs and takes precedence — it is the published npm
package and its rules are stricter than these.

## What is here

Two things under one brand.

| Path | What it is |
|---|---|
| `packages/mcp/` | **`dossier-research-mcp`** — the published MCP server. Node + npm, one deployable, no database, `npx dossier-research-mcp`. Read its `CLAUDE.md` before touching it. |
| `packages/design-tokens/` | The token package: `src/tokens.mjs` is the single source, `tokens.css` is generated, and drift is checked by the gate. |
| `apps/web` `apps/api` `apps/admin` `apps/macos` `apps/ios` | The clients. Free on your own Macs; subscription for cloud. Shells only so far — no product code yet. |
| `design/` | `DESIGN.md` (binding for all UI), the mocks in `design/mocks/html/`, and the icon audit harness. |
| `docs/features-to-triage/` | Product briefs for the client work, starting at `APPS-00`. |

**Planned, not yet created:** `packages/app-mcp/` — `dossier-app-mcp`, the
app-level MCP server (create a run, return the report URL and each MD file,
surface errors and budget issues, configurable cloud URL). Its contract is in
`docs/features-to-triage/APPS-00-product-brief.md`.

`packages/mcp/docs/` holds the **engine's** docs and its own BENCH fleet
(`ORCHESTRATOR.md`, `docs/features-to-triage/BENCH-*`). Root `docs/` holds the
**apps'**. Keep them apart; conflating them is how the BENCH fleet's paths break.

## Two package managers, deliberately

The root is **pnpm + turbo**. `packages/mcp` is **npm**, excluded from the
workspace in `pnpm-workspace.yaml`.

That is not an oversight. `packages/mcp` is the one artifact strangers install:
it has its own lockfile, its own `node_modules`, 2,684 passing tests and a
tag-triggered release workflow that publishes with npm provenance. Converting it
to pnpm buys hoisting and risks that. Run its gate with `npm --prefix
packages/mcp run gate`, or `pnpm mcp:gate` from the root.

Everything else is a normal pnpm workspace: `pnpm gate` at the root runs
typecheck, lint, test and build across `apps/*` and the other `packages/*`.

## Design contract

`design/DESIGN.md` is authoritative on pixels and is **derived, not invented** —
ported from `~/Dev/margin/DESIGN.md` and verified against the live Dossier site's
own tokens. The mocks in `design/mocks/html/` are authoritative on behaviour:
which surfaces exist, what states each has, what each control does. Build against
the mock, not against a description of it.

Rules that are easy to break and are checked in review: one proof-red **filled**
moment per viewport; a breached budget is never a filled red bar; no fake
progress percentages; costs are estimate **bands**, never quotes; the dark
terminal block appears only where a run is actually executing; `--info` marks
provenance and never run status.

## Operating rules

- **Think before acting.** State assumptions; if multiple readings exist, present
  them rather than picking silently.
- **Simplicity first; surgical changes.** Minimum change that solves the problem;
  mention unrelated problems instead of fixing them.
- Repo-wide specs live in `packages/mcp/docs/CODING_PRACTICES.md` (CP) and
  `packages/mcp/docs/NEW_PROJECT_BEST_PRACTICES.md` (BP) and apply to app code
  too — the Next.js and NestJS sections that do not apply to the MCP server *do*
  apply here.

## Portfolio manifest

Tracked in `~/Dev/ARMADA.md`. After work that changes status, features, or where
the key docs live, refresh the entry with the `armada-sync` skill
(fledgeling-plugins).
