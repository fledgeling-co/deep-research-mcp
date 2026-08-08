# plan-DOS-typefaces

**Spec:** `../specs/spec-DOS-typefaces.md` · **Tier:** Standard · **Branch:** `feature/DOS-typefaces`

Five slices, each independently green. The investigation is done and lives in the
spec §1; nothing below re-derives it.

---

## S1 — `packages/typefaces`: the vendored artifacts

Download from `google/fonts` at the pinned commit, verify each file's git blob
hash against the contents API, and place:

```
packages/typefaces/
  PROVENANCE.md
  README.md
  Package.swift
  Sources/DossierTypefaces/
    DossierTypefaces.swift
    Resources/Fonts/{BricolageGrotesque[opsz,wdth,wght],Newsreader[opsz,wght],
                     SpaceMono-Regular,SpaceMono-Bold}.ttf
    Resources/Licences/OFL-{BricolageGrotesque,Newsreader,SpaceMono}.txt
    Resources/upstream/{...}METADATA.pb, upstream_info.md
  Tests/DossierTypefacesTests/
```

`Newsreader-Italic` and `SpaceMono-Italic` are **not** vendored for native
(spec assumptions 3 and 4); the web build reads Newsreader Italic from
`Resources/Fonts` only if it is there, so the italic TTF *is* vendored — it is
the web's input — and the Swift resource list names the four faces the app
registers. Simpler: vendor all five TTFs in one place and let the Swift side
declare which four it registers, so the web has its input and the app bundle
does not carry a face nothing draws.

`.copy("Resources")` rather than `.process`: a `.ttf` has no processing rule and
`.process` would leave the layout to the toolchain, which is not a thing to
guess at when a test looks the files up by name.

**Green when:** the files are present, `PROVENANCE.md` lists a SHA-256 for each,
and `swift build --package-path packages/typefaces` succeeds.

## S2 — `DossierTypefaces`: registration, resolution, optical size

```swift
public enum BundledTypefaces {
    public static let families: [String]              // the three, in DESIGN.md §3 order
    public static func fontURLs() -> [URL]
    public static func licenceURLs() -> [URL]
    @discardableResult public static func register() -> RegistrationOutcome
    public static func isRegistered(_ family: String) -> Bool
    public static func ctFont(family:size:weightTrait:) -> CTFont?
    static let opticalSizeIsAutomatic: Set<String>    // measured; spec §1.2 T2/T3
}
```

`register()` is idempotent and returns which families became resolvable and
which failed with why — a registration that silently half-succeeds is how the
app ends up in SF Pro again with nothing to look at.

`ctFont` sets the `opsz` variation explicitly for families outside
`opticalSizeIsAutomatic`, clamped to the axis range read from the font, and
composes it with the weight trait (spec §1.2 T3 shows the two compose).

Tests (XCTest, so `swift test`'s real counts are greppable):

1. Every declared resource is present in `Bundle.module` and its SHA-256 matches
   `PROVENANCE.md`. (AC1)
2. Each vendored `OFL.txt` mentions "Reserved Font Name" exactly once and never
   in its first line. (AC2)
3. After `register()`, all three families resolve through CoreText, and a
   `FontResolver` over a `BundledTypefaces`-backed availability reports the brand
   face for all three registers. (AC3, AC4)
4. The three registers resolve to three *distinct* families — the rule DESIGN.md
   §3 states as "no serif in chrome; no grotesk in the reading column" made
   mechanical. (AC4)
5. Newsreader's resolved `opsz` follows the requested point size across the
   scale and clamps at the axis bounds. (AC5)
6. Bricolage's advance for `H` differs between two explicit optical sizes, and
   `ctFont` produces the optical size matching the point size rather than the
   pinned 14. (AC5)
7. Weight composes with optical size: three weights at one size give three
   different `wght` values, all at the same `opsz`.

**Green when:** `swift test --package-path packages/typefaces` reports
`Executed N tests` with 0 failures.

## S3 — native wiring

- `apps/macos/Package.swift`: append `.package(path: "../../packages/typefaces")`
  and add the product to `DossierUI`.
- `Theme.font(_:size:weight:)` routes through `BundledTypefaces.ctFont` and wraps
  the result with SwiftUI's `Font(CTFont)`; the existing `.custom(...)` line stays
  as the fallback for an unregistered family.
- `BundledFontAvailability` registers before answering.
- `AppMain/App.swift` and `apps/ios/Sources/App/App.swift` register at launch.
- `apps/ios/project.yml`: append the package and the dependency.
- Root `package.json`: `typefaces:test` added, `swift:gate` runs it first.

**Green when:** `pnpm macos:gate` reaches BUILD SUCCEEDED and `pnpm ios:gate`
passes; existing macOS test counts do not fall.

## S4 — web self-hosting

`apps/web/scripts/build-fonts.mjs`:

- pins Bricolage `wdth=100`, backfilling `gvar` for glyphs the instancer leaves
  out (fontTools 4.63 raises `KeyError` in the subsetter otherwise — found while
  measuring);
- subsets each face to `latin` and `latin-ext` by Google's canonical ranges,
  with combining marks U+0300–036F folded into latin-ext;
- ships Space Mono as one file per weight (splitting it saves 10 KB and doubles
  the file count);
- writes `apps/web/public/fonts/<face>-<subset>.<hash8>.woff2`;
- emits `apps/web/lib/fonts.generated.ts` — the `@font-face` CSS plus the
  manifest — used by both the root layout and the report document.

Then: replace `FONTS` in `document.tsx` with the generated CSS in the existing
inline `<style>`, preload the two faces the report's first screen needs, drop
both Google hosts from all three CSPs, add the immutable cache header for
`/fonts/*`, and import the CSS into the app chrome.

Tests: no Google Fonts host anywhere in `apps/web`; every CSP names
`font-src 'self'`; every `url()` in the generated CSS resolves to a real file
whose first four bytes are `wOF2`; no unreferenced file in `public/fonts`.
(AC6, AC7)

**Green when:** `pnpm gate --force` is green and the web suite's count rises.

## S5 — ledger and docs

`LEDGER.md` row gains its spec and plan links and moves to In review. A deferred
child is recorded for the native reading register's italic. `README.md` in
`packages/typefaces` says what may and may not be done with the files.

---

## Risks

**A test that registers a process-scoped font changes the test process.** Fonts
registered `.process` persist for the life of the process and XCTest runs suites
in one. `register()` is idempotent and the tests assert post-conditions rather
than transitions, so ordering between suites cannot change a result.

**A machine with the families already installed would pass AC3 for the wrong
reason.** The availability test therefore asserts against the *bundle's own*
registration outcome and the resolved font's URL, not merely that the family
name appears in a system list.

**`pnpm gate` does not run tests.** The drift and CDN assertions are vitest
tests, which `gate:all` runs and the merge checklist uses; the plain `gate`
would pass over them, which is worth stating because it is the shape of gap this
repo has already paid for twice.
