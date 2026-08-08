# Plan — DOS-macos-shell

**Spec:** `docs/specs/spec-DOS-macos-shell.md` · **Plan size: Standard**
**Branch:** `feature/DOS-macos-shell` · **Worktree:** `.worktrees/DOS-macos-shell`
**Integration branch:** `ai/monorepo-and-design-contract`

## Intent

Build the macOS shell both other Dossier surfaces render into: a Dock app with a
real `NavigationSplitView` window and standard menus, a fully functional
`MenuBarExtra` panel, and a keep-running-when-closed setting — plus the read-only
file contract that makes it impossible for the UI to damage a live run. Content
belongs to nine sibling features; this delivers the room and the state layer.

## Grounding — what exists today

| Path | State | Role in this plan |
|---|---|---|
| `apps/macos/Package.swift` | exists, tools 5.9, one `AppCore` library + one test target | Gains `DossierUI`; `AppCore` gains resources |
| `apps/macos/Sources/AppCore/AppCore.swift` | 4 lines, a `greeting` constant | Replaced by the real modules; the greeting test is superseded |
| `apps/macos/Sources/AppMain/App.swift` | 52 lines, generic `WindowGroup` + `NavigationSplitView` scaffold with Home/Library/Settings | Rewritten to the real scenes; the split-view shape is kept |
| `apps/macos/project.yml` | XcodeGen spec, deployment target 14.0, `LSUIElement` commented out | Gains the `DossierUI` product dependency, the asset catalog setting, and a comment recording why `LSUIElement` stays off |
| `apps/macos/Dossier.xcodeproj` | **tracked in git**, contradicting `project.yml`'s own header | Untracked here (R11) |
| `apps/macos/scripts/build.sh` | `xcodegen generate` + unsigned `xcodebuild` | The model for a new `gate.sh` |
| `apps/macos/Tests/AppCoreTests/AppCoreTests.swift` | one greeting assertion | Replaced by the real suites |
| `design/icon/icon-template-{16,18,32,36}.png` | exist | Menu bar template image (R5) |
| `design/icon/icon-{16,32,64,128,256,512,1024}.png` | exist | App icon catalog (R1) |
| `.gitignore` | no `*.xcodeproj` rule | Gains one |
| `package.json` | has `gate`, `mcp:gate` | Gains `macos:gate` (R12) |

Verified baselines on this branch before any change: `pnpm gate` → 13/13 tasks
successful; `swift build` → complete; `swift test` → 1 test, 0 failures.

**Toolchain measured:** Xcode 26.6, Swift 6.3.3, macOS SDK 26.5, `xcodegen`
present at `/opt/homebrew/bin/xcodegen`. Deployment target macOS 14.0, so
`MenuBarExtra` (13.0+) and `.menuBarExtraStyle(.window)` are both available.

**Rendered-appearance claims:** every statement below about how the shell *looks*
is **ASSUMED from the mock's source** — `design/mocks/html/dossier-macos-mock.html`
and `dossier-widgets-mock.html` were read, not rendered, in this planning pass.
The mock's own measured values (396pt panel width, the token hexes, the meter
shape) are quoted from its stylesheet, which DESIGN.md states is verbatim.

## Architecture — three layers, and why

```
Sources/AppCore/    pure Swift, no SwiftUI import   ← every design rule lives here, unit-tested
Sources/DossierUI/  SwiftUI views, imports AppCore  ← compiled by `swift build`, so views cannot rot
Sources/AppMain/    @main App: scenes + commands    ← thin; wired by project.yml only
```

`AppCore` importing no SwiftUI is what keeps `swift test` fast and honest, and it
is what lets the nine design rules be tested as **decisions** rather than as
pixels. `DossierUI` being a real SPM library (not app-target-only source) is what
makes `swift build` a genuine compile gate on the views — an app-target-only view
is invisible to `swift test` and rots silently.

### The design rules become unrepresentable-if-violated

The load-bearing idea. Rather than trusting review to catch a filled red budget
bar, the type that describes a meter has no such case:

