# spec-DOS-api-report-body — a route that serves a report's text

**Status:** Ready for Work · **Priority:** P0 · **Surface:** `apps/api` (+ `apps/web` data owner)
**Brief:** `docs/features-to-triage/DOS-api-report-body.md`
**Deferred by:** `DOS-macos-reports` §9.1 · `DOS-ios-shell` §11.2 · `DOS-app-mcp-publish`

---

## 1. The problem, stated from the tree rather than from the brief

`apps/api` has no route that returns a report's body. Two readers were built
against that absence and both degrade to a stated empty state: the Mac's Reports
section renders reports **this Mac holds** and says plainly when it does not hold
one; the iOS reader renders a cached bundle and states when there is none.

Grounding established four facts that the implementation rests on. They are
recorded here because three of them are not obvious from the brief and one of
them **corrects it**.

1. **`apps/web` owns the report store.** `ReportModel` lives in
   `apps/web/lib/models.ts`; the artifact bytes live in Vercel Blob; and
   `apps/web/lib/reports/store.ts` is the only module that reads either.
   `apps/api` has no report collection and must not grow one — a second report
   table is the exact duplicate-table failure ORCHESTRATOR.md § ARBITRATION
   settled for devices, and `apps/web/lib/devices.ts` records that it was a bug
   with a reproduction rather than a tidiness complaint.

2. **`loadArtifact` is the single availability-enforcing body loader.** It runs
   `availabilityOf` and leaves `url: null` unless the report is readable, so
   revocation and retention are enforced in one place (CP §4 A01). The new read
   path adopts that shape rather than re-deciding availability.

3. **No owner-scoped body route exists anywhere**, on `apps/api` *or* `apps/web`.
   Only the public `GET /r/<slug>/download/<kind>` serves a body today. This is
   the first route of its kind, not a move.

4. **A signed internal channel already exists in both directions.**
   `InternalSignatureGuard` / `INTERNAL_BILLING_SECRET` carries web→api;
   `HttpBudgetNotifier`'s HMAC over the raw body carries api→web to
   `POST /api/internal/budget-notice`. A new cross-app transport would be a
   second mechanism where one already works.

### The correction, and the decision that follows from it

The brief asserts "a report belongs to a fleet". **That is not what the code
does.** `ownedBy(owner)` at `apps/web/lib/reports/store.ts:22` returns
`{ deviceId, fleetId }` and every query filters on both — lines 216, 234, 257 and
431. A report is owned by one **device**, and a sibling Mac in the same fleet
does not match it.

**Decision, taken in the brief and not reopened here: read at fleet scope, as an
explicit widening — never by loosening `ownedBy`.**

Fleet-wide readability *is* the product: dispatch to whichever Mac is awake, read
the result on the phone. A route that served only the owning device would leave
the Mac's Reports section exactly as unable to read a sibling's report as it is
today, which is the problem this item exists for.

Two constraints ride on that and neither is optional:

- **`ownedBy` keeps its current meaning for every existing caller.** Widening it
  in place would silently widen `revokeReport`, `claimDeviceReports` and
  `listClaimableReports` too — a read change that quietly becomes a write change.
  The read path states its own, looser predicate, in its own function.
- **Fleet membership becomes a read boundary**, so it must be exactly as
  trustworthy as device identity is today. §6 is that review.

---

## 2. What is being built

One device-authenticated route on `apps/api` that returns the **text** of a
report's markdown artifact, scoped to the caller's fleet, refusing anything the
public page would refuse.

```
GET /v1/reports/:slug/body/:kind?maxChars=<n>
Authorization: Bearer <device credential>
```

`:kind` is `source` or `distilled`. `html` is deliberately absent — see §4.3.

`apps/api` holds no report data, so it asks `apps/web` over the channel that
already exists, signed, and returns the answer. The device credential never
leaves `apps/api`; the fleet id it resolved to is what crosses the hop.

```
  macOS / iOS / dossier-app-mcp
        │  Authorization: Bearer <device credential>
        ▼
  apps/api  GET /v1/reports/:slug/body/:kind
        │  DeviceCredentialGuard → { deviceId, fleetId }
        │  HMAC over the raw body, INTERNAL_REPORT_SECRET
        ▼
  apps/web  POST /api/internal/report-body   { slug, kind, fleetId, issuedAt }
        │  loadFleetArtifact(slug, kind, fleetId, now)   ← states its own predicate
        │  availabilityOf(...)  ← the same decision the public page runs
        ▼
  Vercel Blob (server-side fetch; the URL never leaves apps/web)
```

### Why the route is on `apps/api` and not on `apps/web`

`apps/web` already authenticates devices, via `resolveOwner`. It could have
hosted this. It does not, for three reasons:

