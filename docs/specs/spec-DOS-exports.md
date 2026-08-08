# spec-DOS-exports — a report you can put in your repo

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-exports.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § iOS / iPadOS app, § Storage
**Surfaces:** web · contract · dossier-kit — (api: no change needed, §7; ios/macos hosts deferred, §8)
**Branch:** `feature/DOS-exports` off `ai/monorepo-and-design-contract`
**Builds on:** `DOS-reports` (merged `c91016b`) — Blob storage, the `/r/<slug>`
page and its three download routes already exist. This feature adds the fourth
control that page already draws, and never a second download path.

---

## 1. What this is

A research report that can only be read inside our app is worth less than one a
user can put in their repo. Three exits, and they are not variations on one
thing:

1. **Individual files** — HTML, source MD, distilled MD. On the web these are
   the three download routes `DOS-reports` already shipped. On device they are
   files written into the Files app.
2. **The zip, by email** — HTML + source MD + distilled MD + **the source
   registry**, one archive, sent by Resend.
3. **Offline** — export of a report already on device needs no network.

The brief's fourth sentence is the one that shapes the design: *emailing goes
only to the authenticated user's own address, never to an address supplied in
the request.* That is not a validation rule to remember. It is made structural
here — the send function cannot be handed a string, only a recipient that was
resolved from an authenticated identity (§4.3).

## 2. What the mocks say (authoritative on behaviour)

| Surface | Mock | What it draws |
|---|---|---|
| web | `dossier-web-mock.html` L360–366 | `Source .md` · `Distilled .md` · `.html` · **`Zip by email`** on the published report page |
| iOS | `dossier-ios-mock.html` L313–317 | An `Export` card: `Save to Files` · `Markdown` · `Distilled` · `HTML` · `Zip by email` |
| iPadOS | `dossier-ipados-mock.html` L157, L283 | An `Export` button in the content toolbar |
| macOS | `dossier-macos-mock.html` L517–518 | `Download .md` · `Copy URL` in the reader's title bar |

**`DOS-reports` left the seam explicitly.** `apps/web/app/r/[slug]/document.tsx`
renders the fourth control today as visible-and-disabled with a stated reason —
the discipline DESIGN.md §7 applies to unavailable runners:

```tsx
{/* This control belongs to DOS-exports; making it work is not this
    feature's to do, and pretending it works or quietly dropping it are
    both worse. */}
<button className="btn" type="button" aria-disabled="true" disabled>
  Zip by email
</button>
...
<p className="deferred">Zip by email arrives with exports.</p>
```

**This feature makes that button work and deletes that sentence.** It adds no
screen the mocks do not carry. That constraint is what settles the web design
below, and it settles it better than the alternative did.

### 2.1 The consequence: the published page has no JavaScript, on purpose

`/r/<slug>` is a Route Handler that renders a string under
`Content-Security-Policy: default-src 'none'` with no `script-src` at all. A
reader of a shared link gets a document, and that is a property worth keeping.

So the button cannot be a `fetch()` button, and inventing an app-chrome screen
to host one would add a surface the mocks do not carry. It is a **form POST**
to `/r/<slug>/email`, whose response is a document in the same visual language
as the four unavailable states that page already ships. Zero JavaScript, on the
mocked surface, and the outcome is a page the reader can read.

The one cost is precise and is taken deliberately: the page's CSP moves from
`form-action 'none'` to `form-action 'self'`. That directive governs where a
form may submit; `'self'` permits our own origin and nothing else, so the page
still cannot post anywhere a reader's report author might choose.

## 3. Scope

**In:**

- `packages/contract/src/export.ts` — the export vocabulary, owned once: the
  artifact kinds, the bundle's entry names, the source-registry renderer, and
  the recipient rule. Pinned to Swift by `export.fixtures.json`.
- `apps/web/lib/reports/zip.ts` — a zip writer, no new dependency (§4.2).
- `apps/web/lib/reports/export.ts` — build the bundle, send it. One path.
- `apps/web/app/r/[slug]/email/route.tsx` — the browser's form POST.
- `apps/web/app/api/reports/[slug]/email/route.ts` — the native clients' JSON
  POST, device credential.
