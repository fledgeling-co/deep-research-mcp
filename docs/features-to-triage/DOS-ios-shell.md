# DOS-ios-shell — the iOS app, so the phone surfaces have somewhere to live

**Surface:** ios
**Pipeline:** native
**Priority:** P1
**Source:** deferred child of `DOS-ledger` (spec §4), filed 9 August 2026

## What

The iOS counterpart to `DOS-macos-shell`: a tab bar, the design tokens, the
three typefaces, a networking layer against `apps/api`, and the paired-device
credential in the Keychain. `apps/ios` is currently one `App.swift` whose
`ContentView` reads "Scaffolded and ready."

## Why

Three merged features now have iOS surfaces in the mocks and nowhere to put
them — the Spend tab (`DOS-ledger`), budgets (`DOS-keys-budgets`) and the fleet
(`DOS-pairing`). Each of those deferred its phone work for the same reason, so
the deferral is compounding rather than sitting still.

It is cheaper than it looks. `packages/dossier-kit` already carries the budget
and ledger rules in Swift, pinned to `packages/contract` by shared fixtures, and
`apps/macos` now depends on it by path — so the phone's screens are views over
a tested model rather than a re-derivation. The expensive parts are the shell
itself: tabs, tokens, fonts, credential storage, and the state a long-running
job needs.

## Acceptance sketch

- `apps/ios` depends on `packages/dossier-kit` and renders Dossier's own
  typefaces and tokens, not SF Pro on system colours (blocked on `DOS-typefaces`).
- Four tabs matching `dossier-ios-mock.html`: Fleet, Reports, Spend, Settings.
- The Spend tab renders balances above transactions, with the same rows the
  Mac and the web render, from the same fixture-pinned model.
- The persistent slim status row for a run in flight, on every tab
  (DESIGN.md §10 iOS).
- A gate that actually compiles it. `pnpm gate` does not build Swift, and
  `swift:gate` does not reach `apps/ios` — `DOS-runners` found the same gap in
  `packages/dossier-kit` and it went unnoticed for two waves.

## Depends on

`DOS-typefaces` (a native target has no Google Fonts fallback), and reads
`DOS-pairing`'s credential flow.

## Open questions

- Whether the iPad layout ships with it or as its own item. The mocks treat
  iPadOS as a separate surface with a three-column structure, and DESIGN.md §10
  is explicit that a stretched phone build is the failure to avoid.
