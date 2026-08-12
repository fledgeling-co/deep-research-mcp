# plan-DOS-storekit-completion

**Spec:** [`spec-DOS-storekit-completion.md`](../specs/spec-DOS-storekit-completion.md)
**Tier:** Standard · three surfaces, one breaking public API change
**Worktree:** `.worktrees/DOS-storekit-completion` on `feature/DOS-storekit-completion`

Slices are ordered so each is independently green and committable. The server
lands before the client, because the client's contract is the server's response
shape and building it the other way means guessing at it twice.

---

## Slice 1 — the shared verifier + environment check (`apps/api`)

The only slice that touches existing behaviour, so it goes first and alone.

1. Extract `verifyJws` out of `JwsAppleWebhooks` into an injectable
   `AppleJwsVerifier` with the same policy verbatim: root pinned by fingerprint,
   `alg` ES256, validity windows, chain walk, `ieee-p1363`, bundle assertion.
   `JwsAppleWebhooks` takes it as a dependency. **No policy edits during the
   move** — a refactor and a behaviour change in one commit is unreviewable.
2. Add `assertEnvironment` beside `assertBundle`, pinned to `APPLE_ENVIRONMENT`,
   failing closed when unset.
3. Keep the constructor-argument shape (`rootFingerprints`, `bundleId`, `now`)
   so tests can pin their own root — this is what makes slice 2 possible.

**Green when:** the existing `billing.webhooks.spec.ts` refusal suite passes
unchanged except for the new environment cases. Any change to an existing
assertion means the extraction was not faithful.

## Slice 2 — the verifier's first positive-path test

Generate root → intermediate → leaf with `openssl` into a temp dir at
`beforeAll`; sign an ES256 payload with the leaf; pin the generated root's
fingerprint via the constructor.

Assert both directions, because only the pair is evidence:

- **accepts** a well-formed chain and returns the decoded claims;
- **refuses** each single-fact mutation of that same document — wrong root,
  `alg` swapped, leaf expired, chain broken, wrong bundle, wrong environment,
  tampered payload.

`openssl` missing ⇒ **fail**, naming it. Never skip.

## Slice 3 — `redeemAppleTransaction` + the endpoint (`apps/api`)

1. `appleTransactionSchema` gains `transactionId`, `signedDate`, `environment`,
   `type`, `inAppOwnershipType`.
2. `BillingService.redeemAppleTransaction(jws, fleetId)`:
   verify → require an auto-renewable subscription → map `productId` to a plan
   via the existing `planFromProductId` → build a `BillingEvent`
   (`eventId` = `transactionId`, `sequence` = `signedDate`) → `apply()` →
   bind per spec §5.5 → return `viewForFleet`.
   **`applied`, `duplicate` and `stale` all return the view with 200.** The
   recovery path depends on a resubmission succeeding.
3. Harden `bindToFleet` with the two new branches: claim-for-account when the
   caller's fleet is linked, refuse a different fleet otherwise, returning a
   named outcome rather than a bare doc.
4. `POST v1/billing/apple/transaction`, `DeviceCredentialGuard` +
   `@CallerDevice`, body `{ signedTransaction }` and nothing else.
5. Wire the provider in `billing.module.ts`.

**Green when:** unit tests cover grant-once-on-resubmit, sandbox refusal,
non-subscription refusal, unknown product, each `bindToFleet` branch — and the
**container boot test** resolves the controller out of a real
`Test.createTestingModule`. Nest DI has bitten this repo twice with nothing
covering it.

## Slice 4 — the adapter's public API (`packages/dossier-kit`)

Breaking, and every target links it.

1. `SignedTransaction` (jws + an internal id) and `PurchaseOutcome`
   (`purchased` / `cancelled` / `deferred` / `unknown`).
2. `SubscriptionPurchasing`: `purchase` returns `PurchaseOutcome`;
   `currentEntitlements` returns `[SignedTransaction]`; add `finish(_:)`,
   `unfinished()`, `updates()`, `sync()`.
3. `StoreKitSubscriptions` implements it. **`finish()` is removed from
   `purchase`.** Delete `record(from:plan:)` — with nothing constructing an
   `EntitlementRecord`, client-granting stops being a thing that compiles.
4. `Entitlement.swift`: update the protocol doc to say the device carries a
   signed document rather than a merged record.

**Green when:** a **cold** `pnpm swift:gate` passes — `rm -rf apps/macos/.build
packages/dossier-kit/.build packages/typefaces/.build` first. A warm gate cannot
see the link failure this slice is most likely to cause.

## Slice 5 — the client flow (`apps/ios`)

1. `DossierAPI.redeemAppleTransaction(jws:)` → the new endpoint.
2. `AppStore`: `purchaseState` published enum matching the mock's four frames;
   `subscribe(_:)`, `restorePurchases()`, and `drainUnfinished()` started at
   launch and fed by `Transaction.updates` for the process lifetime.
   Submit → **then** finish. Never the other way.
3. `PairingScreen.PaywallScreen`: wire Subscribe, add Restore as a ghost, and
   render the four states against the mock frames.

**Green when:** the iOS gate builds and tests on iPhone **and** iPad.

## Slice 6 — the StoreKit harness

1. `apps/ios/Signing/Dossier.storekit` — three auto-renewable subscriptions in
   one group, ids from `appStoreProductId`, prices matching the App Store column
   (`$13.80` / `$37.90` / `$138.00`).
2. Register it as a resource on the test target in `project.yml`, and on the
   scheme's run action if xcodegen 2.45.4 supports it — verified by reading the
   generated scheme, not assumed.
3. `StoreKitPurchaseTests`: the four failure paths of spec §7, plus restore,
   plus product-id/catalogue parity.
4. A source-level assertion that no file under `apps/ios/Sources` constructs an
   `EntitlementRecord` — with a negative control proving the check can fail.

## Slice 7 — gates and the report

Cold Swift gate, then the JS gate. **Never concurrently** — they starve each
other on this machine. Capture `$?` immediately; in zsh read `$pipestatus`.
Confirm `packages/mcp` has zero diff lines. Stop before merge.

---

## Risk register

| Risk | Handling |
|---|---|
| Public-API change fails at *link* in an untouched file | Cold gate with the three real build dirs; it has fired four times |
| `AppStore.sync()` resolves to the app's own `AppStore` class | The call lives in `dossier-kit` and is written `StoreKit.AppStore.sync()` |
| xcodegen may not support `storeKitConfiguration` in schemes | Read the generated `.xcscheme`; if unsupported, `SKTestSession(configurationFileNamed:)` still drives the tests and the gap is stated rather than papered over |
| A red gate is contention, not a defect | Load average has run 119-579. Discriminator: every failure line a hook timeout and **not one** an assertion ⇒ re-run alone with `--concurrency=1` to prove it. Never raise a timeout |
| The verifier extraction changes behaviour silently | Slice 1 is alone in its commit and the existing refusal suite must pass unedited |
