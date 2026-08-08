# DOS-app-mcp — the `dossier-app-mcp` package

**Surface:** api | macos | web
**Pipeline:** logic-only
**Priority:** P1
**Source:** owner ask (APPS-00 § The app MCP server)

## What

A second MCP server, published as `dossier-app-mcp`, layered above the research
server and also served from inside the Mac app and the web app. It exposes app
actions rather than research primitives: create a run, return the web app URL for
the generated report, return each available MD file individually, and surface any
errors and any budget issues. It takes a configurable cloud URL so it can point
at our cloud, a self-hosted deployment, or localhost.

## Why

It is what lets an agent drive the product rather than only the engine. Shipping
it separately keeps cloud-client dependencies and auth out of the research
server, which is a single deployable with no database by design.

## Acceptance sketch

- `create_research` returns a handle immediately and never blocks for the run.
- A completed run returns the report URL plus each MD file as a distinct entry.
- A run blocked by a budget returns the budget issue in the tool result — not an
  opaque failure.
- Pointing the server at a self-hosted URL works with no code change.
- Tool descriptions state which tools spend money (`readOnlyHint: false`).

## Open questions

- One package with two transports, or two? (APPS-00 open question 4.)
- Whether it re-exports any research tools or strictly composes over them.
