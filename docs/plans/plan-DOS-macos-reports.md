# plan-DOS-macos-reports — six slices, bottom-up

**Spec:** `docs/specs/spec-DOS-macos-reports.md`
**Branch:** `feature/DOS-macos-reports`

Bottom-up, because the last two slices are views and every decision they make is
taken in a slice below them that `swift test` can drive directly. Each slice is
one commit and leaves the gate green.

---

## Slice 1 — the store on disk

`packages/dossier-kit/Sources/DossierKit/Export.swift`
- `RegistrySource: Decodable` → `Codable`. One word. The sidecar has to be
  written as well as read, and a second source type would be a second
  vocabulary.

`apps/macos/Sources/AppCore/State/ShellPaths.swift`
- `reportsDirectory` → `~/.dossier/reports`. Sibling of the run store, never
  inside it.

`apps/macos/Sources/AppCore/State/ReportLibrary.swift`
- `StoredReport` — `packages/app-mcp`'s `reportSchema` in Swift, `Codable`,
  `Identifiable` on `slug`.
- Decoding applies the D4 URL guard: a `url` whose scheme is not `http`/`https`,
  or which is unparseable, decodes to `nil` rather than throwing. A report with
  a bad URL is still readable; only the clipboard action goes.
- `ReportLibrary` — `list()`, `stored(for:)`, `localReport(for:)`,
  `bytes(of:for:)`, `isOnDevice(_:)`. **No write API.** No `URLSession`.
- `list()` is total: a sidecar that will not decode is skipped and counted, and
  the count surfaces as `unreadable` rather than as a silently shorter list.

**Tests** (`AppCoreTests/ReportLibraryTests.swift`)
- round-trip a sidecar; list is newest-first; a malformed sidecar is skipped and
  counted; `javascript:`, `data:`, `file:` and `not a url` all yield `url == nil`
  while the rest of the report survives; a malformed slug throws from every path
  that builds one; `RunStoreBoundary.touchesRunStore(reportsDirectory)` is false.

## Slice 2 — the writer, in the module that owns writing

`apps/macos/Sources/DossierRunLifecycle/ReportPublisher.swift`
- `publish(_ report: ReportExport.LocalReport)` → calls `ReportExport.write`
  into the library root, then writes the sidecar atomically.
- Nothing else. It is the counterpart of `StatusWriter` and it is deliberately
  not reachable from `AppCore`.

**Tests** (`DossierRunLifecycleTests/ReportPublisherTests.swift`)
- publish then read back through `ReportLibrary` — the four bundle entries exist
  with exactly the merged filenames, the sidecar decodes, and `sources.md` is
  byte-identical to `ReportExport.sourceRegistry`.
- publishing twice is idempotent on the bundle and refreshes the sidecar.

## Slice 3 — the list, decided

`apps/macos/Sources/AppCore/Presentation/ReportsModel.swift`
- `State` = `unloaded | empty | loaded([Row]) | unreadable(String)`.
- `Row` — `slug`, `title`, `summary`, `domains` (`"23 domains"`), `date`
  (`ReportExport.shortDateUTC`), `canCopyURL`, `presentation` (`.normal` /
  `.dimmed`).
- Neither title nor summary is ever blank: an empty stored value becomes a
  stated fallback, and `hasBareRow` is the oracle acceptance 1 drives.
- `offlineNotice` when `online == false`.
- `accentBudget` — one `Start research` when empty, nothing otherwise.

**Tests** (`AppCoreTests/ReportsModelTests.swift`)
- `unloaded` is not `empty`; a blank title/summary on disk still renders words;
  `hasBareRow` is false across every path; the domain chip reads `1 domain` at
  one; the budget is exactly one when empty and zero when populated.

## Slice 4 — the reader, decided

`apps/macos/Sources/AppCore/Presentation/ReportReaderModel.swift`
- `ReadingParagraph` and the `[n]` split. `[abc]`, `[]` and an unclosed `[` stay
  text.
- Eyebrow `8 August 2026 · panel of 5` from `ReportExport.longDateUTC`, degrading
  to the date alone when the panel is empty.
- `sourcesHeading`, `SourceRow` (two-digit numeral, label, one chip), the two
  merged notes verbatim.
- `body` = `.prose([ReadingParagraph])` from `distilled.md`, or
  `.notOnDevice(String)`.
- `ReportExporter.markdown(for:)` / `filename(for:)`, both through
  `ReportExport`.
- `accentBudget` — empty, and asserted empty.

**Tests** (`AppCoreTests/ReportReaderModelTests.swift`)
- citation split over prose containing brackets, adjacent markers, and a marker
  at the very start and end; the exporter returns the same bytes as
  `ReportExport.bytes(of: .source,…)`; a bundle-less report yields
  `.notOnDevice`; the notes match `DossierKit`'s constants by identity.

## Slice 5 — the two screens

`apps/macos/Sources/DossierUI/Reports/ReadingColumn.swift`
- `width(for:size:)` — measures 68 `n`s in the **resolved** reading face through
  `NSAttributedString.size()`, so the measure is a measurement rather than a
  guessed ratio, and falls back to a stated constant when nothing resolves.

`ReportsView.swift` — the rows, the skeletons, the dashed empty block, the
offline notice, the `unreadable` notice.
`ReportReaderView.swift` — the hairline toolbar (back · title · `Download .md` ·
`Copy URL`), the reading column, the 236pt rail.

**Tests** (`DossierUITests/ReportViewTests.swift`)
- the column resolves to 68 characters of the reading face and is not the chrome
  face's width; the reader declares no proof fill; accessibility labels carry
  title + summary in one utterance.

## Slice 6 — wire it in

`DossierUI/Window/RootWindow.swift` — one branch: `.reports` renders the section
once the library has been read; the shell's empty state stands until then, the
same discipline `ledger` and `credits` already use.
`AppCore/Presentation/SectionCatalog.swift` — `ownedBy` for `.reports` becomes
nil, because the section is no longer a scope boundary.

**Tests** — `SectionCatalogTests` and `DesignRuleTests` updated for the one
section that now renders for real.

## Gates

`pnpm gate --force`, `pnpm swift:gate`, `pnpm mcp:gate` (expected untouched),
`pnpm ios:gate` if `apps/ios` is touched — it is not. `packages/mcp` diff must be
zero lines.
