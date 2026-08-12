# spec-DOS-storekit-completion — the paywall button that takes money, and proves it

**Brief:** [`docs/features-to-triage/DOS-storekit-completion.md`](../features-to-triage/DOS-storekit-completion.md)
**Surface:** ios · api · dossier-kit
**Status:** In review
**Branch:** `feature/DOS-storekit-completion`

---

## 1. What this is

`DOS-ios-shell` shipped a paywall whose Subscribe button is `{}`. This wires it,
and the whole of the item is *where the transaction is believed*.

The one-line statement of the security property, because everything below is in
service of it:

> **The device never grants an entitlement. It carries a document Apple signed to
> the server, and the server decides.**

A client that decodes its own transaction and reports "I bought monthly" is a
client that can *say* it bought monthly. The signature check StoreKit does on
device (`VerificationResult.verified`) is a real check, but it is a check the
device performs on itself, and its result is a boolean the device then chooses
what to do with. That is not verification for the purpose of granting access; it
is a pre-filter.

## 2. Brief claims checked

Every claim in the brief was checked against the tree rather than believed.

| Claim | Verdict |
|---|---|
| `StoreKitSubscriptions` exists with a real `purchase(_:accountToken:)` | **True.** Line 50. `import StoreKit` at line 2. |
| It has zero callers | **True.** The only other mention in any `.swift` file is a doc comment at `Entitlement.swift:365`. |
| The button is an empty closure | **True.** `PairingScreen.swift:185`, `ActionButton("Subscribe", style: .proof) {}`. |
| No `.storekit` file exists | **True.** The harness is created here, not found. |
| "`spec-DOS-ios-shell.md` §11.5" states the reason | **WRONG CITATION — corrected.** That spec has no §11.5; its headings stop at §11. The text quoted by the brief is at `spec-DOS-ios-shell.md:288`, inside **§11 "Deferred children"**. The reason itself is sound and is what this item discharges. |
| `spec-DOS-auth-billing.md` carries the +15% catalogue | **True, and already shipped correctly.** See §3. |
| The server half is done | **Half true, and the half that is missing is the point.** See §4. |

### 2.1 The catalogue was already right — nothing to fix

The brief asks that the App Store catalogue carry the owner's +15%. It does, in
both languages, and the numbers agree:

| Plan | Web | App Store | Uplift |
|---|---|---|---|
| Monthly | `$12.00` | `$13.80` | 15% |
| Quarterly | `$33.00` | `$37.90` | **14.85%** |
| Annual | `$120.00` | `$138.00` | 15% |

`packages/contract/src/entitlement.ts:78-80` and
`packages/dossier-kit/Sources/DossierKit/Entitlement.swift:47-49` hold the same
three pairs. Quarterly is deliberately 14.85% rather than 15% — App Store price
points are a rounded ladder and `$37.90` is the point that exists;
`spec-DOS-auth-billing.md` §2.4 and §12.3 both record the decision, and
`PlanDescriptor` stores `appStoreCents` as its own number rather than computing
`webCents * 1.15` precisely so the ladder can be honoured. **No change.**

## 3. What already exists, and is not rebuilt

The server's Apple half is genuinely strong and none of it is re-implemented:

| Already built | Where |
|---|---|
| `POST /v1/billing/webhooks/apple` — App Store Server Notifications V2 | `billing.controller.ts:77` |
| JWS chain verification: root pinned by SHA-256 fingerprint, `alg` pinned ES256, validity window on every certificate, issuer + signature chain walk, `ieee-p1363` encoding, bundle-id assertion — all failing closed | `billing.webhooks.ts` `JwsAppleWebhooks.verifyJws` |
| `apply()` — idempotency claim, `mergeEntitlementRecord` ordering, refund rules, one path for both tills | `billing.service.ts:109` |
| `GET /v1/billing/entitlement` — the reconciled view for a device's fleet | `billing.controller.ts:87` |
| `PurchaseOffer` with plans reachable only from `.offer` | `Entitlement.swift:284`, `entitlement.ts` |

### 3.1 A second thing built and left unwired

