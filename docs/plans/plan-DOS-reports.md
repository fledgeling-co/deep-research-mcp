# plan-DOS-reports — storage, published URLs, downloads

**Spec:** `docs/specs/spec-DOS-reports.md` · **Size tier:** Standard
**Branch:** `feature/DOS-reports` · **Worktree:** `.worktrees/DOS-reports`
**Everything below lands in `apps/web`.** `packages/mcp` is untouched.

---

## A11 — one architectural decision the spec did not settle

**`/r/<slug>` is a Route Handler that renders the document with
`renderToStaticMarkup`, not an App Router page.**

`DESIGN.md` §10 already says what this surface is: "the published report pages,
which are documents". A document wants four things an App Router page cannot
give it:

1. **Exact HTTP status.** AC6 needs 404 / 410 / 200 to mean three different
   things. A page can produce 404 via `notFound()` and nothing else; a withdrawn
   report would have to answer 200, which tells every cache and every crawler
   the wrong thing.
2. **A tight per-response CSP.** This is the one surface serving
   attacker-influenceable content to strangers. `default-src 'none'` is the
   belt to A2's braces, and it is unreachable on a page whose framework injects
   its own scripts.
3. **Zero client JavaScript.** There is no interactivity on this page beyond
   links. Shipping a hydration bundle to a reader of a static document is cost
   with no benefit.
4. **Deliberate cache headers**, which differ per availability state.

The cost is that the document is authored as React components rendered to a
string rather than as an RSC tree — the same technique `apps/web/emails/`
already uses for React Email. Accepted.

---

## Build order

Each step is a commit. Steps 1–4 are pure and unit-tested; 5–8 are the data and
network layer; 9–11 are the surface; 12 is the suite.

### 1. Dependencies and the unit-test harness

- `apps/web/package.json`: add `markdown-it@^15`, `@types/markdown-it`, `vitest`.
  `test` script becomes `vitest run` (it is currently an `echo`).
- `apps/web/vitest.config.ts` — node environment, `include: ['lib/**/*.test.ts']`.
- **Why `markdown-it`:** A2 needs Markdown rendered with raw HTML disabled.
  `markdown-it` with `{ html: false }` escapes embedded HTML by construction and
  its default `validateLink` already rejects `javascript:`, `vbscript:` and
  `data:`. Hand-rolling this is the kind of thing that ships an XSS.

### 2. `lib/reports/slug.ts` — pure

`newReportSlug()` → 22 chars base64url from `randomBytes(16)` (A9, AC4).
`isReportSlug(s)` → strict `^[A-Za-z0-9_-]{22}$` guard used by every route so a
path segment never reaches the database unvalidated.

### 3. `lib/reports/artifacts.ts` — pure

The artifact vocabulary in one place, so the page, the upload token, the
register call and the download route cannot disagree.

```
ARTIFACT_KINDS = ['source', 'distilled', 'html']
contentTypeFor(kind)      source|distilled → text/markdown; charset=utf-8
                          html             → text/html; charset=utf-8
downloadFilename(slug, kind)  <slug>-source.md | <slug>-distilled.md | <slug>.html
MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
```

`downloadFilename` builds an ASCII-only name from a slug already proven to match
the guard in step 2 — no user string reaches a `Content-Disposition` header, so
there is no header-injection surface.

### 4. `lib/reports/availability.ts` + `lib/reports/markdown.ts` — pure

`availabilityOf(report, now)` → the single decision function returning
`{ state: 'published' | 'revoked' | 'expired', status: 200 | 410 }`. Every
consumer — the page, all three download routes — calls this one function, so a
withdrawn report cannot be readable through one route and not another (CP §4:
one mandatory loader per resource invariant).

`renderReportMarkdown(md)` → `markdown-it` at `{ html: false, linkify: false,
typographer: false }`, plus a `validateLink` narrowed to `http:`/`https:`/`#`
only. Tested against script tags, `javascript:` hrefs, `onerror` attributes,
`<iframe>`, HTML comments and raw `<style>`.

### 5. `lib/models.ts` — two schemas

```
deviceSchema   publicId  unique index, secretHash, name?, claimedByUserId? index,
               lastSeenAt, timestamps
reportSchema   slug unique index, deviceId index, userId? index,
               title, summary, panel[], sourceCount, domainCount,
               citationsCheckedAt?, artifacts { source, distilled, html }
                 each { pathname, url, size, contentType },
               status 'published'|'revoked', publishedAt, revokedAt?, expiresAt? index
```

`secretHash` and `artifacts.*.url` carry `select: false` — the raw blob URL is
A3's whole point and must not leave the server by accident. Compound index on
`{ deviceId, publishedAt: -1 }` for the list route.

### 6. `lib/devices.ts` — server-only

- `registerDevice()` — `publicId` = 22-char base64url, `secret` =
  `randomBytes(32).toString('base64url')`, stored as an HMAC-SHA256 hash keyed on
  `JWT_SECRET`, mirroring `auth-server.ts`'s `hashToken`. The secret is returned
  **once** and never again.
