# spec-DOS-auth-billing — OTP, Stripe, StoreKit, one entitlement

**Brief:** [`docs/features-to-triage/DOS-auth-billing.md`](../features-to-triage/DOS-auth-billing.md)
**Surface:** web · ios · api · contract
**Status:** In review
**Branch:** `feature/DOS-auth-billing`

---

## 1. What already exists, and what this does not rebuild

The brief warns that the scaffold already carries an email-code auth module. It
does, and it is complete:

| Already built | Where |
|---|---|
| `POST /api/auth/request-code` — 6-digit `crypto.randomInt`, HMAC-stored, 10-min TTL, 3/email/hour, no existence leak | `apps/web/app/api/auth/request-code/route.ts` |
| `POST /api/auth/verify` — `timingSafeEqual`, 5 attempts, find-or-create, mint session | `apps/web/app/api/auth/verify/route.ts` |
| Access JWT (HS256, iss/aud/exp pinned) + rotating hashed refresh token | `apps/web/lib/auth-server.ts` |
| `me` / `refresh` / `signout` / non-production `dev-login` | `apps/web/app/api/auth/*` |
| The sign-in-code email | `apps/web/emails/sign-in-code.tsx` |

**Nothing in that list is rewritten.** BP §9 is already satisfied by it. What is
missing is the *screen* — `app/login/page.tsx` is an unstyled scaffold with bare
`<input>`s and a `process.env.NODE_ENV` branch in client code, which BP §24 and
CP §6.9 both forbid — and everything downstream of being signed in. So the OTP
half of this item is **one page rebuilt against the mock**, not an auth module.

The second thing that already exists is the seam this item was written to fill:

```ts
// apps/api/src/pairing/ports.ts
export interface Entitlements { forFleet(fleetId: string): Promise<CloudEntitlement>; }
// apps/api/src/persistence/persistence.module.ts
class NoEntitlements implements Entitlements { /* always: no subscription */ }
```

`DevicesService` already renders the cloud fleet row and the dispatch guard's
cloud refusal from it. Replacing `NoEntitlements` with something real is what
turns a subscription into cloud access, and it is the whole integration surface
on the API side.

## 2. The one entitlement, stated

The product sells the same thing twice through two tills that cannot see each
other. Apple will not permit Stripe inside the app; Stripe is the only sane till
on the web. The brief's requirement is that these reconcile to **one**
entitlement and that the same entitlement is never sold twice.

**Decision: the subject of an entitlement is the ACCOUNT, never the device and
never the fleet.** A device is a thing you pair; an account is a thing you buy
with. Keying on the fleet would make "subscribe on iPhone, use on the web" false
by construction, which is acceptance criterion 1.

**Decision: `packages/contract/src/entitlement.ts` owns the vocabulary.** This is
the ORCHESTRATOR's device-model arbitration applied in advance rather than after
a duplicate-key reproduction: plan ids, prices, entitlement state and the
reconciliation rule are defined once and imported by `apps/api`, `apps/web` and
(via a shared fixture) `packages/dossier-kit`. No second `Plan`, no second
`Entitlement`, no second money type — `Cents`, `formatMoney` and `MAX_LIMIT_CENTS`
are imported from `./budget`, exactly as `./ledger` does.

### 2.1 Open question 1 — which side wins when both are active

The brief leaves this open. **Answer: the one that expires latest, and on a tie,
Apple.**

The reasoning is about who can be refunded, not about who is senior. Both sources
can be revoked, but they revoke on different clocks and only one of them can be
revoked *by a third party without telling us first* — Apple refunds through its
own support channel and notifies us afterwards via `REFUND`. Picking "latest
expiry" means a user who double-subscribed keeps the access they actually paid
for until the last day either receipt covers, which is the only answer that never
takes away something already bought. The Apple tie-break exists so the rule is
total: two records expiring in the same millisecond must resolve deterministically
or the reconciliation is not a function.

`reconcile()` returns the winner **and** every other live record as
`alsoActive`, so the UI can say "you are also subscribed on the App Store" rather
than silently ignoring money.

### 2.2 Open question 2 — do quarterly and annual exist on both paths

**Answer: yes, both.** This is not a judgement call — the mocks decide it.
`dossier-web-mock.html` draws Monthly / Quarterly / Annual, and
`dossier-ios-mock.html` draws the same three at the App Store prices. Building
web-only tiers would contradict a mock, which the fleet rules forbid.