`BillingService.bindToFleet` (`billing.service.ts:154`) has **no production
callers** — only tests. `DOS-auth-billing` built it for exactly this moment: an
App Store purchase made before the phone has an account, bound to the fleet that
made it. This item is its first caller, which is why §5.2 hardens it before
wiring it: an unreachable helper's edge cases have never had to be right.

## 4. What was actually missing

Not "the tap". Three things:

1. **A way for a purchase to reach the server at all.** Apple's server
   notifications are asynchronous and can lag by minutes. A paywall that waits
   for one is a paywall that takes money and then does nothing visible. There is
   no endpoint that accepts a transaction *from the client*.
2. **A transaction that survives failure.** `purchase` called
   `transaction.finish()` before returning. Once finished, StoreKit never
   re-delivers it — so if the grant then failed, the purchase was gone. Money
   taken, no entitlement, no recovery.
3. **A return type that cannot be granted from.** `purchase` returned
   `EntitlementRecord?` — the exact type the reconciler grants from.

## 5. Decisions

### 5.1 `purchase` returns a signed document, never a record

`EntitlementRecord` is deleted from the StoreKit adapter's vocabulary entirely.

```swift
public enum PurchaseOutcome: Sendable, Equatable {
    case purchased(SignedTransaction)
    case cancelled
    case deferred
    case unknown
}

/// A transaction Apple signed. Carried as the signed document, never as decoded
/// fields: a caller that could read the plan and the expiry off this could grant
/// from it, and then the device would be the authority again.
public struct SignedTransaction: Sendable, Equatable {
    public let jws: String
    let id: UInt64          // internal — for finishing it, not for deciding
}
```

There is no accessor for the plan, the expiry or the price. This is the same
technique `PurchaseOffer` already uses — *make the wrong call impossible to
write* rather than document that it is wrong. After this change there is no
expression in the iOS app that produces an `EntitlementRecord`; the only
entitlement the phone can render is the one `GET /v1/billing/entitlement`
returns.

`currentEntitlements()` changes the same way, `[EntitlementRecord]` →
`[SignedTransaction]`, for the same reason and because `Entitlement.swift:370`
already states that merging is the server's job.

**This is a breaking change to a public `dossier-kit` API** that every target
links. §9 covers the cold-build requirement that follows.

### 5.2 `finish()` happens after the grant, never before

The single most important line in this item.

An unfinished transaction is redelivered by StoreKit on every launch until it is
finished. That is not a leak to be tidied up — it *is* the recovery mechanism,
and it is the only reason the "purchase held, grant pending" frame can honestly
tell someone their money is safe. So:

```
purchase → JWS → POST to server → server verifies + grants → THEN finish()
```

If anything between the purchase and the grant fails — signal dies, server 500s,
the user force-quits the app — the transaction stays unfinished, Apple
redelivers it at next launch through `Transaction.unfinished`, and the app
resubmits it. The endpoint is idempotent (§5.3), so resubmission is safe and
converges.

A `Transaction.updates` listener runs for the app's whole lifetime, which also
catches the deferred purchase that a parent approves an hour later, a renewal,
and a purchase made on another device.

### 5.3 The new endpoint: `POST /v1/billing/apple/transaction`

Minimal, and it reuses rather than reimplements.

- **Auth:** `DeviceCredentialGuard` + `@CallerDevice`, exactly as
  `GET /v1/billing/entitlement` does. The caller proves a paired device.
- **Body:** `{ signedTransaction: string }`. Nothing else. In particular no
  plan, no price, no account id — every fact comes out of the signed document.
  A body field naming an account would be an IDOR with a valid signature on it,
  which `ports.ts` already warns about for the webhook.
- **Verification:** the *same* `verifyJws` the webhook uses, extracted to a
  shared verifier so there is one implementation and not two. A second
  verification path is how the two drift.
- **Grant:** builds a `BillingEvent` and hands it to the *same* `apply()`. The
  idempotency claim, the sequence ordering and the refund rules are therefore
  not reimplemented — `eventId` is the transaction's own `transactionId` and
  `sequence` its `signedDate`, so resubmitting one JWS claims one event.
- **Response:** the reconciled `EntitlementView` — the same shape
  `GET /v1/billing/entitlement` returns. The client renders the server's answer
  rather than its own.
