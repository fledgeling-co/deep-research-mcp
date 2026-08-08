# spec-DOS-reports — storage, published URLs, downloads

**Status:** In Review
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

### 3.2 The unavailable states

Mocked in this feature's own commits (`0e750cb`, then `71afbd6` for the fourth)
before any code, per the fleet's build-against-the-mocks rule.

| Cause | HTTP | What the reader is told |
|---|---|---|
| No such slug | 404 | "No report at this address" |
| Withdrawn by its publisher | 410 | "This report is no longer published", with the withdrawal date |
| Past the anonymous retention window | 410 | "This report has passed its retention window" |
| Published, but its stored text did not come back | 502 | "This report could not be loaded" — published and not withdrawn, try again |

The fourth was found during work and is recorded as A14 in §7: it is a state the
page can genuinely be in, and telling that reader "no report here" would be a lie
they might act on by discarding the link.

Each names which one it is rather than collapsing to a generic not-found. The
download controls are absent on all four, because a withdrawn report withdraws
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
| ~~`POST /api/devices`~~ | — | **Removed at merge time (§8).** A publisher pairs through `apps/api` and uses that credential; there is no second device identity. |
| `POST /api/reports/upload-token` | device | `handleUpload` token for direct-to-blob upload, size-capped, type-allowlisted |
| `POST /api/reports` | device | register uploaded artifacts as a published report; returns the public URL |
| `GET /api/reports` | device | this device's reports |
| `POST /api/reports/<slug>/revoke` | device, owner | withdraw |
| `POST /api/reports/claim` | session + device | move a device's reports to the signed-in account |
| `GET /r/<slug>` | none | the page |
| `GET /r/<slug>/download/<kind>` | none | the file, proxied |

"device" throughout means the pairing credential `apps/api` issues, sent as
`Authorization: Bearer <credential>` and resolved to a `ReportOwner`
(`@dossier/contract`). The header, never the cookie — see §8.

---

## 4. Assumptions carried forward

Recorded rather than buried. Each is a real decision; each is reversible.