- `apps/web/emails/report-export.tsx` — the React Email template.
- `packages/dossier-kit/Sources/DossierKit/Export.swift` — the Swift engine:
  the same vocabulary, the same registry bytes, and an offline writer.

**Out, and why:**

- **A second download path.** `DOS-reports` owns `/r/<slug>/download/<kind>`
  and the availability decision behind it. Everything here reads through it.
- **A `apps/api` module.** See §7 — there is nothing for it to own that would
  not be a second reports surface.
- **The `dossier-app-mcp` export tool.** Deferred, §8.

## 4. Design

### 4.1 The zip's contents, and the source registry

The brief: *the zip contains HTML, source MD, distilled MD and the source
registry.* Three of those are stored blobs. The fourth is not stored anywhere —
the registry is the `sources` array on the report row, the counts beside it,
and the dereference date. So the bundle is three fetched files plus one
**rendered** file.

```
dossier-<slug>.zip
└── dossier-<slug>/
    ├── report.html      the stored HTML artifact, byte for byte
    ├── source.md        the stored source markdown
    ├── distilled.md     the stored distilled markdown
    └── sources.md       rendered here, from the report row
```

Nested under one directory so unzipping into a repo does not scatter four files
into the current working directory.

`sources.md` carries the two honesty rules DESIGN.md §9 names, because a
registry that drops them is where they would first be dropped:

- **Agreement is not corroboration** — the header states the independent-domain
  count separately from the source count, in that order.
- **"Live" means the URL resolves, not that the source supports the claim** —
  stated verbatim, and the dereference date appears only when there is a real
  date to put in it. The page already applies exactly that rule; a file that
  claimed a check which never happened would be the dishonesty the caveat
  exists to prevent.

The renderer is a pure function in `packages/contract` and is byte-identical in
Swift, pinned by `export.fixtures.json`. That is not tidiness: a user who
exports the same report from the phone and from the web and gets two different
registries has been told two different things about the same evidence.

### 4.2 The zip writer, and why it is not a dependency

ORCHESTRATOR.md records `pnpm-lock.yaml` as the shared surface that conflicts
when concurrent branches install, and Wave 4 has three siblings in flight. A
zip writer is ~140 lines of a documented format over `node:zlib`, which Node
already ships. Writing it costs less than the lockfile conflict and this branch
therefore **adds no dependency and does not touch the lockfile**.

Deflate per entry, falling back to stored when deflate does not shrink the
bytes — an already-compressed entry must not grow. Verified by inflating every
entry back and comparing to the input, and by unzipping the archive with the
system `unzip` in the test, so the assertion is not that our reader agrees with
our writer.

### 4.3 The recipient rule, made structural

> Emailing goes only to the authenticated user's own address — never to an
> address supplied in the request.

A `to: string` parameter with a comment above it is the version of this rule
that survives until the first refactor. Instead:

```ts
export type ExportRecipient = { readonly address: string; readonly __own: unique symbol };
```

`sendReportBundle` takes an `ExportRecipient`. The only constructors are
`recipientFromSession(session)` and `recipientFromAccount(user)`, both of which
take an already-authenticated record. **There is no constructor from a string**,
so the request body cannot reach the `to:` field — not because a validator
rejects it, but because no code path exists to carry it there.

The request schemas are additionally `.strict()`, so a body carrying `to`,
`email` or `cc` is a 400 rather than a silently ignored field. Belt, and the
braces are the type.

### 4.4 Who may email themselves what

Two callers, two authentications, one builder.

| Caller | Auth | May email | Address |
|---|---|---|---|
| Browser, from `/r/<slug>` | session cookie | any report that page will render | the session's own |
| Native client | device credential (Bearer) | a report **its own device published** | the claiming account's |

The browser rule looks looser and is not. That page already serves all three
artifacts to anyone holding the link, and the registry is printed on it — so
the zip discloses nothing a reader could not already download one file at a
time. What it costs is our Resend quota, which is what the rate limit in §4.6
guards.

The device rule is stricter because a device credential is an owner credential,
and an owner action that is not owner-scoped is an IDOR waiting for its second
endpoint. The owner is scoped **into the query filter** (CP §4 A01), not
compared after the fetch.

