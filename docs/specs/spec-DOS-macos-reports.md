# spec-DOS-macos-reports — the Mac's Reports section

**Status:** Ready for work
**Brief:** `docs/features-to-triage/DOS-macos-reports.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § macOS app, § Storage
**Surfaces:** macos (`AppCore`, `DossierUI`, `DossierRunLifecycle`) · dossier-kit (one word)
**Branch:** `feature/DOS-macos-reports` off `ai/monorepo-and-design-contract`
**Builds on, and never re-derives:**

| Merged item | What this feature consumes |
|---|---|
| `DOS-macos-shell` (`880bb3c`) | `ShellSection.reports`, `SectionDetail`, the primitives, `ShellPaths` |
| `DOS-reports` (`c91016b`) | the published `/r/<slug>` page and the public URL it mints |
| `DOS-exports` (wave 4) | `DossierKit.ReportExport` — the bundle, the registry renderer, the offline stance |
| `DOS-app-mcp` (`69c785b`) | `reportSchema` in `packages/app-mcp/src/reports.ts` — the report metadata vocabulary, and its `httpUrlSchema` scheme guard |
| `DOS-ios-shell` (round 2) | `ReportsScreen` / `ReportReader` — the phone's answer to the same question |
| `DOS-typefaces` (wave 5) | Newsreader, actually bundled, which is what makes a 68ch measure measurable |

---

## 1. What this is

`ShellSection.reports` renders the shell's empty state and records
`ownedBy: "DOS-reports"`. The Mac has had a Reports row in its sidebar since the
first window and it has never shown a report. This fills it in: the list, the
reader, and the two toolbar controls the mock draws.

Two screens, both already mocked, and nothing else:

- **`#reports`** (`dossier-macos-mock.html` L498–530) — one row per report:
  AI title, one-line summary, an `--info` domain chip, a short mono date.
- **`#reader`** (L532–571) — a hairline toolbar carrying `Download .md` and
  `Copy URL`, a serif reading column at a 68ch measure, and the sources rail on
  the right at 236pt over `--paper-shade`.

## 2. The decision this feature turns on: where a report lives on the Mac

The brief says the report store is merged. It is — but it is merged on the
**web**: `apps/web` owns the Blob store, the `Report` collection, the
availability rule and the three download routes, and §7 of `spec-DOS-exports`
is explicit that a second reports surface is the thing not to build.

So the Mac does not get a reports service. It gets a **library of reports
already on this device**, and that is exactly the artifact `ReportExport.write`
already produces:

```
~/.dossier/reports/
├── dossier-<slug>/          ← written by ReportExport.write, unchanged
│   ├── report.html
│   ├── source.md
│   ├── distilled.md
│   └── sources.md
└── dossier-<slug>.json      ← the metadata sidecar, this feature's only new file
```

**D1 — the sidecar sits beside the bundle directory, never inside it.**
`BundleEntry.allCases` is pinned to TypeScript by `export.fixtures.json`, and
the web builds its zip from the same four names. A fifth file inside the folder
would either break that fixture or quietly make the Mac's folder disagree with
the archive a user downloads. Outside, the folder stays byte-identical to what
the phone and the web produce, and the list is a directory walk over small JSON
files rather than a walk into every bundle.

**D2 — the sidecar's shape is `packages/app-mcp`'s `reportSchema`, not a new
one.** Slug, title, summary, panel, `sourceCount`, `domainCount`,
`citationsCheckedAt`, `sources`, `publishedAt`, `url`. That schema is already
`apps/web`'s `PublicReport` plus the URL its route adds, so the Mac's stored
report, the agent's tool result and the published page describe one thing. The
device-model arbitration in `ORCHESTRATOR.md` is the record of what a second
vocabulary costs here.

**D3 — reading is in `AppCore`, writing is in `DossierRunLifecycle`.** This is
`StatusReader` / `StatusWriter` again, and for the same reason: the shell reads
a file contract and cannot corrupt the work. `ReportLibrary` has **no write API
at all** — not a disabled one, absent — so no view can grow one. `ReportPublisher`
lives in the lifecycle module, calls the merged `ReportExport.write`, and then
writes the sidecar. `DOS-run-host` is its caller when a run lands; until then
the library is populated by an export the user already made, which is precisely
the population the offline promise is about.