- **Idempotent by construction.** A duplicate, a stale delivery and a fresh
  application all return the current view with 200. The recovery path in §5.2
  *depends* on a resubmission succeeding; an endpoint that 409'd on the second
  attempt would make the recoverable case unrecoverable.

### 5.4 Environment must be checked, and in the shared verifier

**A sandbox transaction passes every check this verifier currently makes.** It
is signed by the same Apple chain and carries the same real bundle id. The only
field that distinguishes it is `environment`. Sandbox purchases are free to
anyone with a tester account, and the *client* chooses which server it posts to.

So `verifyJws` gains an `assertEnvironment`, sitting beside `assertBundle`,
pinned to `APPLE_ENVIRONMENT` and failing closed when unset.

**It goes in the shared verifier rather than in the new endpoint**, which means
the webhook gets it too. That is deliberate and it closes a real hole rather
than a theoretical one: the realistic exposure is not an attacker replaying a
captured notification, it is **App Store Connect's sandbox notification URL
being configured to the same endpoint as production**, at which point every
TestFlight tester's free purchase silently grants a production entitlement with
no attacker involved at all. One check covers the webhook, the new endpoint, and
anything added later.

Recorded as found-in-passing-and-fixed (§11) rather than smuggled in: it is four
lines, it is in a file this item already had to open, and leaving a money hole
open next to the code that revealed it would be the wrong call.

### 5.5 Who a purchase binds to — first fleet wins, with an escape hatch

The subject rule, in order. `bindToFleet` is hardened to match:

| Situation | Outcome |
|---|---|
| The JWS carries an `appAccountToken` | Binds to that account. Set by us at purchase time and echoed by Apple; never read from the body. |
| Stored record already has an `accountId` | **Refused.** Somebody's account owns it. This guard already existed. |
| No account on the record, and the **caller's fleet is linked to an account** | Binds to that **account**. |
| No account anywhere, record unbound or bound to the caller's own fleet | Binds to the caller's fleet. |
| No account anywhere, record bound to a **different** fleet | **Refused**, and the refusal is a named outcome the client can render. |

The last row is new and is the one worth arguing. Without it, whoever submits
the JWS most recently takes the entitlement — which is not an attack scenario so
much as a family: one Apple ID, two device sets, each relaunch stealing cloud
access back from the other. The codebase already chose "first writer wins" for
the account↔fleet link for precisely this reason.

But first-fleet-wins alone **strands** somebody, and this was checked rather than
assumed: `adoptFleetRecords` filters `{fleetId, accountId: null}`, so it only
ever reaches the linked fleet's *own* records. A user who never signed in, then
lost or wiped the phone that made the purchase, could never move it — signing in
on the new phone adopts the new fleet's records, and the old record is not one of
them. That is why row 3 exists: an authenticated account claiming an unowned
record by presenting Apple's signature for it is the same trust model adoption
already uses (possession plus an authenticated account), reaching one record by
its transaction instead of a set by its fleet. `recordsForFleet` unions the
fleet's own records with the linked account's, so the new phone is entitled
immediately.

The refusal is a distinct outcome rather than a generic error so the paywall can
say *"this subscription is in use by another set of devices — sign in to move
it"* rather than presenting a dead end.

### 5.6 Restore purchases — shipped

Shipped, not deferred. An App Store reviewer checks for it, and §5.5's escape
hatch is unreachable without it.

`Restore purchases` re-reads `Transaction.currentEntitlements` and submits each
JWS to the same endpoint. It calls `StoreKit.AppStore.sync()` **only** on the
explicit tap, never on launch — `sync()` prompts for the App Store password, and
a prompt on launch is how a person learns to dismiss prompts.

It is a **ghost** button, not a second red: the accent budget allows one filled
proof-red per viewport and Subscribe owns it.

> Naming note, because it is a real hazard here: the iOS app defines its own
> `AppStore` class (`apps/ios/Sources/App/Net/AppStore.swift`), so inside that
> module `AppStore.sync()` resolves to the wrong type. The call therefore lives
> in the adapter, in `dossier-kit`, where `AppStore` unambiguously means
> StoreKit's — and is written `StoreKit.AppStore.sync()` anyway.

