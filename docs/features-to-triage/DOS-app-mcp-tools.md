# DOS-app-mcp-tools — stop a run, and read a credit balance

**Surface:** app-mcp · **Priority: P2** · Deferred by `DOS-app-mcp-publish`
(DC-1, DC-3) and `DOS-app-mcp` (DC-4).

## The ask

`dossier-app-mcp` ships ten tools. Two obvious ones are missing and both are now
buildable over endpoints that exist:

1. **`stop_research`**, over `POST /v1/runs/:id/stop`. `DOS-app-mcp-publish`
   deferred it with a good reason — *"a paid run is exactly the thing not to give
   an agent an unbriefed verb over"* — and this brief is that missing brief.
2. **A credits tool.** `DOS-credits` shipped a balance and `DOS-ledger` shipped
   labelled transactions; the agent surface reads neither. Deferred three times
   (`DOS-app-mcp` DC-4, `DOS-app-mcp-publish` DC-3) for scope, never for design.

## What "done" looks like

- **`stop_research` is a write and declares itself one.** Exactly one tool in this
  server carries `readOnlyHint: false` today and says `SPENDS MONEY`; stopping
  does not spend, but it *destroys work in flight*, and the annotation vocabulary
  needs to say which of the two a tool is. Do not let "not read-only" collapse
  into "spends money".
- Stopping a run that has already settled is not an error, and stopping a run on
  another fleet is refused with a named refusal — the six-kind refusal map in
  `render.ts` is exhaustive by type, so a new kind is a compile error everywhere
  it must be handled. Reuse it; do not add a seventh channel.
- The credits tool reads and never grants. Credits are addable only by cloud
  subscribers through the tills; an MCP tool that can move a balance is a hole.
- No URL from a response body is ever fetched. AC6 of `spec-DOS-app-mcp.md` is
  asserted by a test that proves no request left the configured origin — the same
  assertion covers these two.
- `app_doctor` reports the new tools' reachability the way it does the rest, and
  degrades with a stated sentence rather than a stack trace.

## Read first

`spec-DOS-app-mcp.md` §8 and its AC table · `spec-DOS-app-mcp-publish.md` §7 ·
`packages/app-mcp/src/tools.ts` for the ten existing tools and their annotations ·
`packages/app-mcp/src/render.ts` for the exhaustive refusal map.
