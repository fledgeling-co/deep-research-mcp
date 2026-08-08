# `dossier-app-mcp`

The Dossier **app** MCP server. It lets an agent drive the product: start
research runs on your own Macs or in the cloud, read the reports they publish,
and see the fleet and the per-key budgets behind them.

**This is not the research engine.** `dossier-research-mcp` (`packages/mcp`)
exposes research primitives — `research_plan`, `research_start`, `research_read`
— and authenticates with provider API keys. This server exposes *app actions*
and authenticates with a paired **device credential**. Install both if you want
both; neither proxies the other, and that separation is the point: cloud-client
dependencies and auth stay out of the engine, which is a single deployable with
no database by design.

## Configuration

| Variable | Required | What |
|---|---|---|
| `DOSSIER_CLOUD_URL` | yes | The Dossier deployment — our cloud, your own, or `http://localhost:3100`. Reports live here. |
| `DOSSIER_DEVICE_CREDENTIAL` | yes | The credential shown once when this device redeemed its pairing code. |
| `DOSSIER_API_URL` | no | Where `/v1` is served. Defaults to `DOSSIER_CLOUD_URL`. |
| `DOSSIER_TIMEOUT_MS` | no | Per-request ceiling. Default `20000`, range 1000–120000. |
| `DOSSIER_APP_MCP_HTTP_TOKENS` | HTTP only | Comma-separated bearer tokens the HTTP transport accepts. |
| `DOSSIER_APP_MCP_HTTP_ALLOW_ANONYMOUS` | HTTP only | Deliberate opt-out from the above. |
| `DOSSIER_APP_MCP_HTTP_PORT` | no | Default `8788` — deliberately not the engine's `8787`. |

**Two origins, one of which defaults to the other.** Behind a single reverse
proxy, or hosted on loopback inside the Mac app, `DOSSIER_CLOUD_URL` alone is
enough. In development the app is on `:3100` and the API on `:3101`, so
`DOSSIER_API_URL` covers the split. Nothing is compiled in: pointing this at a
self-hosted deployment is an environment change.

## Running it

```bash
dossier-app-mcp                             # stdio — what an MCP client launches
dossier-app-mcp --transport http --port 8788   # streamable HTTP, for a host process
```

The HTTP transport **refuses to start without tokens**, because an
unauthenticated port here reaches a tool that spends money *and* carries a
device credential that speaks for the whole fleet. Set
`DOSSIER_APP_MCP_HTTP_ALLOW_ANONYMOUS=1` when the port is already protected by
something else — loopback inside the Mac app, a reverse proxy, a sidecar.

## The tools

| Tool | Spends | What |
|---|---|---|
| `create_research` | **yes** | Start a run. Returns a handle immediately; a run takes 4–60 minutes. A budget refusal comes back as a **result**, not an error. |
| `check_budget` | no | Would a run of this size fit? Free, reserves nothing. |
| `get_research_status` | no | State and elapsed time. **No progress percentage** — a 4–60 minute job cannot honestly compute one. |
| `list_research_runs` | no | Recent runs on this fleet. |
| `list_reports` | no | Every report this device has published, with its public URL. |
| `get_report` | no | One report, and **each of its files individually**. |
| `read_report_file` | no | One markdown file into your context, capped, with truncation stated. |
| `list_devices` | no | The fleet. An unreachable machine is listed and marked, never omitted. |
| `get_budgets` | no | Per-key budgets and spend. Key material is never returned. |
| `app_doctor` | no | What this server is pointed at, and what that deployment answers. |

`create_research` is the only tool that spends money; it says so in its
description and carries `readOnlyHint: false`. Every other tool is
`readOnlyHint: true`. A test asserts both over the whole table.

## Two rules this server keeps

**A refusal is a result.** A budget refusal, a dispatch refusal, a withdrawn
report: each is the correct outcome of a correct request and comes back as a
successful tool call carrying the reason, the numbers and the way out. Only a
transport failure, a missing configuration or an unreadable response is an
error. `apps/api` answers 200-with-a-decision for the same reason.

**No URL from a response body is ever fetched.** Every request is built from a
configured origin plus a path segment this package validated. A report's
*shareable* URL comes from the deployment (only it knows its own public base)
and is returned for a human to open — never dereferenced.

## Status

Fleet, budgets, reports and the report files run against endpoints that are
merged and working. **Run creation and run status depend on `DOS-run-lifecycle`**,
which owns `POST /v1/runs` and `GET /v1/runs/:id`. Until a deployment serves
them, the three run tools say so — naming the item that builds them and what
still works — rather than failing opaquely. `app_doctor` reports which groups
this deployment can serve.

The package is not published yet (see `docs/specs/spec-DOS-app-mcp.md`, DC-1): it
depends on `@dossier/contract` by workspace protocol, and publishing needs either
a bundling build or that package published alongside.