A device whose fleet no account has claimed has no address. That is reported as
`unaddressable` — the shape `deliverBudgetNotice` already established — and
never as a successful send, because a delivery system that silently reaches
nobody looks identical to one that works.

### 4.5 Availability is decided once, and it is already written

A withdrawn report must not be emailable. `availabilityOf` is the single
mandatory decision `DOS-reports` built for exactly this, and the bundle builder
routes through `loadArtifact`, which already refuses to yield a URL for a report
that is not readable. No second copy of the revoked/expired rule is written
here — a bundle route that answered differently from the page is precisely the
split-brain that function exists to prevent.

### 4.6 Rate limits

Emailing is a state-mutating, money-adjacent, spam-shaped endpoint (CP §6.11:
rate-limit every mutating and expensive route, and key an authenticated one by
user id). Two counters in Redis, both keyed on the identity rather than on an
address a caller controls:

- `export:email:user:<userId>` — 10 per hour.
- `export:email:device:<deviceId>` — 10 per hour.

`redis().incr` then `expire` on first increment is the shape §6.11 warns can
strand a TTL-less key; the existing `underLimit` helper in `lib/devices.ts` has
the same shape, so this feature reuses it rather than writing a third one, and
records the gap rather than silently fixing a merged file's limiter.

### 4.7 Offline, on device