**A1 — This feature owns a *narrow* anonymous device identity.**
**SUPERSEDED at merge time. See §8.** The brief needs an owner axis ("a unique
id the apps pair against") and the DAG made this item independent of
`DOS-pairing`, so this spec defined the minimum: a device record with an opaque
`publicId` and an HMAC-hashed `secret`, self-registered with no account. It
deliberately did **not** model pairing, fleet membership, reachability or device
naming — `DOS-pairing` owns those and was asked to extend this record rather
than mint a second id. `DOS-pairing` merged first and defined its own, and
`ORCHESTRATOR.md` § ARBITRATION resolved the seam the other way round: the
contract owns the vocabulary and this item conforms. The reconciliation is
recorded in §8; the failure mode this assumption named — two independent device
tables — is what it avoided.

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

**Status: In Review.** Built on `feature/DOS-reports` in `.worktrees/DOS-reports`,
branched from and rebasing onto `ai/monorepo-and-design-contract`. See
`docs/plans/plan-DOS-reports.md` for the build order; every one of its twelve
steps landed.

### Gates

| Gate | Result |
|---|---|
| `pnpm gate` (lint · typecheck · build) | 13/13 pre-rebase; **16/16 uncached** at the rebased head — see §8 |
| `pnpm test` (vitest + api jest) | 82 web unit tests, 1 api test, green |
| `pnpm --filter web test:e2e` | 31/31 pre-rebase; **47/47** at the rebased head with apps/api live — see §8 |
| `pnpm mcp:gate` | green — 120 test files, 2,684 passed, 2 skipped. Run from the main checkout: `packages/mcp` is excluded from the pnpm workspace, so its npm `node_modules` is never installed into a worktree and the gate cannot run here. `git diff` against the integration branch reports **0 files changed** under `packages/mcp`, so the engine on this branch is byte-identical to what was measured. |

### Decisions taken during work, beyond §4

**A11 — `/r/<slug>` is a Route Handler, not an App Router page.** Recorded in the
plan. A document needs an exact status per state, a per-response CSP and zero
client JavaScript; a page gives none of the three.

**A12 — A published report page is `noindex`.** AC4 makes unguessability an
acceptance criterion and the 128-bit slug *is* this page's access control, so
letting a crawler index one converts "readable by whoever holds the link" into
"readable by everyone who searches". Publicly **readable** with no session (AC1)
and publicly **discoverable** are different properties and only the first was
asked for. This is one prop to reverse and, like A4, it is a product call the
owner may want to make differently.

**A13 — `Referrer-Policy: no-referrer` lives in `next.config.ts`, not only on the
response.** A `headers()` entry overrides a header set in a Route Handler, so the
route's own value was being silently replaced by the global
`strict-origin-when-cross-origin`. A report URL is a capability and must not
travel in a `Referer` to every site the report cites. Found by the acceptance
suite, not by review.

**A14 — There is a fourth unavailable state.** A report that is published, not
withdrawn and not expired, whose stored text cannot be fetched, is a state the
page can genuinely be in. Rendering an empty reading column would be dishonest
and a bare 500 opaque, so it takes the same card and names itself: HTTP 502,
"published and has not been withdrawn", try again. Mocked before it was built.

### The one thing not covered end to end

The **200 render of a published report** is not exercised by the acceptance
suite. It needs the artifact bytes back from Vercel Blob, which has no local
emulator, and a test-only bypass of `isBlobUrl` would weaken the SSRF guard that
is the entire point of that function. Instead:

- a seeded report whose blob URL does not resolve proves the availability gate
  **passed** and storage then failed (502), which is the exact boundary; and
- the 200 page's markup is pinned by 34 unit tests in
  `apps/web/app/r/[slug]/document.test.tsx`, which assert the design contract
  directly — caveat present, Zip disabled with its reason, no proof-red fill,
  serif reading column at 68ch, `--info` on the citation numerals only.

Closing it properly needs a Blob token in CI. Raised as deferred work rather
than papered over.

### Acceptance criteria

| # | Where it is verified |
|---|---|
| AC1 | e2e — the public page answers with no cookie, no account, no device credential |
| AC2 | unit — three distinct filenames, correct types, no header metacharacters; route sets `attachment` + `nosniff` + `sandbox` |
| AC3 | e2e — a device lists only its own reports, by public id and secret alone |
| AC4 | unit — 22 base64url chars, 5,000-sample uniqueness; e2e — no blob URL in any page or API response |
| AC5 | unit — the caveat is rendered, and claims no dereference date it does not have |
| AC6 | e2e — 404 / 410 / 410 each named, on the page and on all three download routes |
| AC7 | e2e — cross-device revoke returns the same 404 as a nonexistent slug, byte for byte |
| AC8 | unit — a 15-payload XSS corpus through the renderer; e2e — `default-src 'none'` with no `script-src` |
| AC9 | unit — hard edges, 68ch serif column, mono chrome, zero proof-red fills on both viewports |
| AC10 | `pnpm gate` 13/13; `packages/mcp` untouched |

### Deferred work discovered

1. **A Blob token in CI**, to close the 200-render gap above. Small, and it is
   the only thing standing between this suite and full end-to-end coverage.
2. **The `/claim` page** — this item ships the endpoint, the model field and the
   retention clearing; the surface belongs to `DOS-cloud-sync` (A6).
3. **Zip by email** — rendered visible and disabled with its reason, per §7's
   runner-picker rule. `DOS-exports` owns making it work.
4. **A retention sweeper.** Expiry is enforced at read time, so the rule is
   correct even if no sweeper ever runs, but expired blobs are never reclaimed
   and will accrue storage cost.
5. ~~**The device model seam with `DOS-pairing`** (A1).~~ **Closed — see §8.**

---

## 8. The device reconciliation, at merge time

Rebased onto `ai/monorepo-and-design-contract` at `d66163d` (39 commits, from 20
behind to 0). Two conflicts were mechanical — `pnpm-lock.yaml` (resolved by
taking the base wholesale and re-running `pnpm install`, never hand-merged) and
`playwright.config.ts` (both sides' server setup merged). One was not.

### What was actually wrong

`ORCHESTRATOR.md` § ARBITRATION decided `packages/contract` owns the device
vocabulary. Conforming to it was not a rename:

- `apps/api` (DOS-pairing) persists devices as Mongoose model `Device` on
  collection `devices`, requiring `id`, `fleetId`, `kind`, `name`,
  `credentialHmac`, `pairedAt`, with a **unique compound index on
  `{ fleetId, id }`**.
- `apps/web` (this item) persisted its own model `Device`, on the same default
  collection name, requiring `publicId` and `secretHash`.
- Both apps read `MONGODB_URI`, and the dev default is one Mongo.

Pointed at one database, this app's registration wrote rows carrying neither
`id` nor `fleetId`; the second such row violates that unique compound index with
a duplicate-key error. "Two independent device tables" had a reproduction, not
just a smell — which is why this was a code change and not a merge formality.

### What changed

**`packages/contract` was extended, not forked.** `DEVICE_ID_PATTERN` /
`isDeviceId` (the `dev_`+16 shape `apps/api` mints) and `reportOwnerSchema`,
built as `deviceSchema.pick({ id: true })` extended with `fleetId` so the id
keeps the contract's own constraints by construction. A test pins that identity,
so a future change to the device id breaks compilation here rather than drifting.
`deviceSchema.id` was deliberately **not** tightened to the pattern: the pairing
tests seed readable ids (`d1`, `loft`, `studio`) and tightening the wire schema
would fail another item's green tests for saying what they mean.

**`apps/web` stopped owning a device.** `lib/devices.ts` no longer registers or
stores anything; it resolves the pairing credential through `apps/api`'s
`GET /v1/fleet`, whose `isSelf` flag is the answer. The pairing HMAC secret
stays in one process — a second copy in this app would be a second place for it
to leak from and to drift. `DeviceModel` is deleted, `POST /api/devices` is
gone, and `reportSchema` carries the contract's `deviceId` plus `fleetId`.

**Two things this surfaced that the rename alone would have missed:**

- *Resolution is a union, not `ReportOwner | null`.* 401 means "your credential
  did not resolve"; 502 means "we could not ask". Collapsing them would have a
  caller retrying a pairing-service outage as their own bad credential for ever
  — the same honest-failure discipline §3.2's fourth state exists for.
- *The resolver reads the `Authorization` header and NOT the credential cookie.*
  `lib/http.ts` records that this API's CSRF safety rests on exactly that. A
  cookie fallback — the obvious convenience, and the first thing written — would
  have made every publish and revoke forgeable by any page on the internet.

**`claimedByUserId` moved off the device onto the account** as
`UserModel.claimedDeviceIds`: `apps/api` owns the device row and this app has no
business writing to it. It also fixes something the old shape got wrong — it is
what keeps reports published *after* a claim from silently going back on a
180-day clock.

**The acceptance suite pairs a real device** rather than registering one, via the
real `POST /v1/pairing/codes` → `redeem` path. Two cases were added: the paired
id matches the contract's shape, and `POST /api/devices` answers 405 — a
leftover registration endpoint would be the second device table growing back,
and "unused" is not the same as "gone".

### Gates at the rebased head

| Gate | Result |
|---|---|
| `pnpm gate --force` | **16 successful, 16 total, 0 cached.** Forced, because a FULL TURBO replay of cached results says nothing about a merge. |
| `pnpm test --force` | 5/5 tasks, 0 cached: web 83 unit, `@dossier/contract` 75, `apps/api` 47 |
| `pnpm --filter web test:e2e` | **47 passed** against a running app, real Mongo, real Redis, with `apps/api` and `apps/web` both live — 31 reports, 15 `DOS-pairing` devices, 1 smoke |
| `packages/mcp` | **0 files, 0 diff lines** against the integration branch |

`DOS-pairing`'s own 15 device tests and 47 api tests passing unchanged on this
branch is the evidence that the reconciliation conformed to their contract
rather than bending it.

### The five defects found before the rebase all survived it

Markdown types (`@types/markdown-it`), the `Referrer-Policy: no-referrer`
override in `next.config.ts` (A13), `X-Robots-Tag` on `/r/:path*`, the
`REPORT_PUBLIC_BASE_URL || …` chain (a `??` chain passes a committed empty
string straight through), and the `isBlobUrl` exact-suffix hostname check that
closes the SSRF hole. Each re-verified in the rebased tree.

### Escalation: a dark-scheme defect that is NOT this item's to fix

`ORCHESTRATOR.md`'s merge checklist step 5 asks this branch to apply the
deferred dark-token fix to `design/mocks/html/dossier-web-mock.html` and confirm
**0 real contrast failures**. The token fix is present and correct
(`--ink-faint:#8A8E94`, and the dark block carries `--warn-ink:#C79A45`,
`--error-ink:#D8695F`, `--info-ink:#7CA6DE`). **The 0-failures confirmation
cannot honestly be given**, and the reason is not local to this mock.

Measured with `data-theme="dark"` asserted in the same evaluation that reported
the result, and with every colour resolved by painting it to a canvas and
sampling the pixel — so `oklch()` resolves to real sRGB instead of producing the
phantom ~1.0:1 readings a naive probe invents:

| Defect | Measured | Where |
|---|---|---|
| White text on dark `--proof` | **3.95:1** (needs 4.5) | all six mocks |
| `--ink` on the light-yellow highlight `oklch(92% 0.12 95)`, which never got a dark value | **1.08:1** | web, ios, ipados mocks |

Both are `design/DESIGN.md` token properties, not properties of this feature's
mock — including in the four mocks the fleet log records as "0 real failures in
dark". The likely history is visible in the numbers: white on the **light**
`--proof` measures **6.08:1**, which is the value a reviewer would have found
when checking whether a ~1.0:1 report was an artifact. It was an artifact in
light. In dark the true value is 3.95, and it appears to have been dismissed
along with it.

Not fixed here, deliberately. `design/DESIGN.md` is not this item's to edit, and
patching one mock's tokens would put it out of step with DESIGN.md and its five
siblings — the divergence the design contract exists to prevent. Raised for the
orchestrator, which owns both.

**This item's own surface is unaffected and was checked rather than assumed.**
`app/r/[slug]/styles.ts` gives `--hilite` a real dark value
(`oklch(38% 0.09 95)`), so the reading column's highlight measures **8.51:1** in
dark and **14.05:1** in light; and the published report carries no proof-red
fill at all (AC9), so the 3.95:1 pair does not occur on it. The implementation
is more correct in dark than the mock it was built from.

One observation, not a defect: `.read mark` is currently unreachable CSS —
markdown-it at `html: false` with no plugins never emits `<mark>`. It is left in
place because it is correct in both schemes and is what a future highlight
feature would use.