- `MeterStyle` is `.inkFill(Double)` or `.hatched` — **there is no red-filled case
  to construct** (DESIGN.md §7, the rule the design contract calls the single
  easiest thing to get wrong).
- `CostBand` has `low`/`high` and no exact-value initialiser — a quote cannot be
  expressed (DESIGN.md §7).
- `RunProgress` exposes `elapsed` and member counts and has **no fraction or
  percentage property** (DESIGN.md §5).
- `RunnerAvailability.unavailable(reason:)` requires a non-empty reason, so a
  disabled runner cannot be rendered without saying why (DESIGN.md §7).
- `DeviceReachability.unreachable` maps to `.dimmed`, and the presentation enum
  has no `.hidden` case (DESIGN.md §7).
- `AccentBudget` counts filled-red moments per surface and its test asserts each
  shell surface declares exactly one (DESIGN.md §2).
- `SemanticInk.on(_ wash:)` returns the matching `*-ink` token, so muted text on a
  wash cannot pick `--ink-muted` (DESIGN.md §2, the contrast rule).
- `TerminalTone` is only constructible inside a `RunSurface`, which the shell
  never renders — the one dark object cannot travel (DESIGN.md §1).

## Steps

### 1. Package and project wiring

- `Package.swift`: add a `DossierUI` library target (`Sources/DossierUI`,
  depends on `AppCore`), add it to `products`, add a resources declaration for the
  menu-bar template images on `DossierUI`, and add a `DossierUITests` target.
- `project.yml`: depend on the `DossierUI` product instead of `AppCore`; add
  `ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon`; replace the commented
  `LSUIElement` line with a comment recording that it stays off deliberately
  (assumption 1 — an accessory app has no menus).
- `.gitignore`: add `apps/macos/*.xcodeproj/`; `git rm -r --cached` the tracked
  project (R11).
- `apps/macos/scripts/gate.sh`: `swift build` → `swift test` → `xcodegen generate`
  → unsigned `xcodebuild build`. Root `package.json` gains `"macos:gate"`.
- `Sources/AppMain/Assets.xcassets/AppIcon.appiconset` built from the existing
  `design/icon/icon-*.png` at the ten required slots.

### 2. `AppCore` — tokens (`Design/`)

- `DesignToken.swift` — `TokenColor` (sRGB components + alpha, `Sendable`,
  `Equatable`), and `contrastRatio(against:)` implementing WCAG relative
  luminance, so the contrast rules are assertable in tests rather than asserted in
  prose.
- `Palette.swift` — every token from DESIGN.md §2 for both schemes, including
  `proof` resolved to its stated sRGB `#BE2323`, `termDim`, and the three `*-ink`
  wash tones. Values are transcribed from DESIGN.md, not re-derived.
- `Typography.swift` — the three families with DESIGN.md's exact fallback chains,
  the `12·13.5·15·17·20·25·32·44` scale, the register split (`.chrome` grotesk,
  `.reading` serif, `.numeric` mono) and `FontResolver`, which takes an injected
  availability predicate so the brand-font-missing path is testable.
- `Spacing.swift`, `Radius.swift`, `Elevation.swift` — the 4px scale, the radius
  table (8/10/14/18–22/pill), and the single sanctioned shadow.
- `Motion.swift` — the 160–220ms curve and `PulseStyle`.

### 3. `AppCore` — the file contract (`State/`)

The lifeline pattern, named in the brief and confirmed against the live
`~/.lifeline/status.json` (`updatedAt`, `online`, `runs[]`) and its `intents/`
directory.

- `StatusSnapshot.swift` — `Codable`, versioned (`version: Int`), carrying
  `updatedAt`, `online`, `machine` (id/name/keyed), `runs[]`, `budgets[]`,
  `fleet`, `spendThisMonth`, `attention[]`. Unknown fields are ignored, a missing
  optional degrades, and `version` mismatch yields `.unsupported` rather than a
  throw. This schema is this feature's contract with `DOS-run-lifecycle`,
  `DOS-keys-budgets` and `DOS-pairing`, so it is documented inline.