**D4 — the URL is scheme-checked on the way out of the file.** `packages/app-mcp`
found `z.string().url()` accepting `javascript:alert(1)` for a value handed to a
human. This value goes to a human's clipboard. A sidecar whose `url` is not
`http`/`https` decodes with `url == nil`, and the row's `Copy URL` control is
**visible and disabled with the reason stated** — DESIGN.md §7's discipline for
an unavailable runner, applied to an unavailable action.

## 3. Scope

**In:**

- `AppCore/State/ReportLibrary.swift` — `StoredReport`, the read-only library,
  the URL guard, and `ShellPaths.reportsDirectory`.
- `AppCore/Presentation/ReportsModel.swift` — the list's four states and its
  rows.
- `AppCore/Presentation/ReportReaderModel.swift` — the reading column, the
  citation split, the sources rail, and the export actions' inputs.
- `DossierRunLifecycle/ReportPublisher.swift` — the writer.
- `DossierUI/Reports/ReportsView.swift`, `ReportReaderView.swift`,
  `ReadingColumn.swift` — the two screens and the measured 68ch column.
- `DossierUI/Window/RootWindow.swift` — one branch in `SectionDetail`.
- `dossier-kit/Export.swift` — `RegistrySource: Decodable` becomes `Codable`.
  One word; the sidecar has to be written as well as read.

**Out, and why:**

- **A reports API client.** `apps/api` serves no report body — the iOS reader
  records the same seam. Fetching a report the device does not hold is
  `DOS-app-mcp-publish`'s wire, not this.
- **A second download path.** Every byte this feature hands out comes from
  `ReportExport.bytes(of:in:)`.
- **`Zip by email`.** The mock's macOS toolbar carries two controls, not five.
  Adding the web's fourth control here would be inventing a surface.
- **An archetype in the reader's eyebrow.** The mock writes
  `Technical · 8 August 2026 · panel of 5`; nothing in the merged report
  vocabulary carries "Technical". The eyebrow is therefore
  `8 August 2026 · panel of 5`, and the omission is stated here rather than
  filled with a guess (CP §5).

## 4. What the mock fixes, and what it therefore forbids

| Element | Mock | Consequence |
|---|---|---|
| Row | title 500 · `.sm .muted .trunc` summary · `chip-info` `23 domains` · mono date, 64px right | A row is never a filename; the summary truncates rather than disappearing |
| Cancelled row | `opacity:.6`, neutral `Cancelled` chip, reason as the summary | Dimmed, never hidden |
| Reader toolbar | two `btn-ghost` | **No filled proof-red in the reader at all** |
| Reading column | `.read` — Newsreader 17/1.6, `max-width:68ch` | Serif, and the measure is a measurement |
| Citations | `.cite` — mono 11, `--info`, superscript | Provenance only; never a run status |
| Highlight | `--hilite` + `--hilite-edge` shadow | Annotated text only |
| Sources rail | 236px, `--paper-shade`, left hairline, `--info` numerals | Right; the left margin is reserved for annotation marks |
| Empty | `.empty` dashed block + one `btn-red` | The list's **only** filled-red moment, and only when empty |

### The accent budget, declared

- Reports list, populated: **0** filled red. Chips are `--info` washes, which
  the budget exempts.
- Reports list, empty: **1** — `Start research`, the mock's own `btn-red`.
- Reader: **0**. Both controls are ghost. DESIGN.md §2: *proof-red never appears
  in the reading column of a report* — and here it appears nowhere on the
  viewport, which is stronger and is what the mock draws.

`ReportsModel` and `ReportReaderModel` each expose an `accentBudget` that
`DesignRuleTests` drives, so the claim is asserted rather than described.

## 5. States

`ReportsModel.State` is a closed enum, and `unloaded` is not `empty` — the
distinction `LedgerModel` documents: telling somebody they have no reports when
the truth is that the library has not been read says their research is gone.

| State | Rendered as |
|---|---|
| `unloaded` | the mock's three skeleton rows (`#loading`) |
| `empty` | the mock's dashed `.empty` block, one `Start research` |
| `loaded([Row])` | the rows |
| `unreadable(String)` | a `ShellNotice`, warning wash, stating what could not be read |

Offline is orthogonal and additive: when the status snapshot says `online ==
false`, the list heads with a notice that saved reports stay readable. It is
**not** a state, because a report on this device is readable either way.

**Offline is structural, not checked.** `ReportLibrary` imports no `URLSession`
and takes no host — the stance `ReportExport` takes and says so in its own doc
comment. There is no code path that could come to depend on reachability.

## 6. The reader