"Export works offline for reports already stored on device" and "send the whole
thing as a zip by email" are different promises: the second needs a network by
definition. So the Swift engine writes **files**, not an archive — the Files-app
export the iOS mock's first four chips describe — and the fifth chip, `Zip by
email`, is the network call to §4.4's device route.

`DossierKit.ReportExport` therefore takes report content the caller already
holds and writes `report.html`, `source.md`, `distilled.md` and `sources.md`
into a directory, with no URL session anywhere in the type. Offline is not a
mode it checks for; it is the absence of a network dependency.

## 5. Acceptance criteria

- **AC1** The zip contains exactly four entries — HTML, source MD, distilled MD
  and the source registry — under one `dossier-<slug>/` directory, and a third-
  party unzip reads every one of them.
- **AC2** No code path sends to an address taken from a request. Proved by the
  absence of a string constructor for `ExportRecipient`, and by a route test
  that a body carrying `to` is rejected rather than honoured.
- **AC3** A revoked or expired report is not emailable and not bundleable, by
  the same decision the page uses.
- **AC4** A device whose fleet no account has claimed gets `unaddressable`, not
  a reported success.
- **AC5** The registry rendered in TypeScript and in Swift are byte-identical,
  pinned by a shared fixture.
- **AC6** The published page's `Zip by email` control works, on the surface the
  mock puts it, with no JavaScript served to the reader.
- **AC7** The Swift export writes its four files with no network dependency in
  the type.
- **AC8** `pnpm-lock.yaml` is unchanged.

## 6. Design rules this feature can break, and how it does not

- **One proof-red filled moment per viewport.** The email result document is a
  statement, not a call to action — it carries no red fill, exactly as the four
  unavailable states do not.
- **The dark terminal block only where a run executes.** Nothing here executes
  a run; no terminal block appears.
- **Reading serif, chrome grotesk, numbers mono.** The result document reuses
  the page's own stylesheet, so it cannot drift from it.
- **`--info` is provenance only.** The registry is provenance and the page's
  citation numerals stay `--info`; the send result uses no semantic colour to
  mean "sent".

## 7. `apps/api`: nothing to add, and why that is the finding

The brief lists `api` as a surface. It is already participating and needs no
new code: `resolveOwner` resolves a device credential through
`GET /v1/fleet` — `apps/api`'s endpoint — and that resolution is what makes the
device route in §4.4 possible.

What `apps/api` must **not** grow is a reports or exports module. Reports live
in `apps/web`: the Blob store, the `Report` collection, the availability rule
and the three download routes are all there. A Nest module that fetched blobs
and sent mail would be a second reports surface, and the device-model
arbitration in ORCHESTRATOR.md is the record of what a second surface costs
here. Stated rather than silently skipped, per CP's §5 protocol.

## 8. Deferred children

Filed for the orchestrator to allocate; none is a gap in this feature.

1. **The iOS report reader and reports list.** The iOS mock draws the export
   card inside a reader that `apps/ios` does not have — that target is
   currently the widget bundle, a Live Activity driver and an app shell.
   `DOS-ios-shell` (already filed by `DOS-ledger`) is its host. The engine it
   will call ships here, tested.
2. **The macOS Reports section.** `ShellSection.reports` renders the shell's
   empty state and records `ownedBy: "DOS-reports"`. Its reader is where
   `Download .md` and `Copy URL` live.
3. **A `dossier-app-mcp` export tool.** `packages/app-mcp` returns each MD file
   individually today; "email me the bundle" is a natural eleventh tool and is
   not in this brief.
4. **`underLimit`'s non-atomic TTL** (`lib/devices.ts`) — `incr` then `expire`
   only when `n === 1`, which CP §6.11 names as strandable. Pre-existing in
   merged code; flagged, not drive-by fixed.

## 9. Open question from the brief, answered

> Whether the zip includes the raw per-backend reports or only the merged one.

**Only the merged one**, because only the merged one exists to include. A
published report carries exactly three artifacts — source, distilled, html —
and there is no per-backend artifact in the schema, the upload token's kind
table, or the publish call. Including them would require `DOS-reports` to store
them first. Recorded as a question for that feature rather than answered by
inventing a fourth artifact kind here.

---

## 10. What the build found, and what it verified

### 10.1 Every acceptance criterion, and how it is held

| AC | Held by |
|---|---|
| AC1 four entries, one directory | `lib/reports/export.test.ts` reads the archive back through its local headers; `lib/reports/zip.test.ts` hands the same bytes to `unzip(1)` |
| AC2 no address from a request | `ExportRecipient` has no string constructor, asserted by enumerating the module's own exports; `/api/reports/<slug>/email` returns 400 on a body carrying `to`, `email` or `cc` (e2e) |
| AC3 revoked/expired unbundleable | Unit and e2e, on both routes, through the one `availabilityOf` |
| AC4 unclaimed device unaddressable | e2e: 202 with `unaddressable: true`, never a reported send |
| AC5 registry byte-identical | `export.fixtures.json`, read by `export.test.ts` and `ExportTests.swift` |
| AC6 the control works, no JavaScript | `document.test.tsx` (the form replaces the disabled button, no `<script>`); e2e asserts `form-action 'self'` and no `script-src` |
| AC7 offline in the type | `DossierKit.ReportExport` has no `URLSession`; `ExportTests` writes four files |
| AC8 lockfile unchanged | `git diff … -- pnpm-lock.yaml` is 0 lines |

### 10.2 Three defects this feature found in merged code

1. **`/api/auth/dev-login` read `DEV_LOGIN_EMAIL` with `??`** while `.env.example`
   ships it present-but-empty, so a developer who copied the example got a 500
   instead of a session. BP §6.8 names this exact trap. One token, fixed — the
   acceptance suite could not sign in until it was.
2. **`underLimit`'s TTL was strandable.** `INCR` then `EXPIRE` only when
   `n === 1` leaves a key with no expiry if the process dies between them, which
   is a permanent rate-limit lockout (CP §6.11). It moved to
   `lib/rate-limit.ts` as this feature's second consumer arrived, and re-asserts
   the expiry when the key has none.
3. **The four masthead controls were one pixel out of line.** Three are anchors
   and the fourth is a `<button>`, which takes `line-height: normal` from the UA
   — 38px against 36px. Found by measuring the rendered boxes, not by looking.

### 10.3 What was NOT verified, stated plainly

- **A successful send has never run.** It needs the artifact bytes back from
  Vercel Blob and there is no local emulator; a test-only bypass in `isBlobUrl`
  would weaken the SSRF guard that is the whole point of that function. Every
  gate *before* the fetch is exercised end to end and stops at 502
  `unfetchable`, and the archive's contents are pinned by the unit suites.
  Resend has never been handed a real attachment by this code.
- **`pnpm mcp:gate` did not run in this worktree** — `packages/mcp` keeps its
  own npm `node_modules`, which a fresh worktree does not have. The constraint
  it exists to check is verified directly instead: the diff against the
  integration branch touches 0 lines under `packages/mcp`.
- **The iOS and macOS hosts do not exist**, so the Swift engine is verified by
  its own suite and not by a screen. §8 records who owns each host.