- `StatusSnapshot.freshness(at:)` → `.fresh` / `.stale(age:)` with a **30 second**
  window (six missed ticks at lifeline's cadence). Drives R8.
- `StatusReader.swift` — resolves `~/.dossier/status.json`, reads it whole,
  decodes, and maps **every** failure (absent, unreadable, malformed, wrong
  version) to `StatusSnapshot.empty` with a `LoadOutcome` describing why. It has
  no write API at all.
- `IntentWriter.swift` — writes `~/.dossier/intents/<epochMillis>-<uuid>.json`
  atomically (temp file in the same directory, then `FileManager.replaceItem`).
  Its only public surface takes an `Intent` enum; the destination URL is computed,
  never passed in, so no caller can redirect it.
- `RunStoreBoundary.swift` — one function, `isWithinIntents(_:)`, plus the
  documented invariant. Tested against traversal attempts.

### 4. `AppCore` — presentation decisions (`Presentation/`)

Pure functions, one per rule, each with a test:

- `MenuBarState.resolve(_:)` → `.idle` / `.running` / `.attention`, attention
  winning (widgets mock's three states).
- `VibrancyPolicy.resolve(reduceTransparency:increaseContrast:)` →
  `SurfaceMaterial.vibrant|.flat` plus `RuleWeight.hairline|.strong` (R6).
- `MotionPolicy.resolve(reduceMotion:)` → `PulseStyle.breathing|.staticFilled`.
- `BudgetPresentation.style(spent:limit:)` → `MeterStyle` + `BudgetTone`
  (`.normal` / `.warning` / `.breached`), the breached case returning `.hatched`.
- `CostBand.formatted()` → `"~$3–7"` / `"$0"`, en dash, mono-intended.
- `ElapsedFormatter.string(for:)` → `"12:04"` / `"3m 41s"` per the mock's two
  registers.
- `TerminationPolicy.shouldTerminate(afterLastWindowClosed:keepRunning:)` (R4).
- `ActivationPolicyRule` — a constant asserting `.regular` always, with the reason
  (R4 + assumption 1).
- `AccentBudget` — accumulates filled-red declarations per surface.
- `SectionCatalog` — the seven window sections in the mock's order, each with its
  empty-state copy taken from the mock (R10).

### 5. `AppCore` — settings

`Settings.swift`: `keepRunningWhenWindowClosed` (default **true**),
`appearance` (`.system` default, `.light`, `.dark`), `endpointURL`. Persisted
through an injected `KeyValueStore` protocol so the defaults and the round-trip
are tested without touching `UserDefaults` in the suite; the app wires the
`UserDefaults` implementation.

### 6. `DossierUI` — views

- `Tokens/ThemeEnvironment.swift` — maps `TokenColor` → SwiftUI `Color`,
  `Typography` → `Font`, and injects the resolved scheme, material and rule weight
  through the environment so no view reaches for a literal.
- `MenuBar/MenuBarIcon.swift` — loads the template PNG from `Bundle.module`, sets
  `isTemplate = true`, renders the breathing animation gated on `MotionPolicy`,
  and adds the attention dot as a shape (R5).
- `MenuBar/PopoverView.swift` — 396pt wide. Machine header + keyed chip; the
  `Running · n` list with pulsing dot, title, mono runner line and cost band; the
  budget meters; `Start research` (the one filled red) + `Open window`; the fleet
  footer. Renders the idle variant (empty block, last-finished line, month spend
  meter) when no run is live, and a stale banner when the snapshot is stale (R3,
  R8).
- `Window/RootWindow.swift` — `NavigationSplitView` over `SectionCatalog`, sidebar
  vibrant per `VibrancyPolicy`, content always paper (DESIGN.md §10).
- `Window/Sections/*.swift` — seven leaf views, each the mock's own empty/first-run
  state, no invented content (R10).
- `Settings/SettingsView.swift` — the mock's Settings rows that this feature owns:
  keep-running, appearance, endpoint. Rows a sibling owns (cloud sync, skill
  install) are not drawn here.
- `Components/` — `BudgetMeter`, `StatusDot`, `Chip`, `HairlineRow`, `EmptyBlock`,
  `MonoText`, driven entirely by the `AppCore` decision types.

### 7. `AppMain` — scenes and menus

- `WindowGroup` hosting `RootWindow`, `.defaultSize(960×620)`, min 720×460.
- `MenuBarExtra("Dossier") { PopoverView() } label: { MenuBarIcon() }` with
  `.menuBarExtraStyle(.window)` — a real panel, not a menu (R1).
- `Settings { SettingsView() }` so the app menu's Settings item and ⌘, work (R2).
- `.commands { ... }` adding a **Research** menu (New research ⌘N, Stop ⌘.) and
  keeping the standard File/Edit/View/Window/Help set (R2). The Research items
  write intents; they do not execute.
- `NSApplicationDelegateAdaptor` implementing
  `applicationShouldTerminateAfterLastWindowClosed` from `TerminationPolicy`, and
  asserting `.regular` activation policy at launch (R4).

### 8. Tests

`Tests/AppCoreTests/` — one file per area, XCTest (matching the existing target):
tokens and contrast ratios (including the `--ink-muted` 4.5:1 floor across paper,
shade, deep and the four washes, and white-on-proof ≥ 4.5); snapshot decoding
including absent/malformed/wrong-version/unknown-field; freshness; intent writing
and the run-store boundary; every presentation decision; settings defaults and
round-trip; the section catalog; the accent budget per surface.
`Tests/DossierUITests/` — the token→SwiftUI mapping and the bundle resource load.

## Acceptance criteria

| # | Criterion | Verified by |
|---|---|---|
| AC1 | The app declares both a `WindowGroup` and a `MenuBarExtra` with `.window` style, and the popover is a view, not a menu of links | `swift build`; source assertion in review |
| AC2 | Research menu and Settings scene exist; ⌘, opens Settings | `xcodebuild build`; `.commands` present |
| AC3 | The popover renders machine, runs, budgets, fleet and both actions from a snapshot with no window involved | `PopoverModelTests` over a fixture snapshot |
| AC4 | `TerminationPolicy` returns false when keep-running is on, true when off; activation policy is `.regular` in both | `TerminationPolicyTests`, `ActivationPolicyTests` |
| AC5 | The menu bar image is loaded with `isTemplate == true`; three states resolve correctly and attention beats running | `MenuBarIconTests`, `MenuBarStateTests` |
| AC6 | Reduce Transparency **or** Increase Contrast → `.flat` + `.strong`; Reduce Motion → `.staticFilled` | `VibrancyPolicyTests`, `MotionPolicyTests` (truth table) |
| AC7 | `StatusReader` has no write API; `IntentWriter` writes only inside the intents directory; absent/malformed status yields the empty snapshot without throwing | `RunStoreBoundaryTests`, `StatusReaderTests` |
| AC8 | A snapshot older than 30s reports `.stale` and the popover model carries a stale banner | `FreshnessTests` |
| AC9 | `MeterStyle` has no red-filled case; a breached budget returns `.hatched`; `CostBand` cannot express an exact quote; `RunProgress` exposes no fraction; each shell surface declares exactly one filled red | `DesignRuleTests` (compile-level for the absent cases, assertions for the rest) |
| AC10 | All seven sections are present in order and each has non-empty empty-state copy | `SectionCatalogTests` |
| AC11 | `apps/macos/Dossier.xcodeproj` is untracked and `xcodegen generate` reproduces a buildable project | `git ls-files`; `scripts/gate.sh` |
| AC12 | `pnpm gate` 13/13 and `bash apps/macos/scripts/gate.sh` both green; `packages/mcp` untouched | Real command output |
| AC13 | Every token value in `Palette.swift` matches DESIGN.md §2 exactly | `PaletteFidelityTests` asserting the documented hexes |
| AC14 | Fonts fall back to the DESIGN.md-named system stack when the brand family is absent | `FontResolverTests` with an injected availability predicate |

## Out of scope

Content for any window section (nine sibling features, listed in the spec's
out-of-scope table); network access of any kind; the widgets and Notification
Centre surfaces (`DOS-widgets`); bundling the licensed font binaries (deferred,
below); a rendered dark-scheme verification (`DOS-a11y-verification` owns it, and
DESIGN.md records that the dark scheme has never been rendered).

## Deferred, to raise as children after work lands

1. **Brand font binaries.** All three families are openly licensed but no files
   exist in the repo; `FontResolver` falls back per DESIGN.md until they are
   added. The app does not yet look fully like itself.
2. **On-device validation.** `native / device-gated` per the brief's own pipeline
   field: the breathing animation on a real menu bar, template inversion on a dark
   menu bar and over a tinted wallpaper, and the vibrancy drop under the real
   accessibility switches can only be confirmed by a human on a Mac.

## Risks

- **`MenuBarExtra` with `.window` style is not directly unit-testable.** Mitigated
  by pushing every decision into `AppCore` and testing there; what remains
  untested is the SwiftUI plumbing, which `swift build` compiles and the deferred
  on-device pass confirms.
- **Rewriting `AppCore.greeting` breaks the existing test.** Intended — the
  scaffold test is superseded, and the replacement suites cover far more. Called
  out so it does not read as a deleted assertion (CP §5).
- **Schema lock-in.** `StatusSnapshot` is a contract three sibling features must
  write to. Versioned from the first commit, and unknown fields are ignored, so a
  sibling can extend it without breaking the shell.

## Plan review gate

**Mechanical path check:** every backtick-quoted path above was checked against
the worktree; the ones that do not exist are all explicitly marked as created by
this plan. `design/icon/icon-template-{16,18,32,36}.png`,
`design/icon/icon-{16,32,64,128,256,512,1024}.png`, `apps/macos/Package.swift`,
`apps/macos/project.yml`, `apps/macos/scripts/build.sh`,
`apps/macos/Sources/AppCore/AppCore.swift`, `apps/macos/Sources/AppMain/App.swift`,
`apps/macos/Tests/AppCoreTests/AppCoreTests.swift`, `.gitignore` and
`package.json` all exist. `apps/macos/Dossier.xcodeproj` exists **and is tracked**,
which is the defect R11 fixes.

**Cross-family review: codex: opted out** — `ORCHESTRATOR.md` "Fleet policy" sets
`external-model-clis: off` for this fleet. Re-grepped before this gate. Ran
in-family on a strong model instead; a correct run under the repo's stated policy,
recorded so the reader knows which reviewer they got.

Findings: 5 raised, 4 accepted, 1 rejected.

| # | Finding | Disposition |
|---|---|---|
| 1 | AC9's "no red-filled case" is a compile-time property no runtime test can assert, so the AC as first written was untestable | **Accepted.** AC9 now splits: the absent cases are verified by the type definition (a red-filled meter does not compile), the present ones by assertions. |
| 2 | The plan tested design decisions but not that the token values match DESIGN.md, so a transcription typo would ship green | **Accepted.** Added AC13 and `PaletteFidelityTests`. |
| 3 | Putting the views only in the app target makes them invisible to `swift test`, so a view would rot without any gate noticing | **Accepted.** `DossierUI` is a real SPM library target, so `swift build` compiles every view. |
| 4 | Deleting the existing `testGreetingIsNonEmpty` reads as a weakened test under CP §5 | **Accepted.** Called out in Risks as a superseded scaffold assertion rather than a silent deletion. |
| 5 | The shell should render a minimal live-run terminal block so the popover feels complete | **Rejected.** DESIGN.md §1 and the widgets mock both confine the dark terminal block to a surface where a run is actually executing; the shell executes nothing, and the design contract names this as the object most likely to metastasise. |

**Scope-narrowing check:** the plan's out-of-scope list was diffed against the
spec's feature description and its ten triage assumptions. Every exclusion traces
to assumption 7 (sections are empty-state only), assumption 10 (no network) or
assumption 6 (fonts deferred). No requirement in the spec is unplanned.