### 5.7 The one-entitlement invariant is untouched

Nothing here makes `purchaseOffer`'s plan-carrying case reachable for an
entitled caller.

- The offer is still computed **on the server** by `Entitlements.purchaseOffer`
  and delivered as `WireEntitlementView.offer`.
- `PaywallScreen` still switches on it and still draws Subscribe only under
  `.offer`. `.entitled` and `.manageElsewhere` have no plan list to draw.
- The new endpoint **returns that same view**, so a successful purchase moves
  the caller to `.entitled` by the server's own reckoning, and the button that
  bought it is gone by the same mechanism that was already keeping it away from
  web subscribers.
- No new code path constructs a `PlanOffer` on the device.

The invariant is structural before and after, and it is now asserted rather than
assumed (§8, AC7).

## 6. What the StoreKit configuration proves — and what it does not

This is the item's evidence, and overstating it would be the exact dishonesty
the brief warns against.

`apps/ios/Signing/Dossier.storekit` is a **local** StoreKit configuration. The
simulator serves products from it. No Team ID, no App Store Connect, no paid
account, no network.

**What it genuinely proves**, under `SKTestSession` in the iOS test target:

- The product ids the app asks for match the ids the catalogue derives, so no
  tier is silently unbuyable.
- `purchase` returns a `SignedTransaction` whose JWS is well-formed, and returns
  `.cancelled` / `.deferred` for those outcomes rather than a record.
- The transaction is **still unfinished** after a failed grant, and finished
  after a successful one — the property §5.2 turns on, asserted against
  StoreKit's own bookkeeping rather than against our belief about it.
- An Ask-to-Buy transaction, once approved, arrives through the
  `Transaction.updates` listener.
- Re-submitting the same transaction converges instead of double-granting.

**What it does not prove, and cannot:**

- **Nothing about the real App Store.** `SKTestSession` signs its transactions
  with a *local* test certificate, not Apple's production chain. The server's
  pinned-root verification therefore **rejects a simulator JWS by design** — and
  that is the correct behaviour, not a bug to work around. The two halves are
  proved separately, and §6.1 is how the server half gets a positive path at
  all.
- That a real purchase clears. That needs an App Store Connect product, a paid
  Team ID and a signed build on real hardware.
- That App Store Server Notifications arrive and parse, which needs a
  configured, reachable notification URL.
- That the price ladder in App Store Connect matches this catalogue. Nothing in
  this repo can see App Store Connect.

**A real App Store purchase remains a human's**, like every other device-gated
item in this fleet. The App Group is unprovisioned for the same reason.

### 6.1 The server verifier gets a positive path — a throwaway CA

`spec-DOS-auth-billing.md` records that the webhook verifier has **no
positive-path test**: "producing a payload that satisfies this needs an
Apple-signed document or a generated CA, and this gate has neither." Every
refusal is tested; nothing has ever proved it *accepts*.

That is not good enough for an item whose entire claim is that verification is
real. **A verifier tested only on refusals could be `return false` and pass every
test** — which is the repo's own rule, stated in `CLAUDE.md`: prove an instrument
can produce both answers before believing either.

So the test generates its own three-certificate chain (root → intermediate →
leaf) with `openssl` into a temp dir at `beforeAll`, signs a transaction payload
ES256 with the leaf key, and pins **the generated root's** fingerprint through
`JwsAppleWebhooks`' existing constructor argument — which already takes
`rootFingerprints` rather than reading env directly, so no production code
changes to make this testable.

- No new dependency, so no lockfile churn on a branch that has to rebase.
- No committed key: the chain is generated per run and thrown away. Nothing here
  is a credential to anything.
- Hermetic in the sense BP §15 means — no network, no Docker, no service.
- If `openssl` is absent the test **fails** naming what is missing. It does not
  skip. A skip reported as a pass is the failure mode this repo has already
  closed twice.

This proves the chain walk, the validity windows, the root pin, the bundle
assertion, the environment assertion and the `ieee-p1363` signature encoding all
accept a well-formed document — and, with the same generator producing a bad
one, still refuse. It proves nothing about Apple's real chain, which remains
§6's boundary.