- **The readers already talk to `apps/api`.** `apps/web/lib/budget-notices.ts`
  records the finding that killed the account-keyed push registry: *"iOS talks to
  `apps/api` with a device credential and has no web session to present."* The
  native clients' whole networking path points at `apps/api`.
- **`apps/web`'s device auth is a round trip to `apps/api` anyway.**
  `resolveOwnerFromCredential` calls `GET /v1/fleet` and reads `isSelf`. Hosting
  a device-authenticated body route on `apps/web` would make the request hop
  web→api→web to answer a question `apps/api` already knows the answer to.
- **ORCHESTRATOR.md's round-7 wave-1 file split assigns this item a module in
  `apps/api`.**

### Why the hop is a signed POST and not a GET

The existing api→web signature is an HMAC **over the raw request body**
(`signNotice`), because CP §4 A08 requires the signature to cover the exact bytes
sent rather than a re-serialisation. A GET has no body to sign. Reusing the
mechanism exactly — the brief's instruction — therefore means a POST whose body
carries the query. It is a read expressed as a POST, which is the honest trade
against inventing a second signing scheme for query strings.

**One strengthening over the notice channel:** the signed body carries
`issuedAt`, and `apps/web` refuses a request outside a ±120 s window. The notice
channel has no such bound and is replayable; a replayed budget notice is a
duplicate email, but a replayed body request is a captured read that keeps
working. The freshness bound is cheap and it is stated rather than assumed.

---

## 3. Acceptance criteria

| # | Criterion |
|---|---|
| **A1** | `GET /v1/reports/:slug/body/:kind` returns the artifact's text for a report published by **any device in the caller's fleet**, including one the caller did not publish. |
| **A2** | A report belonging to another fleet answers **404**, identically to a slug that never existed. No ownership oracle. |
| **A3** | A request with no credential, or an unrecognised one, answers **401** before any fleet is resolved. |
| **A4** | A **revoked** report answers **410** and names `revoked`. Its bytes are never fetched. |
| **A5** | An **expired** report answers **410** and names `expired`, evaluated at read time. Retention is not bypassed by this route. |
| **A6** | Truncation is **stated**, never silent: the response carries `totalChars`, `truncated`, and a non-null `truncationNote` **exactly when** `truncated` is true. The clamp is `@dossier/contract`'s, shared with `dossier-app-mcp` — one contract, not two. |
| **A7** | `:kind` accepts `source` and `distilled` only. Any other value answers **400** without reaching the store. |
| **A8** | The blob URL never appears in a response, a log line, or an error. `apps/web` fetches the bytes server-side and returns text. |
| **A9** | The internal hop refuses an unsigned, mis-signed, or stale request with **401**, verifying the signature **before** parsing the body. |
| **A10** | The Nest container **boots** with the new module registered, asserted by a test that calls `NestFactory.create` — not by typecheck. |
| **A11** | The route is never reachable without a device credential. There is no public path to a body that the public page would not itself serve. |
| **A12** | No caller of `ownedBy` changes behaviour. The device-scoped predicate is untouched and its existing tests pass unmodified. |

---

## 4. Design

### 4.1 The fleet predicate, stated in its own function

`apps/web/lib/reports/store.ts` gains **one** exported function. `ownedBy` is not
touched.

```ts
/**
 * The FLEET read predicate — deliberately not `ownedBy`.
 *
 * `ownedBy` is `{ deviceId, fleetId }` and every write, delete and claim filters
 * on it. Widening it in place to serve a read would widen those too, silently.
 * This states its own, looser filter, in one place, used by one caller.
 */
function readableByFleet(fleetId: string): { fleetId: string } {
  return { fleetId };
}

export async function loadFleetArtifact(
  slug: string,
  kind: MarkdownArtifactKind,
  fleetId: string,
  now: Date,
): Promise<LoadedArtifact | null>
```

It mirrors `loadArtifact` exactly — same `availabilityOf` call, same
`url: availability.readable ? … : null` shape — with `readableByFleet(fleetId)`
added to the filter. A report in another fleet does not match the filter, so the
function returns `null` and the caller answers 404. That is A2 by construction:
there is no branch that could distinguish "wrong fleet" from "no such report",
because the query never fetched a row to compare against.

### 4.2 The internal route

`apps/web/app/api/internal/report-body/route.ts`, modelled line-for-line on
`app/api/internal/budget-notice/route.ts`:

1. Read `x-dossier-signature`; 401 if absent.
2. `await request.text()` — the raw bytes.
3. Verify the HMAC against `INTERNAL_REPORT_SECRET`, constant-time, length-checked
   first. 401 on mismatch. **Before any parse.**
