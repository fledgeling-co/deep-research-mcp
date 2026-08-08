# spec-DOS-reports — storage, published URLs, downloads

**Status:** Ready for Work
**Id:** `DOS-reports` (pre-allocated by the fleet; see `ORCHESTRATOR.md`)
**Surface:** `apps/web` (public pages + API)
**Integration branch:** `ai/monorepo-and-design-contract`
**Branch:** `feature/DOS-reports` · **Worktree:** `.worktrees/DOS-reports`
**Design authority:** `design/DESIGN.md`; behaviour authority `design/mocks/html/dossier-web-mock.html`
**Triaged:** 8 August 2026

---

## 1. The original details, verbatim

From `docs/features-to-triage/DOS-reports.md`:

> **What** — Finished reports go to Vercel Blob. Each gets a unique public URL
> served by the web app, carrying the generated HTML report, with the source MD
> and the distilled MD downloadable from it. Reports are stored against a unique
> id the apps pair against, with no account required.
>
> **Why** — The URL is what every other client links out to and what the app MCP
> server returns; it is the product's shareable artifact. Storing against a
> device id rather than a user id is what makes an account an upgrade rather
> than a precondition.
>
> **Acceptance sketch**
> - A published report is readable with no session and no account.
> - Source MD and distilled MD download as distinct files with correct types.
> - An unclaimed report id survives the app being reinstalled on the same device.
> - Report URLs are unguessable.
> - The page states the citation caveat: "live" means the URL resolves, not that
>   the source supports the claim.
>
> **Open questions**
> - Retention for unclaimed anonymous reports (APPS-00 open question 3).
> - Whether a published URL can be revoked, and what the reader sees if so.

Supporting brief, `docs/features-to-triage/APPS-00-product-brief.md` § Storage:

> - Reports (HTML + MD, source and distilled) go to **Vercel Blob**.
> - The DB holds every generated report against a **unique id that the apps pair
>   against**, with no account required. Accounts are an upgrade, not a
>   precondition.

And § The app MCP server, which is the downstream consumer: create a run, then
"return the **Dossier web app URL** for the generated report" and "return **each
available MD file** (source and distilled), individually".

---

## 2. Codebase grounding

What already exists and is therefore not in scope to build:

| Thing | Where | Note |
|---|---|---|
| Next.js 16 App Router shell | `apps/web/app/` | `layout.tsx` has no design tokens yet; `globals.css` is a reset with a TODO |
| Mongo connection, cached promise | `apps/web/lib/db.ts` | `db()` — call before any model use |
| Mongoose models, one file | `apps/web/lib/models.ts` | `UserModel` only; every index declared in code (BP §4) |
| Redis | `apps/web/lib/redis.ts` | used for sign-in codes and refresh tokens; available for rate limiting |
| Session + JWT | `apps/web/lib/auth-server.ts` | `getSession()`, HS256 pinned, `hashToken` HMAC helper pattern to mirror |
| `@vercel/blob@2.7.0` | `apps/web/package.json` | already a dependency: `put`, `del`, `head`, `list`; `handleUpload` from `@vercel/blob/client` |
| Security headers | `apps/web/next.config.ts` | HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy already global |
| Playwright harness | `apps/web/e2e/`, `playwright.config.ts` | dev server on `:3100`, `reuseExistingServer` |
| Route-handler conventions | `apps/web/app/api/auth/verify/route.ts` | `runtime = 'nodejs'`, Zod `.strict()` body, explicit `NextResponse` return type |