### 2.3 Never sold twice, made structural

A boolean `isEntitled` next to a `<Subscribe>` button is the shape that sells the
same thing twice — nothing stops a caller rendering the button anyway. So the
contract does not return a boolean. `purchaseOffer()` returns a discriminated
union in which **the case carrying the plans to buy does not exist when the
caller is entitled**:

```ts
type PurchaseOffer =
  | { kind: 'offer'; plans: PlanOffer[] }                 // only when unentitled
  | { kind: 'entitled'; entitlement: Entitlement; manageAt: ManageTarget }
  | { kind: 'manage-elsewhere'; entitlement: Entitlement; manageAt: ManageTarget };
```

`manage-elsewhere` is the case that matters for the cross-till problem: a user
entitled through Apple who opens the web pricing page is shown their status and
told to manage it in the App Store, because Stripe cannot cancel an Apple
subscription and charging them again would be selling it twice. This is the same
discipline as `MeterStyle` having no red case — a rule the type will not let you
break.

### 2.4 Prices, and the +15% that is not exactly 15%

From the mocks, verbatim:

| Plan | Web (Stripe) | App Store (StoreKit) | Uplift |
|---|---|---|---|
| Monthly | `$12.00` | `$13.80` | 15.00% |
| Quarterly | `$33.00` | `$37.90` | 14.85% |
| Annual | `$120.00` | `$138.00` | 15.00% |

Quarterly is `$37.90` in the mock, not the `$37.95` that exact +15% gives. The
mock is authoritative on behaviour, so **`$37.90` ships** and the contract
records the real uplift per plan rather than computing it from a constant. The
invariants the test enforces are the ones that are actually load-bearing: the
App Store price is never below the web price, and the uplift is within
`[14%, 16%]` — a band, because App Store price points are a rounded ladder and a
hard equality would fail the moment a real price point is chosen. **Flagged for
the orchestrator:** if `$37.90` was a typo for `$37.95`, fix the mock and the
catalogue together; this spec is not the place to silently correct a mock.

The disclosure runs both ways and both directions are in the mocks — the web
pricing card reads `$13.80 on the App Store` and the iOS card reads
`$12 on the web. The difference is Apple's cut.` — so the catalogue carries a
`crossPlatformNote` per plan per platform rather than either client composing it.

### 2.5 The free tier is not a tier

A lapsed subscription degrades to free, and free means **your own Macs still
work**. That is already true structurally and this item must not break it: the
dispatch guard refuses `cloud` and every Mac target is decided by reachability
alone, with no entitlement input (`decideDispatch` in `packages/contract/src/dispatch.ts`).
The regression test is a dispatch to a Mac succeeding while entitlement is
`lapsed` — a test that would fail loudly if anyone ever threaded entitlement into
the device branch.

`CLOUD_UNAVAILABLE_NOTE` moves from a string literal in `persistence.module.ts`
into the contract, because three surfaces now render it and a user who checks two
clients must not read two claims (the same rule that made `LEDGER_BASIS_NOTE` a
constant).

## 3. The state machine

An entitlement record is what one till told us. Its status is derived, never
stored — a stored `active` is a lie the moment the clock passes it.

```
                  ┌── revokedAt set (refund / chargeback / REVOKE) ──► revoked
record ──►  now < currentPeriodEnd                        ──► active
            now < currentPeriodEnd + GRACE  (billing retry) ──► grace
            otherwise                                      ──► lapsed
```

- **`grace`** exists because both tills retry a failed payment for days before
  giving up (Stripe `past_due`, Apple `billingRetry` / `gracePeriodExpiresDate`).
  Cutting cloud access off the instant a card bounces would refuse runs to people
  whose banks are simply slow. Grace is entitled.
- **`revoked` is terminal and beats the clock.** A refund inside a paid period
  must remove access immediately — acceptance criterion 4 — so `revokedAt` is
  checked before `currentPeriodEnd` and no later notification can un-revoke a
  record. A genuine resubscription writes a *new* record.

## 4. Webhooks

APPS-00 § API assigns "Stripe and StoreKit webhooks" to `apps/api`, so both live
there, in one `BillingModule`.

Both obey CP §4 A08 / BP §11 without exception:

1. **Signature verified before the body is parsed.** Stripe: raw bytes +
   `stripe-signature`, constant-time, with a timestamp tolerance so a captured
   payload cannot be replayed a day later. Apple: the JWS `x5c` chain verified to
   Apple's root, `signedPayload` decoded only after the chain validates. Nest is
   already `bodyParser`-global, so the billing controller declares
   `rawBody: true` at bootstrap and reads `@RawBody()`.
