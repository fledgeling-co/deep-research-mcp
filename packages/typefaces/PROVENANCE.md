# PROVENANCE — the three typefaces

What was obtained, from where, what was checked, and on what date. The brief for
this work (`docs/features-to-triage/DOS-typefaces.md`) asked that the licence be
*"checked rather than assumed"*; this file is that record, and
`Tests/DossierTypefacesTests/ProvenanceTests.swift` re-runs the mechanical half
of it on every `swift test`, so a file swapped or a licence refreshed without
re-checking fails the gate rather than passing quietly.

**Checked on: 9 August 2026.**

## Source

Every file was downloaded from `https://github.com/google/fonts`, pinned at
commit **`2d85e20401920891efb7cd6272d6339685df2820`** (committed 7 August 2026),
from the `ofl/<family>/` directory of each family.

`google/fonts` is the canonical distribution point rather than each designer's
own repository because it is the only place that carries the licence, the
metadata and the built binary as one reviewed set. The designers' upstreams are
named in the table below and in each family's vendored `upstream_info.md`.

Each downloaded file's **git blob hash** was compared against the hash the GitHub
contents API reports for that path at that commit. They match, so these bytes are
provably the bytes that repository serves — not a re-export, not a re-compression
and not a mirror.

## Licence: SIL Open Font License 1.1, on all three

| Family | Designer | Copyright statement, verbatim from `OFL.txt` line 1 | Upstream |
|---|---|---|---|
| Bricolage Grotesque | Mathieu Triay | Copyright 2022 The Bricolage Grotesque Project Authors | `github.com/ateliertriay/bricolage` |
| Newsreader | Production Type | Copyright 2020 The Newsreader Project Authors | `github.com/productiontype/Newsreader` |
| Space Mono | Colophon Foundry | Copyright 2016 The Space Mono Project Authors | `github.com/googlefonts/spacemono` |

### No Reserved Font Name is declared on any of the three

OFL 1.1 defines a Reserved Font Name as any name specified as such **after the
copyright statement**. In all three `OFL.txt` files the phrase "Reserved Font
Name" occurs exactly once — inside that definition, in the licence boilerplate —
and never in a copyright line. The same holds for `name` ID 0 in every vendored
binary.

That is checked mechanically, and it is load-bearing rather than decorative:

- **OFL §3** restricts the use of a Reserved Font Name in a *Modified Version*.
  With none declared, the clause has nothing to bind. The web build in
  `apps/web/scripts/build-fonts.mjs` subsets these fonts and pins an axis, which
  makes its output a Modified Version — and it may therefore keep the original
  family names. Had any family declared an RFN, those files would have needed
  renaming, and `design/DESIGN.md`'s `--sans` / `--mono` / `--reading` stacks
  would have had to name something other than the real families.
- **OFL §2** requires the licence to travel with the Font Software in both
  original and modified form. The three `OFL.txt` files therefore sit in
  `Resources/Licences/` *inside the resource bundle*, so they ship in the macOS
  and iOS app binaries, not only in this repository.
- **OFL §1** permits bundling and redistribution, with the one prohibition being
  sale of the fonts by themselves. Bundling inside a macOS app and inside an iOS
  app binary are both ordinary redistribution under that clause. The brief asked
  for the two to be checked separately; they were, and the answer is the same.
- **OFL §5** terminates the licence if any condition is not met. The conditions
  that apply to us are §2's "licence travels with the font" and §3's RFN rule,
  both addressed above.

Nothing here is legal advice; it is a record of what the licence text says and
what was done about it.

### How to re-run the check

```bash
cd packages/typefaces/Sources/DossierTypefaces/Resources/Licences
for f in OFL-*.txt; do
  printf '%-32s occurrences=%s  in-copyright-line=%s\n' "$f" \
    "$(grep -c 'Reserved Font Name' "$f")" \
    "$(head -1 "$f" | grep -c 'Reserved Font Name')"
done
```

Expected: `occurrences=1  in-copyright-line=0` for each. `ProvenanceTests`
asserts exactly this against the bundled copies.

## Vendored files

SHA-256 of the file as committed; git blob hash for comparison against the
GitHub contents API.

