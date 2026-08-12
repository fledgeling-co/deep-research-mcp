# plan-DOS-api-report-body — implementation

**Spec:** `docs/specs/spec-DOS-api-report-body.md` · **Tier:** Standard
**Branch:** `feature/DOS-api-report-body` · **Worktree:** `.worktrees/DOS-api-report-body`

Six slices, bottom-up. Each is committed as it goes green, so an outage costs a
slice rather than a run. Slices 1–2 are leaf-level and carry no risk to anything
already shipped; slice 5 is the one that can take the API down and is the one the
container test exists for.

---

## Slice 1 — the shared truncation contract

**`packages/contract/src/report-body.ts`** (new)

Lift from `packages/app-mcp/src/reports.ts` without changing a value:

- `DEFAULT_MAX_CHARS = 40_000`, `MAX_MAX_CHARS = 200_000`, `MIN_MAX_CHARS = 1_000`
- `clampMaxChars(n)` — `min(max(trunc(n), MIN), MAX)`
- `clampReportText(full, maxChars)` → `{ text, totalChars, truncated, truncationNote }`
  with the note's existing sentence, verbatim.
- `MARKDOWN_ARTIFACT_KINDS = ['source', 'distilled']`, `isMarkdownArtifactKind`.

`clampReportText` is one function so `truncated` and `truncationNote` cannot
disagree — spec A6 becomes a property of one return statement.

**`packages/contract/src/index.ts`** — one export line.

**`packages/contract/src/report-body.test.ts`** — the boundary at exactly
`maxChars` (not truncated), one over (truncated, note non-null, `totalChars` is
the *full* length), the clamp's floor and ceiling, and a non-integer input.

**Then `packages/app-mcp/src/reports.ts`**: the four symbols become re-exports
from `@dossier/contract`; `readReportFile` calls `clampReportText`. Names and
values unchanged, so app-mcp's own tests are not edited. Its
`MARKDOWN_KINDS`/`isMarkdownKind` stay as re-export aliases.

**Green when:** `pnpm --filter @dossier/contract test` and
`pnpm --filter dossier-app-mcp test` pass with app-mcp's specs unmodified.

---

## Slice 2 — the fleet read predicate

**`apps/web/lib/reports/store.ts`** — add `loadFleetArtifact`, and nothing else.
`ownedBy` untouched; no existing function's body changes.

```ts
function readableByFleet(fleetId: string): { fleetId: string } { return { fleetId }; }

export async function loadFleetArtifact(
  slug: string, kind: MarkdownArtifactKind, fleetId: string, now: Date,
): Promise<LoadedArtifact | null>
```

Mirrors `loadArtifact`: same `.select()` shape, same `availabilityOf`, same
`url: availability.readable ? … : null`. The filter is
`{ slug, ...readableByFleet(fleetId) }`.

**`apps/web/lib/reports/ownership.test.ts`** — add cases asserting `ownedBy` is
unchanged (spec A12) and that `readableByFleet` carries no `deviceId` key. The
predicate is assertable without a database, which is why it is a named function.

**Green when:** `pnpm --filter web test` passes, existing cases untouched.

---

## Slice 3 — the web internal route

**`apps/web/lib/reports/fleet-body.ts`** (new)

- `signReportBodyRequest(raw, secret)` / `verifyReportBodyRequest(raw, secret, sig)` —
  same HMAC-over-raw-bytes shape as `signNotice`/`verifyNotice`, length-checked
  before `timingSafeEqual` (CP §4 A02).
- `isFresh(issuedAt, now, skewMs = 120_000)`.
- `fetchArtifactText(url, byteCeiling)` — server-side fetch with an explicit
  `AbortSignal.timeout` (CP §6.12); the URL is never returned or logged.
- The request/response Zod shapes, `.strict()`.

**`apps/web/app/api/internal/report-body/route.ts`** (new) — the order is the
security property and it is the order `budget-notice/route.ts` already uses:
signature → freshness → parse → load → availability → bytes.

Outcomes: 401 unsigned/mis-signed/stale · 400 malformed · 404 no row in this
fleet · 410 with `state` for revoked/expired · 200 with the text.

**`apps/web/lib/reports/fleet-body.test.ts`** — signature round-trip, wrong
secret, truncated signature (length check first), stale and future `issuedAt`,
and that a mis-signed body is refused **without being parsed**.

**Green when:** `pnpm --filter web test` and `pnpm --filter web build` pass.
Clear `.next/` before diagnosing any failure in a file this slice did not touch.