2. **Idempotent by the provider's own event id**, held in Redis for 24h. Both
   providers retry on any non-2xx and on timeout; without this a retried
   `REFUND` after a successful `SUBSCRIBED` reorders into permanent revocation.
3. **Ack fast, then work.** Apple's timeout is short and its retry schedule is
   punishing.
4. **Never trust the body for identity.** The account a purchase belongs to comes
   from Stripe's `client_reference_id` / customer mapping, or Apple's
   `appAccountToken` — both of which *we* set at purchase time. A body field
   naming an account id would be an IDOR with a signature on it.

### 4.1 How an App Store purchase finds an account

`appAccountToken` — a UUID we generate and attach to the StoreKit 2 purchase —
comes back on every transaction and every server notification for that
subscription. That is the mechanism that makes criterion 1 true.

The honest edge case, handled rather than assumed away: a purchase made before
the phone has an account has **no** token. Such a record binds to its
`originalTransactionId` and entitles the fleet that presented it, and can be
adopted by an account later (`adoptUnboundRecord`). It is deliberately not
possible for a second account to adopt a record already bound to a first.

### 4.2 The account ↔ fleet link

`Entitlements.forFleet(fleetId)` is the existing port and its signature does not
change. Behind it, entitlement is keyed by account, so one link is required:
`FleetAccountLink { fleetId, accountId, linkedAt }`, written when an
authenticated web account links a fleet.

**This item owns that link**, and says so here so `DOS-cloud-sync` consumes it
rather than defining a second one — this is the device-model arbitration
recurring, pre-empted. `DOS-cloud-sync` owns *claiming reports* and *syncing
settings*; both are facts about an already-linked account.

## 5. Acceptance criteria

| # | Criterion | Where it is proved |
|---|---|---|
| A1 | Subscribing on iOS grants cloud access on the web without a second purchase | `entitlement.test.ts` reconciliation + `billing.service.spec.ts` Apple notification → `forFleet` available |
| A2 | An entitled user is shown status, never a purchase button | `purchaseOffer` has no plans in the entitled cases; web `/pricing` renders from it |
| A3 | A lapsed subscription degrades to free; own Macs still work | dispatch-to-Mac test under `lapsed`; cloud refused with the stated reason |
| A4 | Refunds and Apple notifications revoke entitlement | `REFUND` / `REVOKE` / Stripe `charge.refunded` → `revoked`, terminal |
| A5 | iOS shows the +15% price; the web price is disclosed (and vice versa) | catalogue tests + the cross-platform note rendered on both pricing surfaces |
| A6 | OTP sign-in matches the mock and holds BP §9 | the rebuilt `/login`, existing route tests unchanged |
| A7 | One vocabulary — no second plan, entitlement or money type | barrel export + `tsgo` across the workspace |

## 6. Design rules this touches

- `/pricing` and `/login` each spend **one** proof-red filled moment: the
  `Subscribe` button and the `Continue` button respectively, as the mocks draw
  them. The entitled state of `/pricing` has **no** red fill — there is nothing
  to buy, and a status is not a call to action.
- The status chip is `chip-ok` (`Subscribed · monthly`) or a plain chip
  (`No subscription`), never `--info`: `--info` marks provenance only.
- No dark terminal block anywhere on these surfaces — no run executes here.
- Prices are exact amounts, not bands. The **cost band** rule governs run
  estimates; a subscription price is a fact and `formatMoney(..., 'exact')`.
- Every number is mono (DESIGN.md §3), including the OTP digits.

## 7. Deliberately out of scope

- **The iOS paywall view.** `apps/ios` is one `App.swift`; `DOS-ios-shell` owns
  tabs, tokens, fonts and networking, and `DOS-ledger` and `DOS-keys-budgets`
  both deferred their phone views for the same reason. This item follows that
  precedent exactly: the *rules* land in `packages/dossier-kit` pinned to the TS
  side by `entitlement.fixtures.json`, so the view is later a view over a tested
  model. Filed as a deferred child.
- **Credits.** `DOS-credits` is gated on this and stays gated.
- **Proration, plan switching, promo codes.** Not in the mocks, not in the brief.
- **The admin console's subscription screens.** `DOS-admin`, separate trust domain.
