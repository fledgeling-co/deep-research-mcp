<div align="center">

# Dossier

**Research your AI can be held to** — and the apps that drive it.

</div>

This repository holds two things under one brand.

## The engine

[`packages/mcp`](packages/mcp) — **`dossier-research-mcp`**, an MCP server
wrapping multi-backend deep research: durable background runs, spend control,
context-safe report reading, citation verification and private-corpus grounding.
Published to npm, MIT, no API key required to start.

```bash
npx dossier-research-mcp
```

Its [README](packages/mcp/README.md) is the entry point, and its
[`CLAUDE.md`](packages/mcp/CLAUDE.md) governs all work inside it.

## The apps

A control plane for that engine across macOS, iPhone, iPad and the web. Your
keys and per-key budgets in one place, your own Macs doing the work, and a report
at a URL when it lands.

- **macOS** — menu bar and window, co-equal. Holds the keys, shows balances and
  budgets, runs the job by driving a local CLI (Claude, Codex, Cursor) or the
  Vercel AI SDK, and accepts jobs dispatched from a paired phone.
- **iPhone / iPad** — pair with a code, dispatch to whichever Mac is awake and
  keyed, answer the clarifying questions by push, read and export the report.
- **Web** — the same thing executed in Vercel Sandbox for subscribers, and the
  public report URLs every other client links out to.
- **`dossier-app-mcp`** — an app-level MCP server so an agent can drive the
  product, not just the research engine.

Free on your own machines, for ever, and free pointed at your own deployment. A
subscription buys cloud execution.

**Status: design contract complete, implementation not started.** The product
brief is [`docs/features-to-triage/APPS-00-product-brief.md`](docs/features-to-triage/APPS-00-product-brief.md),
the design system is [`design/DESIGN.md`](design/DESIGN.md), and every surface is
mocked in [`design/mocks/html/`](design/mocks/html/INDEX.md).

## Working here

```bash
pnpm install          # apps and shared packages
pnpm gate             # typecheck, lint, test, build across the workspace
pnpm mcp:gate         # the published package's own gate (npm, self-contained)
```

`packages/mcp` deliberately stays on npm with its own lockfile — see
[`CLAUDE.md`](CLAUDE.md) for why.

## Licence

MIT.