What does **not** exist and this feature must not assume: any device/pairing
model (`DOS-pairing`, Wave 1, independent of this item per the DAG), any run
model (`DOS-run-lifecycle`), any AI title/summary generator (`DOS-ledger`), any
design-token CSS bound into `apps/web` (`packages/design-tokens/tokens.css` is
still the placeholder palette, not `DESIGN.md`'s).

`packages/mcp` is off limits. Nothing here touches the engine.

---

## 3. What gets built

### 3.1 The public report page — `GET /r/<slug>`

Per the "Published report page" frame in `dossier-web-mock.html`. A document, so
it takes the marketing site's hard edges (`DESIGN.md` §10 Web: "the only surface
where the site's squared, hard-edged treatment may appear"). No session, no
cookie, no device credential.

- Header rule: `Dossier report · <date> · panel of N` in the mono ALL-CAPS label
  register, with the four download controls right — Source .md, Distilled .md,
  .html, and a disabled "Zip by email" carrying its reason (that control belongs
  to `DOS-exports`; it stays visible and disabled with the reason stated, per
  `DESIGN.md` §7's runner-picker rule generalised).
- Two columns: the reading register left (serif, 17px/1.62, 68ch measure) and a
  sources rail right, exactly as the mock places them.
- Sources rail: `--info` mono numerals, source name, a source-type chip, and the
  independent-domain count in the label.
- The citation caveat is rendered on the page, not implied.
- No proof-red fill anywhere on this viewport. A published report is a document;
  the accent budget is spent by not spending it.

### 3.2 The three unavailable states

Mocked in this feature's own commit (`0e750cb`) before any code, per the fleet's
build-against-the-mocks rule.

| Cause | HTTP | What the reader is told |
|---|---|---|
| No such slug | 404 | "No report at this address" |
| Withdrawn by its publisher | 410 | "This report is no longer published", with the withdrawal date |
| Past the anonymous retention window | 410 | "This report has passed its retention window" |

Each names which one it is rather than collapsing to a generic not-found. The
download controls are absent on all three, because a withdrawn report withdraws
its files with it.

### 3.3 Storage and the artifact set

Three artifacts per report, all in Vercel Blob under a per-report random prefix:

| Kind | Content type | Downloaded as |
|---|---|---|
| `source` | `text/markdown; charset=utf-8` | `<slug>-source.md` |
| `distilled` | `text/markdown; charset=utf-8` | `<slug>-distilled.md` |
| `html` | `text/html; charset=utf-8` | `<slug>.html`, attachment only |

### 3.4 API surface

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/devices` | none, rate-limited | register an anonymous device; returns `deviceId` + `deviceSecret` **once** |
| `POST /api/reports/upload-token` | device | `handleUpload` token for direct-to-blob upload, size-capped, type-allowlisted |
| `POST /api/reports` | device | register uploaded artifacts as a published report; returns the public URL |
| `GET /api/reports` | device | this device's reports |
| `POST /api/reports/<slug>/revoke` | device, owner | withdraw |
| `POST /api/reports/claim` | session + device | move a device's reports to the signed-in account |
| `GET /r/<slug>` | none | the page |
| `GET /r/<slug>/download/<kind>` | none | the file, proxied |

---

## 4. Assumptions carried forward

Recorded rather than buried. Each is a real decision; each is reversible.

**A1 — This feature owns a *narrow* anonymous device identity.** The brief needs
an owner axis ("a unique id the apps pair against") and the DAG makes this item
independent of `DOS-pairing`. So it defines the minimum: a device record with an
opaque `publicId` and an HMAC-hashed `secret`, self-registered with no account.
It deliberately does **not** model pairing, fleet membership, reachability or
device naming — `DOS-pairing` owns those and should extend this record rather
than mint a second id. Flagged to the fleet as the seam between the two items.

**A2 — The page renders Markdown; it never renders the uploaded HTML.** The HTML
artifact is produced by an LLM-driven pipeline and uploaded by a client, which
makes it untrusted input by CP §1's trust-boundary rule. Rendering it inline
would be textbook stored XSS (CP §4 A03). The page therefore renders the
distilled Markdown with raw HTML disabled and link schemes validated; the `.html`
artifact stays downloadable, as an attachment, with `Content-Security-Policy:
sandbox` and `nosniff` on the response. This costs nothing the brief asked for —
the brief asks that the HTML be *carried and downloadable*, not that it be
executed on our origin.

**A3 — Downloads are proxied; a raw blob URL is never given to a reader.** A
Vercel Blob public URL is permanent and cannot be withdrawn. Handing one out
would make revocation cosmetic — the page would 410 while the file stayed live
for anyone who had the URL. All reads go through the app, so withdrawal is real.

**A4 — Retention is a mechanism with a stated default, not a settled policy.**
APPS-00 open question 3 is the owner's to answer. This builds the mechanism:
`expiresAt`, nullable, set at publish from `REPORT_ANON_RETENTION_DAYS`
(engineering default **180 days**), and cleared when a report is claimed to an
account. The number is one env var, not a code change. **This default needs the
owner's confirmation** — it is the only place here where an engineering choice
stands in for a product one.

**A5 — Revocation exists, and the reader is told plainly.** Answering the
brief's second open question: yes, a published URL can be withdrawn; the reader
gets a 410 that says a human withdrew it and when, not a 404 that pretends it
never existed. Sweeping expired blobs is a retention job, not this feature —
expiry is enforced at read time, which is what makes it correct even if a
sweeper never runs.

**A6 — Claiming is model and API only; the `/claim` page belongs to
`DOS-cloud-sync`.** The ledger assigns "settings sync, account claiming" there.
This item ships the nullable `userId`, the claim endpoint and the retention
clearing, so that surface has something to call.

**A7 — Uploads go client-direct-to-blob.** A 60,000-token report plus its HTML
can exceed Vercel's 4.5 MB request-body cap; CP §3 forbids piping file bytes
through a Route Handler to forward them to blob storage. The publisher asks for
a short-lived token, uploads directly, then registers the result.

**A8 — Title and summary are supplied, not generated here.** APPS-00 puts the
AI title and one-line summary on the run's critical path, and the ledger gives
them to `DOS-ledger`/`DOS-run-lifecycle`. This feature *requires* them at
publish and displays them; it does not call a model.

**A9 — The slug is longer than the mock's illustrative one, deliberately.** The
mock's URL chrome reads `/r/8fe3a686` — 8 hex characters, 32 bits, enumerable in
minutes. That is illustrative text in a design mock, not a behavioural contract,
and the acceptance sketch's "report URLs are unguessable" governs. Slugs are 22
characters of base64url from `crypto.randomBytes(16)` — 128 bits. Recorded as a
knowing divergence from the mock's chrome, on security grounds.

**A10 — The public base URL is configurable.** The mock shows report URLs on
`dossier.fledgeling.app` while the app sits at `app.dossier.fledgeling.app`, and
`ORCHESTRATOR.md` records that neither host resolved on 8 August 2026.
`REPORT_PUBLIC_BASE_URL` defaults to the app's own origin, so the URL the API
returns follows whatever `DOS-launch-prep` settles without a code change.

---

## 5. Specification Sentinel — product, UX and compliance review

**Product.** The feature is correctly the *hinge* item: three later items consume
its output (`DOS-app-mcp` returns the URL and each MD file; `DOS-exports` builds
on the artifact set; `DOS-cloud-sync` claims the anonymous ones). The riskiest
product choice is A1 — inventing an id that `DOS-pairing` also needs. Mitigated
by keeping the record deliberately anaemic and flagging the seam; the failure
mode to avoid is two independent device tables.

**UX.** Two gaps in the brief that the mock now closes. First, the acceptance
sketch has no failure states at all, and a public URL's failure states *are* its
UX — a link that 404s identically whether it never existed, was withdrawn, or
expired teaches the reader that the product is broken. Second, "Zip by email" is
on the mock's button row but belongs to `DOS-exports`; rendering it as a working
control would be a lie, and removing it would silently contradict the mock, so it
stays visible and disabled with the reason stated — the same discipline
`DESIGN.md` §7 applies to unavailable runners.

**Compliance and safety.** The public page is the one surface in the product that
serves attacker-influenceable content to strangers on our origin, which makes A2
and A3 the load-bearing decisions in this spec rather than details. Two further
points: an unauthenticated device-registration endpoint is a free-record faucet
and needs IP rate limiting and a hard cap; and `POST /api/reports` must not trust
a client-supplied blob URL, or a device could register someone else's file — the
registered pathname must be one this device's own token authorised.

**Readiness: READY.** No question here needs a human before work can start. A4's
number wants the owner's confirmation but does not block — it is an env var, and
the mechanism is right whatever the number turns out to be.

**Out-of-family review gate: `codex: opted out`.** `ORCHESTRATOR.md` § Fleet
policy sets `external-model-clis: off` for this fleet — Codex and cursor-agent
would transmit this spec and every file the reviewer opened to a third party, and
this is an unreleased product. The spec review ran in-family. Per the fleet
policy this is a correct run needing no escalation, not a degraded one.

---

## 6. Acceptance criteria — the oracle every later stage measures against

| # | Criterion |
|---|---|
| AC1 | `GET /r/<slug>` returns a published report to a caller with no cookie, no account and no device credential. |
| AC2 | Source MD and distilled MD download as two distinct files, `text/markdown`, with distinct `Content-Disposition` filenames; the HTML artifact downloads as an attachment and is never rendered inline on our origin. |
| AC3 | Report ownership is server-side and keyed on a durable device public id, so it outlives an app reinstall; listing a device's reports needs only that id and its secret. |
| AC4 | Slugs carry ≥128 bits of CSPRNG entropy and blob pathnames are never exposed to a reader. |
| AC5 | The page states the citation caveat: "live" means the URL resolves, not that the source supports the claim. |
| AC6 | A never-published slug 404s; a withdrawn report 410s; an expired report 410s. Each says which it is, on the page and on every download route. |
| AC7 | Publishing, listing and revoking require device authentication, and a device cannot read, list or revoke another device's reports. |
| AC8 | No uploaded Markdown or HTML can execute script on our origin. |
| AC9 | The page matches the mock's document register: hard edges, serif reading column at 68ch, sources rail right with `--info` numerals, mono chrome labels, zero proof-red fills. |
| AC10 | `pnpm gate` is green at the repo root; `packages/mcp` is untouched. |

---

## 7. Progress

Filled by `/work`. See `docs/plans/plan-DOS-reports.md` for the build order.