4. `JSON.parse`, then a `.strict()` Zod schema: `{ slug, kind, fleetId, issuedAt, maxChars }`.
5. Refuse `issuedAt` outside ±120 s of now — 401.
6. `loadFleetArtifact`. `null` → 404. Not readable → 410 with the state named.
7. Fetch the blob URL server-side with an explicit `AbortSignal.timeout`
   (CP §6.12) and a byte ceiling, and return the **text**. The URL does not
   appear in the response.

`INTERNAL_REPORT_SECRET` is **distinct** from both existing internal secrets
(BP §13, and the reasoning `InternalSignatureGuard` already states): this one
reads a user's research, the notify secret sends mail, the billing secret mints
entitlements. A compromise of one must not be a compromise of the others.

### 4.3 Why `html` is not served as text

`packages/app-mcp/src/reports.ts` already answers this and the answer is adopted
rather than re-litigated: the HTML artifact is client-generated, untrusted,
served by `apps/web` under `Content-Security-Policy: default-src 'none'; sandbox`,
and can be megabytes. Returning it as text to a native reader or an agent is
worse than handing over the link. `:kind` is therefore the markdown pair, and
`html` answers 400 with a message naming the download URL instead.

### 4.4 The truncation contract, shared rather than restated

The brief requires reuse. `packages/app-mcp/src/reports.ts` currently owns
`DEFAULT_MAX_CHARS` (40,000), `MAX_MAX_CHARS` (200,000), the clamp
`min(max(trunc(n), 1_000), MAX_MAX_CHARS)`, and the note's exact sentence.

Those move to **`packages/contract/src/report-body.ts`**, and `app-mcp`
re-exports them under their existing names. This is the move
`apps/web/lib/reports/artifacts.ts` documents for `ARTIFACT_KINDS` —
*"It MOVED to `@dossier/contract` when `DOS-exports` needed the same three kinds
in Swift. It is re-exported here rather than copied, so every call site in this
app keeps its import and there is still one definition in the product"* — applied
before the second copy exists rather than after it has drifted.

`app-mcp` bundles the contract at build time, so this adds no runtime dependency
to the published tarball; `src/pack.test.ts` continues to prove it.

The shared module exports one function so the three fields cannot disagree:

```ts
export function clampReportText(full: string, maxChars: number): {
  text: string; totalChars: number; truncated: boolean; truncationNote: string | null;
}
```

A6's "non-null exactly when truncated" is then a property of one return
statement rather than an agreement between three call sites.

### 4.5 The API module

`apps/api/src/reports/` — controller, service, and a port with an HTTP adapter,
following `sync/` and `vault/`.

- `ReportsController` — `@Controller('v1')`, `@UseGuards(DeviceCredentialGuard)`,
  `@CallerDevice()` for the identity. **No route takes a fleet id from the
  caller** (CP §4 A01), matching `SyncController`'s stated rule.
- `ReportsService` — validates slug and kind, clamps `maxChars`, calls the port.
- `REPORT_BODY_PORT` / `HttpReportBody` — the signed hop. Unconfigured
  (`WEB_INTERNAL_URL` / `INTERNAL_REPORT_SECRET` unset) is reported as its own
  outcome and logged at warn, exactly as `HttpBudgetNotifier` does, rather than
  looking like a working route nobody receives from.

**DI hazard, and the gate that does not cover it.** ORCHESTRATOR.md records two
incidents where a provider registered with `useClass` took a constructor
parameter Nest could not see, and the API failed to start while lint, typecheck
and build all passed. Every constructor parameter here carries an explicit
`@Inject(TOKEN)`, `ReportsModule` imports what binds its token, and
`app.module.spec.ts` gains a case that resolves `ReportsService` from a real
`NestFactory.create` container.

---

## 5. Files this item owns

Named here because a sibling (`DOS-stranded-reservations`) is working
`apps/api`'s persistence, budgets and credits surfaces this wave.

**New — `apps/api`**
- `src/reports/reports.module.ts`
- `src/reports/reports.controller.ts`
- `src/reports/reports.controller.spec.ts`
- `src/reports/reports.service.ts`
- `src/reports/reports.service.spec.ts`
- `src/reports/ports.ts`
- `src/reports/report-body.http.ts`
- `src/reports/report-body.http.spec.ts`
- `src/reports/dto/reports.dto.ts`

**New — `apps/web`**
- `app/api/internal/report-body/route.ts`
- `lib/reports/fleet-body.ts` (signature verification + the blob text fetch)
- `lib/reports/fleet-body.test.ts`

**New — `packages/contract`**
- `src/report-body.ts`
- `src/report-body.test.ts`

**Modified — small, additive, and named because they are shared**
- `apps/api/src/app.module.ts` — one import, one entry in `imports`.
- `apps/api/src/app.module.spec.ts` — one added case. Additive; if the sibling
  also adds one, both survive a merge.
