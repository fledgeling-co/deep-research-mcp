# plan-DOS-ios-shell

Spec: [spec-DOS-ios-shell](../specs/spec-DOS-ios-shell.md) · Branch
`feature/DOS-ios-shell` · Worktree `.worktrees/DOS-ios-shell`

Bottom-up: the palette first because every view needs it, the client next
because every screen needs data, then the screens, then the iPad, then the gate.
Each slice ends green on `pnpm ios:gate` and is committed on its own.

---

## Slice 1 — `packages/dossier-kit`: complete the palette

`Sources/DossierKit/Widgets/WidgetPalette.swift` (additive only) — add
`onProof`, `proofDeep`, `proofWash`, `info`, `infoWash`, `infoInk`, `hilite`,
`hiliteEdge`, `terminalGround`, `terminalInk`, `terminalDim`, `terminalGood`,
`terminalBad`, `terminalEmphasis`, at DESIGN.md §2's values. Add
`public typealias DossierPalette = WidgetPalette`.

`Tests/DossierKitTests/PaletteFidelityTests.swift` — every token's hex against
DESIGN.md; the quoted ratios re-derived; a negative control that must fail; an
examined-count assertion.

Gate: `pnpm kit:test`, then `pnpm macos:gate` to prove the addition changed
nothing on the Mac.

## Slice 2 — `apps/ios/Sources/App/Design`: tokens turned into drawn things

- `Metrics.swift` — `Spacing`, `Radius`, `Motion`, `TypeScale`, `Layout`
  (`dynamicIslandInset = 59`, `minimumTarget = 44`, `readingMeasure = 68`), from
  DESIGN.md §3–§5, plus `IOSScreen` and its `accentBudget`.
- `Theme.swift` — `Color(_ WidgetColor)`, a `Theme` resolved from the
  environment's scheme + Reduce Motion, `font(_:size:weight:)` over
  `BundledTypefaces`' three families, and the `ink(on:)` rule for wash text.
- `Primitives.swift` — `Lab`, `Chip`, `StatusDot`, `Meter`, `ActionButton`,
  `HairlineRow`, `EmptyBlock`, `Notice`, `NavHeader`, `TerminalBlock`,
  `LiveRunEvidence`. Every one takes a kit decision, not a caller's boolean.

Tests: the scale matches DESIGN.md; every button style clears 44pt; the accent
budget of every screen is ≤ 1; `LiveRunEvidence` refuses a settled run.

## Slice 3 — `apps/ios/Sources/App/Net`: the client and the credential

- `DeviceCredentialStore.swift` — a `Keychain` protocol, a real
  `SystemKeychain` (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), and an
  in-memory double for tests.
- `DossierAPI.swift` — `Transport` protocol over `URLSession`; `APIError`
  (`.unpaired`, `.offline`, `.refused(String)`, `.malformed`, `.http(Int)`);
  bearer header applied in one place; `URLRequest` timeout set explicitly;
  `JSONDecoder` into the kit's own `Codable` types (`Fleet`, `LedgerPage`,
  `CreditsResponse`) and app-local `Codable` mirrors of `Run`,
  `RunListResponse`, `BudgetsResponse`, `Entitlement` where the kit has the
  rules but not the wire type.
- `AppStore.swift` — one `@MainActor @Observable`-style store per surface,
  holding `Loadable<T>` (`.idle/.loading/.loaded/.failed/.offline`) so every
  screen has all four states by construction.

Tests: bearer present on every route; 401 → `.unpaired`; 500 → not parsed;
garbage → `.malformed`; timeout is set; the credential round-trips.

## Slice 4 — the iPhone surfaces

`apps/ios/Sources/App/Screens/`, one file per tab plus the modal surfaces.

1. `RootView.swift` — `TabView` of four, the `LiveStatusRow` above the tab bar
   on every tab, deep links routed into tabs by `DeepLinkRouter`.
2. `FleetScreen.swift` — device rows (dimmed when unreachable), the cloud row,
   `Start research` as the one red fill; empty / offline states.
3. `NewResearchScreen.swift` + `ClarifyingQuestionScreen.swift` — composer,
   target and depth pickers, the estimate band above the button; the interview
   with its free chip.
4. `RunScreen.swift` — elapsed, the terminal block behind `LiveRunEvidence`,
   member chips, the no-percentage line, `Stop`.
5. `ReportsScreen.swift` + `ReportReader.swift` — rows from runs carrying a
   `reportSlug`; the reading register, `--info` citations, the highlighted
   quote, the export chips from `ReportExport.BundleEntry`.
6. `SpendScreen.swift` — balances above transactions from `BudgetPosition` and
   `LedgerRow`; the credits block from `CreditsView` in both its entitled and
   gated shapes.
7. `SettingsScreen.swift` — synced settings (`SyncEnvelope` fields), scheme
   override, endpoint, the pairing entry, the paywall entry.
8. `PairingScreen.swift` — QR from the issued `uri`, the mono grouped code, the
   countdown, the redeem field with an accessibility label on the control.
9. `PaywallScreen.swift` — `Entitlements.purchaseOffer` plans, the Apple-cut
   note, `Subscribe`, the free path kept on screen.

## Slice 5 — iPadOS

- `project.yml`: `TARGETED_DEVICE_FAMILY: "1,2"`, orientation mask opened,
  `UIRequiresFullScreen` left off.
- `PadRootView.swift` — `NavigationSplitView` of source list · content ·
  inspector; `SplitLayout` decides the inspector from the selected surface, and
  a list surface has no inspector to give. Portrait collapses the source list to
  an overlay and drops the inspector, folding sources beneath the prose.
- `RootView` branches on `horizontalSizeClass`.

Tests: every list surface yields a `nil` inspector; report and run do not; the
reading measure is preserved in portrait.

## Slice 6 — the push seam

`Notifications.swift` — `QuestionInbox` over a `QuestionSource` (polled today),
and `PushRegistrar` with `UnregisteredPush` returning a stated reason. A test
asserts the reason is stated rather than silent.

## Slice 7 — gates and verification

`pnpm ios:gate` (build + embedded appex + `Executed N tests`), `pnpm swift:gate`
(kit + typefaces + macOS + iOS), `pnpm gate --force`, `pnpm mcp:gate`, and a
`git diff --stat` proving `packages/mcp` is untouched. Rebase onto
`ai/monorepo-and-design-contract` and re-run before reporting ready to merge.