## 7. The four failure paths

The brief names these as the feature, and they are treated as such.

| Path | What happens | Where it is proved |
|---|---|---|
| **User cancels** | `.userCancelled` → `.cancelled`. Nothing is submitted, nothing is finished, the screen returns to the offer. No error is shown: cancelling is a decision, not a failure. | `SKTestSession`, dialog cancel |
| **Deferred (Ask to Buy)** | `.pending` → `.deferred`. The paywall shows the warn frame, says nothing has been charged, and **removes** the Subscribe button. The approval arrives later through `Transaction.updates` and grants without the app being on that screen. | `SKTestSession` with `askToBuyEnabled`, then `approveAskToBuyTransaction` |
| **Network dies mid-purchase** | Apple has the money; the POST fails. Transaction **left unfinished**. The "not confirmed yet" frame says the purchase is held and will apply itself. Retry on tap, on next launch, and on the next `updates` delivery. | Transport stubbed to throw; assert the transaction is still in `Transaction.unfinished` |
| **App killed between purchase and grant** | Identical mechanics, and this is why the two are one design. Next launch drains `Transaction.unfinished` and resubmits before the paywall renders. | Simulate by never granting, discarding the store, and re-running the drain against a working transport |

The invariant behind all four: **the transaction is finished at exactly one
moment — after the server has granted.** A purchase that succeeded at Apple and
failed to grant here is always recoverable, because Apple keeps redelivering it
until it is finished, and nothing finishes it early.

## 8. Acceptance criteria

| # | Criterion | Evidence |
|---|---|---|
| AC1 | The tap reaches `StoreKitSubscriptions.purchase` | `SKTestSession` sees the product bought |
| AC2 | The entitlement is granted only after **server** verification | No expression in `apps/ios` constructs an `EntitlementRecord`; asserted by a source-level test |
| AC3 | The server verifies with a pinned Apple chain and rejects everything else | Refusal-path tests: bad root, wrong alg, expired cert, broken chain, wrong bundle, wrong environment |
| AC3b | The verifier **accepts** a well-formed document — it is not `return false` | Generated-CA positive-path test (§6.1) |
| AC4 | A sandbox transaction cannot grant in production | `assertEnvironment` refusal test |
| AC5 | Each of the four failure paths behaves as §7 says | `SKTestSession` suite |
| AC6 | Re-submitting one transaction grants once | `apply` idempotency test through the new endpoint |
| AC7 | One entitlement — the plan list is unreachable for an entitled caller | Existing `purchaseOffer` tests, plus a new assertion that the endpoint's response drives the paywall |
| AC8 | Restore purchases exists and submits to the server | `SKTestSession` restore test |
| AC9 | A record bound to another fleet is refused, and an account can still claim it | `bindToFleet` tests |
| AC10 | The Nest container boots with the new provider wired | Container boot test (§10) |

## 9. Gates this change is exposed to

**The Swift gate must be cold.** This changes a public API in `dossier-kit`,
which every other target links. Swift mangles default-argument presence into a
memberwise init's signature, so a stale object file fails at *link* time naming
an init that still reads correctly — it has fired four times in this repo. And
`rm -rf .build` at the repo root deletes nothing, because no such path exists:

```bash
rm -rf apps/macos/.build packages/dossier-kit/.build packages/typefaces/.build
```

`swift test` prints `Test run with 0 tests in 0 suites passed` beside the real
XCTest counts; the counts are read by grepping `Executed [0-9]+ tests`, never off
the tail.

## 10. The API change, named

Per the fleet rule that an `apps/api` change is named in the spec and kept
minimal. Four files were planned; **three changed**, and the fourth is worth
recording as a thing that turned out not to be needed:

| File | Change |
|---|---|
| `billing.webhooks.ts` | `verifyTransaction` on the existing `JwsAppleWebhooks`, behind the same `verifyJws`; `assertEnvironment` added |
| `billing.controller.ts` | `POST v1/billing/apple/transaction` |
| `billing.service.ts` | `redeemAppleTransaction`; `bindToFleet` hardened; `claimForAccount` added |
| ~~`billing.module.ts`~~ | **No change.** The route injects `APPLE_WEBHOOKS`, which the global `PersistenceModule` already provides and already binds to this class. A new provider would have been a second verifier. |