- `apps/web/lib/reports/store.ts` — one new exported function. **`ownedBy` and
  every existing function untouched.**
- `packages/contract/src/index.ts` — one export line.
- `packages/app-mcp/src/reports.ts` — the four truncation symbols become
  re-exports. Names and values unchanged, so its tests are unmodified.
- `apps/api/.env.example`, `apps/web/.env.example` — `INTERNAL_REPORT_SECRET`.

**Not touched:** `packages/mcp` (off limits), `design/DESIGN.md`,
`ORCHESTRATOR.md`, `docs/features-to-triage/LEDGER.md`, any mock, `apps/macos`,
`apps/ios`. No mock change is needed: this is an API surface, and the readers'
screens already exist and already state their empty case.

---

## 6. Security review — fleet membership as a read boundary

This is the half the brief calls the interesting one, and the part most likely to
ship wrong.

**The three request classes, named, as the brief requires.**

| Class | How it is authenticated | What it may read |
|---|---|---|
| **Device** | `Authorization: Bearer <credential>` → `DeviceCredentialGuard` | Any report in the fleet the credential resolved to, subject to availability. |
| **Public** | No credential; the published URL | Unchanged. `GET /r/<slug>/download/<kind>` only, and only what `availabilityOf` allows. **This item adds no public path.** |
| **Internal** | HMAC over the raw body + freshness window | Exactly the `{ slug, kind, fleetId }` in the signed body. It is not a general reader. |

**Why fleet membership is trustworthy enough to be a read boundary.** The
`fleetId` comes from `DeviceCredentialGuard`, which looks a device up by the HMAC
of its credential and reads `doc.fleetId` off the stored row. Its own comment
states the property this item now depends on: *"the fleet id … comes from the
credential and never from the request body (CP §4 A01)."* A caller cannot name a
fleet at any layer:

- The API route has no fleet parameter. The controller reads `@CallerDevice()`.
- The internal body carries a `fleetId`, and it is trusted **because the
  signature is** — the same reasoning `budget-notice`'s schema already documents
  for its `accountId`. A caller who could choose a fleet there could already
  choose one there.
- `loadFleetArtifact` takes `fleetId` as an argument and puts it in the filter.
  There is no post-fetch comparison to forget.

**What this widens, precisely.** Before: a device could read only artifacts of
reports it published (and only through the public download route, by slug).
After: a device can read artifacts of reports **any device in its fleet**
published. A fleet is the set of machines a person paired together, so this is
"my own Macs and my own phone" — the product's stated model, and the thing the
Mac's Reports section was built expecting.

**What this does not widen.** Writes, deletes, claims and the claimable list all
still run through `ownedBy` and are still device-scoped. A12 pins that.

**Threat notes.**
- *Stolen device credential.* Already reads the fleet's report **list**
  (`GET /v1/fleet`, and `listDeviceReports` for its own). This adds the fleet's
  report bodies. Real, and it is the cost of the decision; the mitigation is
  credential revocation, which `DOS-pairing` owns.
- *Slug guessing.* 22 base64url characters, 128 bits. Not walkable, and the route
  is throttled per device by `DeviceThrottlerGuard`.
- *Reading an expired or revoked body.* Answered by running the same
  `availabilityOf` the public page runs, in the same function that reads the URL,
  so there is no code path that fetches bytes for an unreadable report.
- *SSRF.* The blob URL is read from our own store's row and fetched by
  `apps/web`; no caller-supplied URL is ever dereferenced.
- *Credential leakage across the hop.* The device credential is not forwarded.
  Only the resolved `fleetId` crosses, so a compromise of the internal secret
  yields fleet-scoped reads and no device credentials.
- *Replay of the internal request.* Bounded to ±120 s by `issuedAt`, which the
  notice channel does not do.

No credential, secret or blob URL is logged or rendered (CP §1, §4). Nothing
security-bearing uses `Math.random()`.

---

## 7. Deferred, and stated rather than silently skipped

- **Wiring the readers.** The Mac's Reports section, the iOS reader and
  `dossier-app-mcp` all consume this route; this item ships the route and its
  contract. `apps/macos` and `apps/ios` are Swift surfaces owned by other items
  this round, and ORCHESTRATOR.md's file-split discipline is why two items do not
  edit one Swift target concurrently.
- **A per-slug metadata route for an owner.** `packages/app-mcp/src/reports.ts`
  notes it does not exist and works around it by filtering the list. Out of scope
  here; this item serves bodies.
- **Retention sweeping.** `DOS-retention-sweepers` (wave 2). Read-time expiry is
  what this route enforces, and it is sufficient for A5.
