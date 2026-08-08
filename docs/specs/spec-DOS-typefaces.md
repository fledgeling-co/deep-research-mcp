# spec-DOS-typefaces — the three faces, obtained, licensed and bundled

**Brief:** `../features-to-triage/DOS-typefaces.md`
**Surface:** macos · ios · web
**Status:** In progress
**Triaged:** 9 August 2026

`design/DESIGN.md` §10 instructs bundling Bricolage Grotesque, Space Mono and
Newsreader in the app targets. The repo contains no font binaries, so the
instruction cannot be carried out, and every native surface renders in SF Pro
while the mocks — which load from Google Fonts — hide it. `DOS-reports`
separately flagged that same CDN as a third-party runtime dependency on the one
page in the product with a deny-by-default CSP.

This item obtains the three families, settles their licensing for the ways this
product ships them, vendors them with provenance, and wires them into all three
surfaces.

---

## 1. What was verified, and how

Everything in this section was measured on **9 August 2026**, not assumed. The
brief's central instruction is *"the licence is checked rather than assumed —
record what was verified and on what date"*, and the technical half turned out to
need the same treatment: two of the four runtime behaviours this feature depends
on are not what the obvious reading of the font files predicts.

### 1.1 Licence — SIL OFL 1.1, and no Reserved Font Name on any of the three

Source of record: `github.com/google/fonts`, pinned at commit
`2d85e20401920891efb7cd6272d6339685df2820` (7 August 2026). Every downloaded
file's git blob hash was compared against the hash the GitHub contents API
reports for that path, so the vendored bytes are provably the bytes that
repository serves. Hashes are recorded per file in
`packages/typefaces/PROVENANCE.md`.

| Family | Copyright statement | Licence |
|---|---|---|
| Bricolage Grotesque | Copyright 2022 The Bricolage Grotesque Project Authors (`github.com/ateliertriay/bricolage`) | SIL OFL 1.1 |
| Space Mono | Copyright 2016 The Space Mono Project Authors (`github.com/googlefonts/spacemono`) | SIL OFL 1.1 |
| Newsreader | Copyright 2020 The Newsreader Project Authors (`github.com/productiontype/Newsreader`) | SIL OFL 1.1 |

**None of the three declares a Reserved Font Name.** OFL 1.1's definitions
section defines an RFN as any name specified as such *after* the copyright
statement; in all three `OFL.txt` files the phrase occurs exactly once, in that
definition, and never in a copyright line. The same holds for `name` ID 0 inside
every font binary.

That is the finding this feature turns on, so it is worth stating what it buys:

- OFL §3 restricts the use of a Reserved Font Name in a **Modified Version**.
  With no RFN declared, that clause has nothing to bind, so the web's subset and
  axis-pinned builds — which *are* Modified Versions — may keep the original
  family names. Had any of the three declared one, the web files would have had
  to be renamed and DESIGN.md's `--sans` / `--mono` / `--reading` stacks would
  have had to name something other than the real families.
- OFL §2 requires the licence to travel with the Font Software in both original
  and modified form. The licence files are therefore vendored beside the
  binaries **and** copied into the app bundle's resources, not only into the
  repo.
- OFL §1 permits bundling and redistribution; the only prohibition is selling
  the fonts by themselves. Bundling inside a macOS app and inside an iOS app
  binary are both ordinary redistribution under that clause and neither is a
  special case. The brief asked for each to be checked separately; they were,
  and the answer is the same for both.

The check is mechanical and re-runnable: `grep -c "Reserved Font Name"` on each
`OFL.txt` returns 1, and `head -1` on each contains no such phrase. A test
asserts both, so a future licence refresh that introduces an RFN fails the gate
rather than silently invalidating the naming above.

### 1.2 Runtime — two behaviours that are not what the files predict

Measured with CoreText on macOS 26 against the upstream binaries.

**T1. CoreText exposes the typographic family name, so nothing needs renaming.**
Bricolage's legacy family (`name` ID 1) is `Bricolage Grotesque 96pt ExtraBold`
and Newsreader's is `Newsreader 16pt` — the default instance's name, not the
family's. Registering the files anyway makes `Bricolage Grotesque`,
`Newsreader` and `Space Mono` all resolve through
`CTFontManagerCopyAvailableFontFamilyNames` and
`NSFontManager.availableFontFamilies`, because CoreText reads `name` ID 16.
Consequence: **native ships the upstream bytes unmodified**, and
`AppCore.FontResolver` — which already asks for exactly those three strings —
needs no change.

**T2. Newsreader tracks `opsz` automatically.** Asked for at 13.5pt it resolves
`opsz=13.5`; at 44pt, `opsz=44`; at 6pt and 72pt it clamps to its axis bounds.
Optical sizing in the reading register is free.