The verifier was **not** extracted into a separate `AppleJwsVerifier` class as the
plan proposed. Adding the method to the class that already owns the policy
achieves the same property the extraction was for — one implementation of "is
this transaction real", not two — with no moved code, so the existing refusal
suite continues to cover the untouched original.

### 10.1 The Nest DI gate already existed

The brief and the fleet's standing instruction both say Nest DI "has bitten this
repo twice and no gate covers it." **The second half is out of date.**
`apps/api/src/app.module.spec.ts` boots the real `AppModule` through
`NestFactory.create`, and four items have since added a case to it — it is the
established place for this check, and its own header already reasons that
`@nestjs/testing` is not a dependency and adding one would touch the lockfile.

So this item added its case there rather than building a second harness. The
first attempt did build one, and it failed: a hand-rolled module importing
`PersistenceModule.forRoot()` and `BillingModule` cannot resolve
`DeviceCredentialGuard`, because `PairingSecrets` comes from the **global**
`SecretsModule` that only the real root module imports. Booting a model of the
container proved something about the model. That is the argument for the real
one, and it is why the case now asserts:

- `BillingController` instantiates, so the guard resolved both of its
  dependencies out of the two different global modules that hold them;
- `APPLE_WEBHOOKS` resolves to something whose `verifyTransaction` **answers**
  when called — the `DOS-fleet-link-surface` shape, where a port gains a method
  and `app.get` proves a binding exists while saying nothing about its shape.

## 11. Found in passing

- **Fixed, because it is a money hole in code this item opened:** the webhook
  verifier did not check `environment`, so a sandbox notification — genuinely
  Apple-signed, genuinely for our bundle — would grant a production entitlement.
  The realistic trigger is a misconfigured sandbox notification URL rather than
  an attacker. Closed by §5.4's shared `assertEnvironment`.
- **Not fixed, reported:** `spec-DOS-ios-shell.md` has no §11.5, yet the brief
  and the LEDGER both cite one. The content is at §11. Left alone — the LEDGER
  is not this item's to edit.
- **Not fixed, reported:** `bindToFleet` had no production callers before this
  item, and `admin.service.spec.ts` reaches into it to build fixtures. Wiring it
  means its behaviour is now load-bearing in production for the first time.
- **Corrected, not fixed:** the "no gate covers Nest DI" claim above. See §10.1.
- **Worked around, reported:** `xcodegen` 2.45.4 accepts `storeKitConfiguration`
  on a scheme and emits
  `<StoreKitConfigurationFileReference identifier="../../Signing/Dossier.storekit">`,
  which resolves against neither the project directory nor the scheme directory
  to a file that exists — the real one is at `apps/ios/Signing/Dossier.storekit`.
  Removed from the scheme; `SKTestSession(configurationFileNamed:)` reads the
  configuration from the **test bundle**, where it is a resource, so the suite is
  unaffected. What is lost is only the convenience of running the app by hand in
  the simulator with products loaded, which is a human's task on a branch that
  cannot sign a build anyway.
- **Measured, not a defect:** `Transaction.unfinished` is eventually consistent.
  Two purchase-suite cases read it once, immediately, and were asserting the
  timing rather than the behaviour; both now poll with a bounded deadline and
  fail by name if nothing arrives.
- **Not this item's to fix:** `PaywallScreen`'s "Use my own endpoint instead"
  is still an empty closure, on every frame. It belongs to the bring-your-own
  endpoint work, not to the till.

## 12. Deferred children

- **Server-to-server verification against the App Store Server API.** The
  endpoint trusts the JWS's own signature, which is what Apple designs it for.
  Calling `GET /inApps/v1/transactions/{id}` as a second opinion needs an App
  Store Connect API key and therefore a paid account. Not blocked on design;
  blocked on a credential.
- **Subscription management deep link.** `.entitled` names App Store settings as
  the place to manage; it does not open it.
- **A real-device purchase run.** Human, credential-gated, and named in §6.