---

## Slice 4 — the API port and its HTTP adapter

**`apps/api/src/reports/ports.ts`** — `REPORT_BODY_PORT` symbol, `ReportBodyPort`
interface, and a `ReportBodyResult` union: `ok` · `absent` · `unavailable`
(carrying the state) · `unconfigured` · `failed`.

A union rather than throwing, for the reason `OwnerResolution` in
`apps/web/lib/devices.ts` states: an outage reported as a refusal has the caller
retrying a 401 for ever.

**`apps/api/src/reports/report-body.http.ts`** — `HttpReportBody`. Reads
`WEB_INTERNAL_URL` and `INTERNAL_REPORT_SECRET`; unset → `unconfigured`, logged
at warn, exactly as `HttpBudgetNotifier` does. Signs the raw body, 5 s timeout,
maps status → result.

**`apps/api/src/reports/report-body.http.spec.ts`** — `fetch` stubbed. Asserts
the signature is over the exact bytes sent, that unset config yields
`unconfigured` and issues no request, and that 410 carries the state through.

**Green when:** `pnpm --filter api test` passes.

---

## Slice 5 — the module, the controller, and the container

**`apps/api/src/reports/dto/reports.dto.ts`** — slug guard (22 base64url chars,
mirroring `apps/web/lib/reports/slug.ts` and app-mcp's `SLUG_LENGTH`), kind
validation against `isMarkdownArtifactKind`, `maxChars` via `clampMaxChars`.

**`apps/api/src/reports/reports.service.ts`** — validate, clamp, call the port,
map to the HTTP answer. `html` → 400 naming the download URL instead.

**`apps/api/src/reports/reports.controller.ts`** —
`@Controller('v1')`, `@UseGuards(DeviceCredentialGuard)`,
`GET reports/:slug/body/:kind`, `@CallerDevice()` for the identity, a `@Throttle`
suited to a read. **No route parameter or body carries a fleet id.**

**`apps/api/src/reports/reports.module.ts`** — binds `REPORT_BODY_PORT` to
`HttpReportBody`. Every constructor parameter carries an explicit
`@Inject(TOKEN)`.

**`apps/api/src/app.module.ts`** — one import, one `imports` entry.

**`apps/api/src/app.module.spec.ts`** — one added case: the container builds and
`ReportsService` and `REPORT_BODY_PORT` both resolve. This is the gate nothing
else covers — lint, typecheck and build do not instantiate a module, and the unit
specs construct classes directly.

**Green when:** `pnpm --filter api test` passes **including** the container case.

---

## Slice 6 — env, and the forced gate

- `apps/api/.env.example` and `apps/web/.env.example`: `INTERNAL_REPORT_SECRET`,
  documented as distinct from both existing internal secrets and why (BP §13).
- `pnpm exec turbo run lint typecheck build test --force` at the root.
  Assert the `Cached:  0 cached` line, capture `$?` immediately.
- `git diff --stat` against `packages/mcp` must be **0 lines**.
- No Swift is touched, so `swift:gate` is not run — stated in the report rather
  than silently skipped.

---

## Test strategy, and what it deliberately does not do

Unit and contract level throughout. The Mongo-backed suites in `apps/api` skip
without a local MongoDB and say so; a skip is reported as a skip.

`loadFleetArtifact` is the one function needing a database to exercise fully, so
the assertable part — the **predicate** — is a pure named function tested
directly, and the query shape is asserted the way `claimUpdate` already is: a
value, exported, rather than an inline literal inside a Mongoose call.

Acceptance is exercised against the route contract rather than a browser: this is
an API surface with no rendered UI, so Playwright has nothing to assert that the
suites above do not already cover better.

---

## Risk register

| Risk | Mitigation |
|---|---|
| Nest DI failure — API down, every gate green | Explicit `@Inject` on every parameter; container boot case in `app.module.spec.ts` (slice 5) |
| Merge conflict with `DOS-stranded-reservations` on `app.module.ts` / `app.module.spec.ts` | Both changes are one additive line / one added case; owned files named in spec §5 |
| `packages/app-mcp` re-export breaks its published tarball | Names and values unchanged; `src/pack.test.ts` proves the tarball; contract is bundled at build |
| Stale `.next/types` naming a route | Clear `apps/web/.next` before diagnosing a failure in an untouched file |
| Turbo cache replaying a green that never ran | `--force`, and read the `Cached:` line rather than the task count |
