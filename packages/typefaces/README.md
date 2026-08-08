# `packages/typefaces` — the three faces

Bricolage Grotesque, Space Mono and Newsreader: the typefaces `design/DESIGN.md`
§3 assigns strict, non-interchangeable roles to, bundled so a native target
renders them rather than falling back to SF Pro.

| Register | Family | Role, per DESIGN.md §3 |
|---|---|---|
| chrome | Bricolage Grotesque | labels, buttons, titles, section names |
| numeric | Space Mono | every number: costs, balances, budgets, token counts, durations, run ids, timestamps, model names, citation counts, pairing codes |
| reading | Newsreader | report prose, at a 68ch measure |

*"No serif in chrome; no grotesk in the reading column"* is the rule those roles
exist to enforce. Falling back to system faces collapses the two registers into
one and the apps stop looking like the product.

## Licensing, in one paragraph

All three are SIL Open Font License 1.1 and **none declares a Reserved Font
Name**, which is checked mechanically rather than assumed — see `PROVENANCE.md`
for what was verified, from which commit, and on what date, and
`Tests/DossierTypefacesTests/ProvenanceTests.swift` for the check that re-runs on
every `swift test`.

What that means in practice:

- **You may bundle these in the apps.** OFL §1. Both the macOS app and the iOS
  binary are ordinary redistribution.
- **The licence must travel with the fonts.** OFL §2. It does: the three
  `OFL.txt` files are in the resource bundle, so they ship inside the app.
- **You may subset and modify them, and keep the names.** OFL §3 only restricts
  Reserved Font Names, and none is declared. `apps/web/scripts/build-fonts.mjs`
  relies on this.
- **You may not sell the fonts on their own.** OFL §1. Nothing here does.

## What is where

```
PROVENANCE.md                              what was obtained, checked and when
Sources/DossierTypefaces/
  DossierTypefaces.swift                   registration, resolution, optical size
  Resources/Fonts/*.ttf                    the upstream bytes, unmodified
  Resources/Licences/OFL-*.txt             ships inside the app (OFL §2)
  Resources/Upstream/*                     each family's METADATA.pb and upstream_info.md
Tests/DossierTypefacesTests/               provenance, registration, optical sizing
```

No `package.json`, exactly as `packages/dossier-kit` has none: a Swift directory
is invisible to pnpm and turbo, and `pnpm swift:gate` is what runs these tests.

## Using it from a native target

```swift
import DossierTypefaces

BundledTypefaces.register()                                   // once, at launch
let font = BundledTypefaces.ctFont(family: "Bricolage Grotesque", size: 44, weightTrait: 0.3)
```

`register()` is idempotent and returns a ledger — which families came up, which
files failed and why — rather than a `Bool`, because a registration that
half-succeeds leaves one register in SF Pro and the rest correct, which is the
state hardest to notice.

`ctFont` returns `nil` for a family it cannot resolve rather than a substituted
face, so the caller can fall back deliberately. On macOS,
`apps/macos/.../Tokens/Theme.swift` wraps the result with SwiftUI's
`Font(CTFont)`.

## Two things that will surprise you

**The legacy family names are wrong, and it does not matter.** Bricolage's
`name` ID 1 is `Bricolage Grotesque 96pt ExtraBold`; Newsreader's is
`Newsreader 16pt`. Each is the *default instance's* name rather than the
family's. CoreText reads the typographic family from `name` ID 16 and exposes
`Bricolage Grotesque` and `Newsreader`, which is why these files ship unmodified.
`RegistrationTests` holds that down.

**Newsreader tracks its optical size and Bricolage does not.** Ask CoreText for
Newsreader at 44pt and it gives you `opsz=44`. Ask for Bricolage at 44pt and it
gives you `opsz=14` — the coordinate of its named text instances — so a headline
would render at the proportions of a label. `ctFont` sets the variation
explicitly for the families in `manualOpticalSizing`. `OpticalSizingTests` is the
probe that keeps that list honest, including a test that fails if Bricolage ever
starts tracking on its own.

## Changing the fonts

1. Re-download from `google/fonts` at a named commit.
2. Re-run the RFN check in `PROVENANCE.md` and record the date.
3. Update the hash table in `PROVENANCE.md` — the tests read it, so a stale table
   fails the gate.
4. Re-run `pnpm swift:gate` and `node apps/web/scripts/build-fonts.mjs`, then
   commit the regenerated web files.