**T3. Bricolage does not.** It pins `opsz=14` at *every* point size — the
coordinate of its named text instances — so a 44px headline would render at the
optical size of a 14pt label. The axis is live and does real work: at 100pt the
`H` advance is 70.33 units at `opsz=12` and 62.10 at `opsz=96`. Setting the
variation explicitly on the descriptor works and composes with weight. So the
chrome face needs its optical size set by us, and DESIGN.md's reliance on `opsz`
(§3's 12→44 scale, headlines at 32+) is only honoured if we do it.

**T4. Weight resolves through the standard trait path** for all three. Bricolage
and Newsreader map a weight trait onto `wght` 400/500/600/700 as expected. Space
Mono has only Regular and Bold, so any request at or above medium resolves Bold
— which is what DESIGN.md asks of the mono voice anyway (it names 400 and 700
and nothing between).

### 1.3 Web — what the CDN costs and what a subset saves

The published report page carries `default-src 'none'` and names
`https://fonts.googleapis.com` in `style-src` and `https://fonts.gstatic.com` in
`font-src`. That is three costs at once: every reader's IP reaches Google, the
page's identity depends on a host we do not control, and the strictest CSP in
the product is two entries wider than it needs to be.

Measured woff2 sizes (fontTools 4.63, brotli):

| Build | woff2 |
|---|---|
| Bricolage, all three axes, full coverage | 203,512 B |
| Bricolage, `wdth` pinned to 100 | 120,120 B |
| Bricolage, `wdth` pinned, latin only | 90,260 B |
| Newsreader, full coverage | 211,892 B |
| Newsreader, latin only | 137,576 B |
| Space Mono Regular, full coverage | 32,392 B |
| Space Mono Regular, latin only | 19,564 B |

Pinning Bricolage's `wdth` axis removes 41% of the file and costs nothing —
DESIGN.md never varies width. Splitting latin from latin-ext is worth roughly a
quarter of the remaining bytes on a page whose text is plain English, and costs
nothing on a page that needs the extended range, because a browser fetches a
`unicode-range` subset only when it renders a character in it.

---

## 2. What is built

### 2.1 `packages/typefaces` — the vendor location and the Swift package

One directory holding the licensed artifacts, their provenance, and the Swift
package that puts them in front of CoreText. It is a Swift package with no
`package.json`, exactly as `packages/dossier-kit` is, so turbo does not see it
and `swift:gate` does.

- `Sources/DossierTypefaces/Resources/Fonts/*.ttf` — the upstream bytes,
  unmodified (T1).
- `Sources/DossierTypefaces/Resources/Licences/*.txt` — the three `OFL.txt`
  files, inside the resource bundle so they ship in the app (OFL §2).
- `PROVENANCE.md` — family, upstream repo, pinned commit, SHA-256 and git blob
  hash per file, what was checked, and on what date.
- `DossierTypefaces.swift` — registration and font construction.

**Registration is programmatic**, via `CTFontManagerRegisterFontsForURL` in
`.process` scope over the bundle's font URLs. Not `ATSApplicationFontsPath` and
not `UIAppFonts`: SPM puts resources in a nested bundle that neither Info.plist
key can address, and programmatic registration is what makes the brief's
"asserted by a test rather than by looking at a screenshot" possible at all.

`BundledTypefaces.ctFont(family:size:weight:)` applies the optical size
explicitly for the families CoreText does not track (T3) and leaves the others
alone (T2). Which families need it is a stated constant with the measurement
behind it in a comment, not a runtime probe.

### 2.2 Native wiring

- `apps/macos/Package.swift` gains the package as a second `.package(path:)` and
  `DossierUI` depends on it.
- `apps/macos/Sources/DossierUI/Tokens/Theme.swift`: `Theme.font(_:size:weight:)`
  builds through `BundledTypefaces` so Bricolage gets its optical size, falling
  back to today's `.custom(family, size:)` when the family is unavailable.
  `BundledFontAvailability` registers before it answers, so the first query
  cannot race the registration.
- `apps/macos/Sources/AppMain/App.swift` registers at launch.
- `apps/ios/project.yml` gains the package; `apps/ios/Sources/App/App.swift`
  registers at launch.
- `apps/macos/scripts/gate.sh` and the root `swift:gate` run the new tests.

### 2.3 Web self-hosting

- `apps/web/scripts/build-fonts.mjs` reads the vendored TTFs, pins Bricolage's
  `wdth`, subsets to latin and latin-ext by Google's canonical unicode-ranges,
  writes content-hashed woff2 into `apps/web/public/fonts/`, and emits
  `apps/web/lib/fonts.generated.ts` carrying the `@font-face` CSS and the file
  manifest.
- One generated module feeds both surfaces: the app chrome (root layout) and the
  published report page (which is a hand-rendered HTML string and cannot use a
  bundler-resolved URL). They cannot drift because there is one source.
- Every `fonts.googleapis.com` / `fonts.gstatic.com` reference leaves
  `apps/web`; the three CSPs become `style-src 'unsafe-inline'` and
  `font-src 'self'`.
- `/fonts/*` is served immutable; the filenames carry a content hash, so that is
  safe.

---

## 3. Acceptance criteria

| # | Criterion | How it is checked |
|---|---|---|
| AC1 | The three families exist in the repo with their licence files | `PROVENANCE.md` + a test asserting every declared file is present and its SHA-256 matches |
| AC2 | The licence is checked rather than assumed, and recorded with a date | A test re-runs the RFN check against the vendored `OFL.txt` files |
| AC3 | A native target renders the correct face with system fonts unavailable to it | A test registers from the bundle and asserts all three families resolve, and that `FontResolver` reports the brand face for all three registers |
| AC4 | Mono renders numbers, reading renders serif, chrome renders grotesk | A test asserts the register→family map resolves to the three distinct real families after registration |
| AC5 | Optical sizing works where DESIGN.md relies on it | A test asserts Newsreader's resolved `opsz` follows the point size, and that Bricolage's explicit optical size changes glyph advances |
| AC6 | Web uses self-hosted files, not the Google Fonts CDN | A test asserts no Google Fonts host appears anywhere in `apps/web`, and that each CSP names `font-src 'self'` |
| AC7 | The generated CSS and the shipped files agree | A test asserts every `url()` in the generated CSS resolves to a file in `public/fonts` that begins with the woff2 signature, and that nothing in `public/fonts` is unreferenced |

## 4. Assumptions

1. **The upstream bytes ship unmodified on native.** T1 removed the only reason
   to modify them. This keeps the OFL question trivial for the app binaries: they
   are Original Versions, not Modified Versions.
2. **Variable, not static instances, on native.** DESIGN.md relies on `opsz` and
   §1.2 shows the axis is live at runtime, which static instances would discard.
   The cost is ~1.0 MB in the app bundle; six static instances would be a similar
   size and would lose optical sizing entirely. This answers the brief's first
   open question.
3. **Italic ships on web only.** `<em>` demonstrably renders on the published
   report page — the markdown renderer emits it — so Newsreader Italic is a real
   requirement there, and a `unicode-range`d face costs nothing until a page uses
   it. No native surface renders report prose today, so bundling a 484 KB italic
   with no call site would be payload for nothing. Deferred, with the trigger
   named: the first native reading view.
4. **Space Mono Italic ships nowhere.** No surface, in any mock, sets mono in
   italic.
5. **The marketing site is out of scope.** The brief's second open question asks
   whether it should share the set; it lives in a different repo
   (`~/Dev/dossier-website`) and this fleet does not touch it. What this item
   produces is directly reusable there, and the answer is recorded rather than
   taken.
6. **The mocks keep loading from Google Fonts.** They are design-time artifacts
   opened by developers from a local http server, not a reader-facing surface,
   and `design/mocks/html/` is being edited by a live sibling branch. Removing a
   developer-only CDN call would mean a third copy of the binaries in the repo.
   Recorded, not silently skipped.
7. **`design/DESIGN.md` is not edited.** Its §10 instruction is correct as
   written; this item carries it out. The design contract is orchestrator-owned.

---

## 5. What shipped, and the evidence

### 5.1 The bundles

| Surface | Payload | Faces |
|---|---|---|
| macOS / iOS app | 1,057,748 B of TTF in the resource bundle | Bricolage variable (all 3 axes), Newsreader variable, Space Mono 400 + 700 |
| Web, committed | 655,596 B across 8 content-hashed woff2 | the same three, plus Newsreader Italic, split latin / latin-ext |
| Web, per page | ~251 KB for a plain-English report | Bricolage latin 90 KB + Newsreader latin 134 KB + Space Mono 400 29 KB |

The italic (151 KB latin) is fetched only when a page actually renders `<em>`;
`latin-ext` only when a page renders a character in that range. A `@font-face`
with a `unicode-range` is not downloaded until something needs it, which is why
splitting the two big variable faces was worth two extra files each and Space
Mono — where the split saves 10 KB — was left whole.

**What was dropped, and what it costs.** The web subsets keep `latin` and
`latin-ext` (with combining marks U+0300–036F folded into the latter) and drop
nothing else, because these three families carry nothing else: their full
coverage is 527–624 codepoints and every one of them falls inside those two
ranges. There is no Greek, Cyrillic or Vietnamese in the upstream files to lose.
The one real reduction is Bricolage's `wdth` axis, pinned to 100 — 41% of that
file — and DESIGN.md never varies width. A report quoting a script none of these
families covers falls back to the reader's system serif or sans, exactly as it
did when the fonts came from Google.

### 5.2 Rendered, not assumed

`apps/web/scripts/verify-fonts-render.mjs` serves `public/fonts` over a real
HTTP origin and loads the generated CSS in Chromium. Run 9 August 2026:

```
--- files fetched over HTTP ---
  200  bricolage-grotesque-latin.2125245c.woff2      200  newsreader-latin.ca9190c3.woff2
  200  bricolage-grotesque-latin-ext.e4133c8a.woff2  200  newsreader-latin-ext.4ce1e766.woff2
  200  newsreader-italic-latin.d6cae701.woff2        200  newsreader-italic-latin-ext.6128d9b6.woff2
  200  space-mono-400-full.570b62f5.woff2            200  space-mono-700-full.0c4045c0.woff2

--- FontFace status (an unparseable woff2 reports "error") ---
  all 8 loaded

--- canvas measureText, "Handgloves 123" at 64px ---
  CONTROL (absent family)  417.72
  Bricolage Grotesque      433.28   RENDERED     Space Mono      548.35   RENDERED
  Newsreader               461.05   RENDERED     Space Mono 700  548.35   RENDERED
  Newsreader italic        429.79   RENDERED     Newsreader 700  500.34   RENDERED

--- optical sizing: advance per em at 12px vs 96px ---
  Bricolage Grotesque      7.2467 vs 6.4767   opsz ACTIVE
  Newsreader               7.4965 vs 7.3045   opsz ACTIVE
```

The filenames above will not reproduce. `build-fonts.mjs` is not deterministic:
fontTools stamps `head.modified` with the current time, so the same input yields
different bytes, a different hash and a different filename on every run. That is
why the drift test asserts invariants rather than comparing bytes — a byte-drift
gate would fail on a second run of an unchanged repository.

Three things worth reading carefully.

**`document.fonts.check()` was the obvious oracle and it is not one.** It returns
`true` for `'DossierNoSuchFace'`, because the fallback that family would use is
loaded. It cannot fail on the thing it is asked about, which is the same shape as
the contrast filter that hid a genuine 3.95:1 failure through two sweeps in this
repo. The check that decides here is glyph advances against a deliberately-absent
family, which can fail and is shown failing.

**Space Mono's two weights measure identically.** That is not a fallback: it is a
monospaced family, where every glyph in every weight has the same advance by
definition. Both files fetched, both `FontFace` entries report `loaded`.

**Optical sizing is active on the web for both variable faces**, including
Bricolage — CSS's `font-optical-sizing: auto` does what CoreText declines to do,
so only the native path needed the explicit variation.

### 5.3 Gates

| Gate | Result |
|---|---|
| `turbo run lint typecheck build test --force` | 23/23 successful, 0 cached |
| web unit | 207 tests (was 193) |
| `swift test --package-path packages/typefaces` | 21 tests, 0 failures |
| macOS `swift test` | 384 tests, 0 failures (was 380) |
| macOS `xcodebuild` | BUILD SUCCEEDED |
| iOS `xcodebuild test` | 9 tests, 0 failures (was 6) |

### 5.4 Deferred, with the trigger named

1. **Newsreader Italic on native.** Vendored at
   `packages/typefaces/Sources/DossierTypefaces/WebOnly/` and excluded from the
   Swift target's resources, so it is not in the app binary at all — merely not
   registering it would still have shipped 484 KB, because `.copy("Resources")`
   copies the directory. Trigger: the first native surface that renders report
   prose. The change is to move the file into `Resources/Fonts/` and add it to
   `BundledTypefaces.registeredFontFileNames`; `RegistrationTests` asserts the
   shipped `Fonts` directory holds exactly the four registered faces, so the
   choice cannot decay into an oversight.
2. **Widget extensions still draw with the system font.**
   `packages/dossier-kit`'s `PaperWidgetView` is shared by the Mac's and the
   phone's widget extensions, and that package is deliberately dependency-free.
   Wiring the faces in would give a separate process with a hard memory budget a
   megabyte of variable fonts, and it changes `DOS-widgets`' surface, whose mocks
   would need re-checking. Left alone; the stale comment in that file that said
   the repo has no font binaries is corrected.
3. **The mocks still load from Google Fonts.** Assumption 6. They are opened by
   developers from a local http server, `design/mocks/html/` was being edited by
   a live sibling branch, and removing a developer-only CDN call would mean a
   third copy of the binaries in the repo.
4. **The marketing site.** The brief's second open question. It is a different
   repository (`~/Dev/dossier-website`) and out of this fleet's scope. What
   `packages/typefaces` produces is directly reusable there — same licences, same
   provenance record, same generator.