**Body.** `distilled.md` from the bundle, split on blank lines — the same source
the phone's `ReadableReport.cached` reads, so the two surfaces show one text. A
report whose bundle is absent renders a stated notice, never a blank column.

**Citations.** A paragraph is split into runs of text and `[n]` citation
markers, in `AppCore`, so the parse is unit-testable without a view.
`[` that does not close, `[abc]`, and `[]` are text — a marker is digits or it
is prose, and prose containing brackets must survive verbatim.

**Sources rail.** One row per `RegistrySource`: a two-digit `--info` numeral
(the same `citationNumeral` padding `sourceRegistry` uses), the label, and one
chip — `Live` on `--ok` when the URL resolved, otherwise the source's own kind,
falling back to `Not checked`. The rail's foot carries
`ReportExport.corroborationNote` **verbatim**, and the reader also carries
`ReportExport.liveCaveat`, because "Live" means the URL resolves and not that
the source supports the claim.

**Download .md.** `ReportExporter.markdown(for:)` returns
`ReportExport.bytes(of: .source, in: localReport)` and a filename derived from
`ReportExport.entryPath`. The save panel lives at the app boundary; the view
takes a closure, so the engine call is asserted in `swift test` and the panel is
not.

**Copy URL.** `StoredReport.url`, or a disabled control with the reason when D4
rejected it.

## 7. Acceptance

1. No row renders without both a title and a summary — `ReportsModel.hasBareRow`
   is the oracle, driven over every construction path including a report whose
   summary is empty on disk.
2. The reading column resolves to a 68-character measure of the **actually
   resolved** reading face, and the reader's paragraphs are set in
   `TypeRegister.reading`.
3. No filled proof-red anywhere in the reader; exactly one in the empty list;
   none in a populated list.
4. Every byte handed out passes through `ReportExport`, and a malformed slug
   throws rather than being sanitised into a path.
5. A report on device renders with no network type reachable from the library.
6. `~/.dossier/reports` is outside the run store — `RunStoreBoundary.touchesRunStore`
   is false for it, and `ReportLibrary` exposes no write.

## 8. What building it found

Three defects, none of them in this feature's own new code.

1. **The Mac's dark `--ink-faint` was still `#7C8085`** — the value the
   8 August dark repair replaced, and one of the two named causes of the 141
   failures the first dark render found. `apps/macos`'s `Palette` was the last
   holdout: DESIGN.md §2, `packages/design-tokens` and
   `DossierKit.WidgetPalette` have all carried `#8A8E94` since. On dark
   `--paper-shade` the stale value measures **4.29** and on `--paper-deep`
   **3.95**, so every faint line the Mac has drawn in dark — mono meta lines,
   ledger dates, the fleet's dimmed unreachable machine — has been failing AA.
   Fixed here, because these screens paint it. `PaletteFidelityTests` missed it
   by asserting transcription against DESIGN.md's *light* block and checking the
   dark scheme only for distinctness.

2. **`RunSpawnAcceptanceTests` carried a race**, and this branch is what exposed
   it: it cancelled the child after its *first* write and then asserted the
   4 KiB transcript ceiling had been reached — a postcondition it never waited
   for. The base branch is green over four full runs; this branch failed one run
   in four purely because 73 more tests changed the process's scheduling. It now
   waits for the truncation notice before cancelling, which is what the
   assertion always meant.

3. **DESIGN.md §2 quotes a stale number in prose.** `--ink-muted` inside the
   terminal block is given as 3.67; that is the inherited `#6E7278`, and §2's own
   repair moved the token to `#63676D`, which measures 3.12. Same conclusion —
   it fails, by a wider margin than stated. Recorded rather than edited: the
   design document is not this feature's surface.

Two further deviations from the mock, both stated rather than silently taken:

- **The row's date carries its year** where the mock's 64px column shows a bare
  `8 Aug`. Every date in the mock is the same year, so it does not say what a
  cross-year row looks like, and `8 Aug` on a report from last August is a real
  ambiguity rather than a tidier pixel.
- **The reader's eyebrow omits the mock's `Technical`.** Nothing in the merged
  report vocabulary carries an archetype.

## 9. Deferred children

1. **A reports wire.** Reading a report this Mac does not hold needs a body
   route; `apps/api` has none and `DOS-app-mcp-publish` owns closing that.
2. **`ReportPublisher`'s caller.** `DOS-run-host` is the process that will call
   it when a run lands. The writer ships here, tested.
3. **Annotation marks.** DESIGN.md §4 reserves the reading column's left margin
   for them and no mock draws one yet.