- `authenticateDevice(req)` — reads `Authorization: Bearer <publicId>.<secret>`,
  looks the device up by `publicId`, compares with `timingSafeEqual` after a
  length check (CP §4 A02), touches `lastSeenAt`. Returns `null` on any failure,
  and every caller answers a single generic 401 — no oracle distinguishing an
  unknown device from a wrong secret.
- Rate limit on registration: Redis `INCR`+`EXPIRE` per IP, 10/hour, mirroring
  `rateLimitCodeRequest`.

### 7. `lib/reports/blob.ts` — server-only

`fetchArtifact(url)` → `fetch` on a URL **read from our own database**, never
from a request (no SSRF surface: the only URLs ever fetched are ones our own
upload token minted). Returns the upstream body stream and its length for the
download route to pipe.

### 8. `lib/reports/store.ts` — server-only

`publishReport`, `getReportBySlug`, `listDeviceReports`, `revokeReport`,
`claimDeviceReports`. Every query scopes the owner into the filter itself
(`{ slug, deviceId }`), never a post-fetch check — CP §4 A01. `expiresAt` is set
from `REPORT_ANON_RETENTION_DAYS` (default 180, A4) at publish and cleared on
claim.

### 9. Routes

| File | Notes |
|---|---|
| `app/api/devices/route.ts` | POST, unauthenticated, IP-rate-limited, returns the secret once |
| `app/api/reports/upload-token/route.ts` | `handleUpload`; `onBeforeGenerateToken` authenticates the device **inside** the handler (CP §3), pins `allowedContentTypes`, `maximumSizeInBytes`, `addRandomSuffix`, and puts the deviceId in `tokenPayload` |
| `app/api/reports/route.ts` | POST register + GET list. **Register verifies each submitted pathname is one this device's token authorised** — the spec's third compliance point; otherwise a device could claim another device's file |
| `app/api/reports/[slug]/revoke/route.ts` | POST, owner-scoped in the filter |
| `app/api/reports/claim/route.ts` | POST, session **and** device credential — proving control of both sides is what makes the move safe |

All are `runtime = 'nodejs'`, Zod-`.strict()` bodies with `.max()` on every
string (CP §1), explicit `NextResponse` return types, and an `Origin`-vs-`Host`
check on the state-mutating ones (CP §3: Route Handlers have no built-in CSRF).

### 10. The document — `app/r/[slug]/`

- `styles.ts` — the report document's CSS as one string. Token values are
  declared **once** at `:root` from `DESIGN.md` §2 and every rule thereafter uses
  `var(--*)`. Hard-edged (`border-radius: 0`) per §10 Web; serif reading column
  at 17px/1.62, 68ch; `--info` on the citation numerals only; no proof-red fill
  anywhere (AC9). Dark scheme via `prefers-color-scheme` using §2's dark block.
- `document.tsx` — `<ReportDocument>` and `<UnavailableDocument>`, the second
  covering all three states of §3.2 with the exact copy from the mock.
- `route.ts` — GET: validate the slug shape, load, run `availabilityOf`, render,
  answer with the right status and headers:
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; font-src https://fonts.gstatic.com; img-src 'self' data:; base-uri 'none'; form-action 'none'`,
  `X-Robots-Tag: noindex` on the unavailable states, `Cache-Control` public and
  immutable-ish on a published report, `no-store` on the others.
- `download/[kind]/route.ts` — GET: same availability gate, then stream the blob
  with `Content-Type` from step 3, `Content-Disposition: attachment; filename=…`,
  `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox` on
  the HTML artifact so a downloaded report cannot act as our origin (A2).

### 11. `.env.example`

`BLOB_READ_WRITE_TOKEN`, `REPORT_PUBLIC_BASE_URL`, `REPORT_ANON_RETENTION_DAYS`.

### 12. Tests

- **Unit (vitest)** — slug shape and entropy, artifact table, filename safety,
  availability transitions at the expiry boundary, and the markdown renderer
  against an XSS corpus.
- **E2E (Playwright, `apps/web/e2e/`)** — the public page with no session, both
  MD downloads with distinct types and filenames, all three unavailable states
  with their status codes, the unguessability guard, the citation caveat's
  presence, and cross-device authorisation refusals.

---

## Risks and how each is handled

| Risk | Handling |
|---|---|
| Rendering client-uploaded HTML on our origin | Never rendered; Markdown only, `html: false`; CSP `default-src 'none'`; downloads sandboxed (A2) |
| A permanent blob URL surviving withdrawal | Blob URLs are `select: false` and never serialised to a reader; all reads proxied (A3) |
| A device registering another device's blob | Register verifies the pathname against what this device's own token authorised |
| Free-record faucet on device registration | IP rate limit + generic 401s |
| Colliding with `DOS-pairing`'s device model | Record kept deliberately anaemic; the seam is flagged in the spec (A1) and in the final report |
| `text/markdown` sniffed and rendered by a browser | `nosniff` globally plus `Content-Disposition: attachment` on every download |

## Gates

`pnpm gate` (lint · typecheck · build) and `pnpm test` at the repo root, plus
`pnpm --filter web test:e2e`. `pnpm mcp:gate` is not run — nothing in this
feature touches `packages/mcp`.

Out-of-family plan review: **`codex: opted out`** per `ORCHESTRATOR.md` § Fleet
policy. Reviewed in-family.