| Path under `Sources/DossierTypefaces/` | Bytes | SHA-256 | git blob |
|---|---:|---|---|
| `Resources/Fonts/BricolageGrotesque[opsz,wdth,wght].ttf` | 408,496 | `413e7357809ddd12fd80a96a8a396de0e401638d4acd3cb3e37532f0472ac682` | `9a4ca271ff84` |
| `WebOnly/Newsreader-Italic[opsz,wght].ttf` | 495,684 | `796668611f80b64d5adf182fde3b6f29ed83b4e7cbec7b96937e84ac01364792` | `d25879656a60` |
| `Resources/Fonts/Newsreader[opsz,wght].ttf` | 451,664 | `8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1` | `ad4a9a8c44ec` |
| `Resources/Fonts/SpaceMono-Bold.ttf` | 98,232 | `405e73d41afb7e5906efce206a326af5c956f38e255f35421c260e861e599c59` | `2c4f2682f915` |
| `Resources/Fonts/SpaceMono-Regular.ttf` | 99,356 | `95837e182baeeada83368f7748db28357f0a1b75c6b84ff7065b5edf933c8e18` | `1cfa3653dc8d` |
| `Resources/Licences/OFL-BricolageGrotesque.txt` | 4,403 | `4b5a7d8f37f5602621c8a8d7358a6a2e71317e6c231c661e15aef0275d3e07ba` | `a397658a5c4a` |
| `Resources/Licences/OFL-Newsreader.txt` | 4,394 | `fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8` | `d2d4f407109e` |
| `Resources/Licences/OFL-SpaceMono.txt` | 4,392 | `8e4ee42b2553e1e01504e61cb0d46d148cd8c9e5eacaa3622a7df2d4f2955b9f` | `a72b0a7845be` |
| `Resources/Upstream/bricolagegrotesque-METADATA.pb` | 1,211 | `b15e69738219507699f04337a3d6e8f2a22cfac5a81d0a6106c343355cca456c` | `01df1af60a92` |
| `Resources/Upstream/bricolagegrotesque-upstream_info.md` | 2,877 | `8fd10ae5aa654666600c6b95c5468d030cace80f0581c98119787be254b77c31` | `ef654acb4a44` |
| `Resources/Upstream/newsreader-METADATA.pb` | 7,076 | `dc0bcb264c09d663c9a4f559e4f5392fd7d9f62139ad9cbba39253ec43aa315b` | `4b527fcbf675` |
| `Resources/Upstream/newsreader-upstream_info.md` | 3,009 | `bc239b71124c62f285e6f8e76ca0229f22ed1a7ff8b95376d06ee1fa8980055f` | `b9549af2bd53` |
| `Resources/Upstream/spacemono-METADATA.pb` | 1,951 | `5dadfea714098a304264ff8c2e8420d04a457a62caf3685ad01c9abdb7fddb45` | `6360fea33141` |
| `Resources/Upstream/spacemono-upstream_info.md` | 901 | `4fbc1f24f5e2cb4a0f8f0c60382bd3bb82d728bb34da8ce98f4b311fb785ed00` | `6544943c3fd7` |

The binaries are **unmodified**. Nothing was subset, instanced, renamed or
re-hinted on the way in, which keeps the app bundles Original Versions under the
OFL rather than Modified Versions. That was a choice made possible by
measurement, not a default — see below.

## What is registered, and what is only an input

`DossierTypefaces` registers **four** faces with CoreText:

- `BricolageGrotesque[opsz,wdth,wght].ttf` — chrome
- `Newsreader[opsz,wght].ttf` — the reading register
- `SpaceMono-Regular.ttf`, `SpaceMono-Bold.ttf` — every number

`Newsreader-Italic[opsz,wght].ttf` is vendored at
`Sources/DossierTypefaces/WebOnly/` and is **excluded from the target's
resources**, so it is not in the app bundle at all. It is the web build's input:
the published report page renders markdown, markdown emits `<em>`, and a
`unicode-range`d web face costs nothing until a page uses it.

Excluded rather than merely unregistered, because those are not the same thing.
`.copy("Resources")` copies the *directory* — a file left there ships inside
every macOS and iOS binary whether or not any code asks for it, and 484 KB with
no call site is payload for nothing. `RegistrationTests` asserts both halves:
the file is vendored, and the shipped `Fonts` directory contains exactly the four
faces we register.

When the first native reading view lands, move the file into `Resources/Fonts/`
and add it to `registeredFontFileNames`.

Space Mono's italic and its bold-italic are not vendored at all: no mock, on any
surface, sets the mono voice in italic.

## Why variable fonts rather than static instances

`design/DESIGN.md` §3 runs a 12→44 scale and relies on optical sizing. Measured
on macOS 26 with CoreText, on these exact files:

- **Newsreader tracks `opsz` automatically.** Asked for at 13.5pt it resolves
  `opsz=13.5`; at 44pt, `opsz=44`; outside 6–72 it clamps to the axis bounds.
- **Bricolage does not.** It pins `opsz=14` at every point size — the coordinate
  of its named text instances — so a 44px headline would otherwise render at the
  optical size of a 14pt label. Setting the variation explicitly works, and the
  axis does real work: at 100pt the `H` advance is 70.33 units at `opsz=12` and
  62.10 at `opsz=96`.

Static instances would discard that entirely, for a similar total size across
the weights DESIGN.md uses. `BundledTypefaces.ctFont` is where the explicit
optical size is applied, and `OpticalSizingTests` is where both behaviours are
held in place.

## Why the family names work without renaming

Bricolage's legacy family name (`name` ID 1) is `Bricolage Grotesque 96pt
ExtraBold` and Newsreader's is `Newsreader 16pt` — each is the *default
instance's* name rather than the family's. Registering them anyway makes
`Bricolage Grotesque`, `Newsreader` and `Space Mono` all resolve through
`CTFontManagerCopyAvailableFontFamilyNames` and
`NSFontManager.availableFontFamilies`, because CoreText reads the typographic
family from `name` ID 16.

This is the reason the binaries ship unmodified, and it is asserted by
`RegistrationTests` rather than trusted: if a future upstream drops `name` ID 16,
the gate says so instead of the app quietly rendering in SF Pro.
