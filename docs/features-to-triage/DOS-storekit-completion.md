# DOS-storekit-completion — the paywall button that takes no money

**Surface:** ios · **Priority: P2** · Deferred by `DOS-ios-shell` (§11.5) and
`DOS-auth-billing` (§10).

## The ask

`DOS-ios-shell` shipped the paywall. It presents the server's offer, correctly,
and its button is **not wired to StoreKit**. The spec's reason is a good one:

> "a purchase that cannot be verified end to end on this branch is a button that
> takes money and proves nothing."

Everything else exists. `StoreKitSubscriptions` is in `packages/dossier-kit` with
a real `purchase(_:accountToken:)`. `DOS-auth-billing` shipped two tills and one
entitlement, and made never-selling-twice a property of the type —
`purchaseOffer`'s plan-carrying case is unreachable for an entitled caller. The
server half is done; the tap is not connected to it.

## What "done" looks like

- The tap reaches `StoreKitSubscriptions.purchase` and the resulting transaction
  is verified **server-side** before anything is granted. A client-verified
  purchase is a client-granted entitlement.
- **Verification is testable without a Team ID.** A StoreKit configuration file
  drives the simulator; that is the evidence this item can actually produce. Say
  plainly what it does *not* prove — a real App Store purchase on real hardware
  remains a human's, like every other device-gated item in this fleet.
- The failure paths are the feature: user cancels, payment deferred (Ask to Buy),
  network dies mid-purchase, the app is killed between purchase and grant. A
  purchase that succeeded at Apple and failed to grant here is the one outcome
  that must be recoverable rather than lost.
- Restore purchases exists, or its absence is a stated decision. An App Store
  reviewer checks for it.
- One entitlement, still. Two tills granting two entitlements is the invariant
  `DOS-auth-billing` made structural — do not route around it.

## Read first

`spec-DOS-ios-shell.md` §11.5 · `spec-DOS-auth-billing.md` for the two-tills /
one-entitlement rule and the App Store 15% catalogue ·
`packages/dossier-kit/Sources/DossierKit/StoreKitSubscriptions.swift` and
`Entitlement.swift` · the paywall frame in the iOS mock.
