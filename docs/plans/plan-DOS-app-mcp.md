# plan-DOS-app-mcp — implementation

**Spec:** `docs/specs/spec-DOS-app-mcp.md` · **Branch:** `feature/DOS-app-mcp`
**Tier:** Standard — one new package, no changes to any existing app.

## Shape

Bottom-up, so every slice compiles and tests on its own and an outage costs one
slice rather than the run. Nothing outside `packages/app-mcp/` is touched except
`pnpm-workspace.yaml`'s catalog (nothing) and `docs/`.

**Explicitly not touched:** `apps/api`, `apps/web`, `packages/contract`,
`packages/mcp`, `design/`. Three sibling runners are live in Wave 3
(`DOS-run-lifecycle`, `DOS-ledger`, `DOS-widgets`) and every one of those paths
is a surface one of them owns. This package reads `@dossier/contract`; it does
not write to it.

## Slices

### S1 — package, config, and the origin rules
`package.json` (ESM, `dossier-app-mcp`, `bin`), tsconfig pair, vitest config,
eslint. `src/config.ts`: `DOSSIER_CLOUD_URL` required, `DOSSIER_API_URL`
defaulting to it, `DOSSIER_DEVICE_CREDENTIAL` required, read-timeout knob.
Origin normalisation and the clear-text warning.
*Tests:* required-var refusal names the variable; api defaults to cloud; trailing
slashes normalised; `http://` non-loopback warns and still starts.

### S2 — the HTTP client
`src/client.ts`: one `call` with bearer auth, `AbortSignal.timeout`, JSON parse,
and a `Failure` union that separates *refused* (401/403), *absent* (404/501),
*upstream broke* (5xx) and *could not reach*. Path building from validated
segments only.
*Tests:* header attached; timeout wired; a 404 is `absent` not an error; an
unparseable body is a stated failure; the credential is not in any message.

### S3 — the run seam
`src/runs.ts`: the three endpoints as constants, tolerant response schemas
requiring only what the tools read, the run-state union taken from the macOS
mock, and `absent` mapped to the stated "this deployment has no run endpoint yet"
condition.
*Tests:* create returns a handle without waiting; a budget refusal in the create
response is surfaced with every offending provider; an absent endpoint is stated,
not thrown; unknown response fields are ignored.

### S4 — reports and the MD files
`src/reports.ts`: list, get, and the artifact table — one entry per available
file with kind, filename, content type and download URL. `readReportFile` with
its character ceiling and truncation notice. Slug guard mirrored from
`apps/web/lib/reports/slug.ts` (same alphabet, same length) because a slug from a
tool argument is untrusted input.
*Tests:* three artifacts come back as three entries; a bad slug is refused before
any fetch; a 410 is reported as withdrawn/expired by name; truncation is stated;
no URL from a body is fetched.

### S5 — the tool table and its renderings
`src/tools.ts` + `src/render.ts`. Ten tools, descriptions and annotations per D9.
Renderings use the contract's own formatters.
*Tests:* the three design-rule tests (band never a quote; no percentage in run
status; unreachable devices present with a reason); every paid tool has
`readOnlyHint: false` and says SPENDS MONEY; every other tool `readOnlyHint: true`;
tool names and descriptions are non-empty and bounded.

### S6 — transports, entry point, docs
`src/server.ts` (`createServer`), `src/index.ts` (stdio default, `--http`),
`README.md`, `.env.example`. Wire into the root gate.
*Tests:* both transports build one server with the same tool table; a runtime
smoke test that imports the contract's named exports through the built ESM entry,
so the CJS→ESM interop is gated rather than assumed.

### S7 — gate and reconcile
`pnpm gate:all --force`, verify `packages/mcp` has zero diff lines, update the
spec's status and this plan's ledger.

## Risks

| Risk | Handling |
|---|---|
| The run wire shape disagrees with `DOS-run-lifecycle` | Confined to `src/runs.ts`; spec DC-2; tools degrade with a stated reason |
| ESM importing the CJS contract loses named exports | Verified before committing to ESM; kept verified by S6's smoke test |
| A sibling changes `packages/contract` under us | This package only reads it; a rebase re-runs the gate |
| `fastmcp` pulls a large dependency tree into a package we mean to publish | Accepted — it is the repo's idiom and what the engine already ships; revisit under DC-1 |
