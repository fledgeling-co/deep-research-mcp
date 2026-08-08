# plan-DOS-exports — five slices, the vocabulary before either consumer

**Spec:** `docs/specs/spec-DOS-exports.md`
**Branch:** `feature/DOS-exports` off `ai/monorepo-and-design-contract`
**Tier:** Standard — one new contract module, one new lib pair in `apps/web`,
two routes, one email template, one Swift file. No new dependency, no schema
change, no lockfile change.

---

## Ordering, and the one thing it is protecting

The vocabulary lands first and everything else imports it. The failure mode
this ordering exists to prevent is on record in this repo twice: two device
models with a duplicate-key reproduction, and two `RunTier` definitions that
broke the contract barrel at the Wave 3 merge.

`ARTIFACT_KINDS` already exists, in `apps/web/lib/reports/artifacts.ts`. The
Swift side and the zip builder both need it. **Adding a second copy is the
failure mode**, so slice 1 moves the tuple into `packages/contract` and leaves
`artifacts.ts` re-exporting it — every existing call site keeps its import and
there is one definition in the product.

## Slice 1 — `packages/contract`: the export vocabulary

**Files:** `src/export.ts` (new), `src/export.test.ts` (new),
`src/export.fixtures.json` (new), `src/index.ts` (one export line),
`apps/web/lib/reports/artifacts.ts` (import + re-export, ~4 lines).

1. `ARTIFACT_KINDS` / `ArtifactKind` / `isArtifactKind` move here verbatim.
2. `BUNDLE_ENTRIES` — the four names inside the archive, and the two builders
   `bundleDirectory(slug)` / `bundleFilename(slug)`. Both take a slug that has
   passed a guard and throw rather than sanitise, matching `downloadFilename`'s
   existing stance: a caller that got here with a bad slug has a bug upstream.
3. `renderSourceRegistry(input): string` — the pure renderer. Deterministic
   output, `\n` line endings, dates formatted as `en-GB` long/short in UTC to
   match what the page prints.
4. `ExportRecipient` and its two constructors. No string constructor (spec
   §4.3).
5. `export.fixtures.json` — three registry cases: full (dereferenced, panel,
   sources), minimal (no sources, no dereference date), and one with a source
   whose label carries characters that must survive verbatim. The Swift suite
   reads the same file.

**Green when:** `pnpm --filter @dossier/contract test` passes and the barrel
still type-checks with no duplicate export.

## Slice 2 — `apps/web/lib/reports/zip.ts`: the archive

**Files:** `zip.ts` (new), `zip.test.ts` (new).

A minimal ZIP writer over `node:zlib`: local file header, deflate-or-store per
entry, central directory, EOCD. No dependency, no lockfile change (spec §4.2).

Decisions taken here rather than discovered later:

- **Deflate, with a stored fallback** when the deflated bytes are not smaller.
- **No Zip64.** A published artifact is capped at `MAX_ARTIFACT_BYTES` (16 MiB)
  and there are four entries; the writer asserts the ceiling rather than
  silently emitting an archive whose fields have overflowed.
- **DOS timestamps** are the format's, not ours — a fixed epoch constant so an
  archive of the same report is byte-identical between builds. A varying
  timestamp would make the output untestable for no reader benefit.
- **UTF-8 names with the language-encoding flag set**, so a name is not
  mis-decoded by an OS default codepage.

**Green when:** the test round-trips every entry through `inflateRaw` AND the
system `unzip -t` reports no errors on the produced file. Testing our reader
against our writer would prove only that they agree.

## Slice 3 — `apps/web/lib/reports/export.ts`: build it, send it

**Files:** `export.ts` (new), `export.test.ts` (new),
`emails/report-export.tsx` (new).

- `buildReportBundle(slug, now)` → `{ ok: true, zip, filename, title } | { ok:
  false, reason }`. Loads all four artifact URLs through `loadArtifact`, which
  carries the availability decision (spec §4.5) — the reasons are that
  function's states plus `unfetchable`.
- `sendReportBundle({ bundle, recipient })` → Resend, with the zip as an
  attachment. Takes an `ExportRecipient`; `to:` is unreachable from a request.
- `ReportExportEmail` — a React Email template, per BP §8. Title, one-line
  summary, what is in the archive, and the report's URL.

**Green when:** unit tests cover a revoked report refusing to bundle, an
unfetchable artifact reporting `unfetchable` rather than an empty archive, and
the four-entry manifest.

## Slice 4 — the two routes, and the button

**Files:** `app/r/[slug]/email/route.tsx` (new),
`app/api/reports/[slug]/email/route.ts` (new),
`app/r/[slug]/route.tsx` (CSP `form-action`),
`app/r/[slug]/document.tsx` (the control + the result document),
`app/r/[slug]/styles.ts` (whatever the result document needs and the sheet
does not already carry), `app/r/[slug]/document.test.tsx` (extend).

Browser route, in order (CP §6.1: origin → rate limit → auth → work):

1. `sameOrigin` — a form POST from another origin is refused.
2. `getSession()`. Signed out renders the "sign in to email yourself a copy"
   document with a 401, rather than redirecting — the reader is on a document
   and gets told what happened, which is the same discipline the four
   unavailable states apply.
3. Rate limit on the session's user id.
4. Build, send, render the result document.

Device route: `resolveOwner` → owner-scoped load → the claiming account's
address → `unaddressable` when there is none.

The `disabled` button becomes a `<form method="post" action="/r/<slug>/email">`
with a submit button carrying the same label and the same class, and the
`Zip by email arrives with exports.` line is deleted.

**Green when:** `pnpm --filter web test` passes, including a test that the
deferred sentence is gone and the control is no longer `disabled`.

## Slice 5 — `packages/dossier-kit`: the Swift engine

**Files:** `Sources/DossierKit/Export.swift` (new),
`Tests/DossierKitTests/ExportTests.swift` (new).

The same four entry names, the same registry bytes, and
`ReportExport.write(_:into:)` — a writer with no URLSession in its type, which
is what makes "offline" a property rather than a check (spec §4.7).

The registry renderer is a port, not a re-derivation, and the test reads
`packages/contract/src/export.fixtures.json` by relative path — the mechanism
`DOS-keys-budgets` used to catch a real 86-vs-87 divergence.

**Green when:** `pnpm kit:test` shows the new tests in `Executed N tests`, not
in the swift-testing zero-suite line that prints beside it.

## Gates

`pnpm gate --force` (never a cached replay), `pnpm kit:test`, and
`pnpm gate:all` before reporting ready. `packages/mcp` must show 0 diff lines.

## Risks

1. **`app/r/[slug]/route.tsx` and `app/r/[slug]/email/route.tsx` coexisting.**
   A Route Handler at a segment and another at a child segment is legal, but
   this repo pins `next: "latest"` and `apps/web/AGENTS.md` warns the local
   Next is not the one in training data. Verified by a real `next build`, not
   by assertion — if it fails the route moves to `/api/reports/[slug]/email`
   with a form post and the same result document.
2. **A sibling touching `packages/contract/src/index.ts`.** Three Wave 4
   branches are live. One added line at the end of the barrel; a conflict there
   is a one-line resolution, and the duplicate-symbol hazard is checked by
   building the contract package after any rebase.
3. **`unzip` absent from the test host.** The test skips the third-party check
   with a stated reason rather than failing, and the inflate round-trip still
   runs — a skip that says why is honest; a silently dropped assertion is not.
