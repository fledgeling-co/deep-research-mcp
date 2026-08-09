# spec-DOS-fleet-account-link — the screen that calls the endpoint

**Brief:** [`docs/features-to-triage/DOS-fleet-account-link.md`](../features-to-triage/DOS-fleet-account-link.md)
**Surface:** web · api · contract · macos (model only)
**Status:** In review
**Branch:** `feature/DOS-fleet-account-link`
**Deferred by:** [`spec-DOS-auth-billing`](spec-DOS-auth-billing.md) §10

---

## 1. What exists, and the one thing that does not

`DOS-auth-billing` built the link and tested it. Verified at this branch's base:

| Already built | Where |
|---|---|
| `POST /v1/billing/link`, `InternalSignatureGuard`, `LinkFleetDto{fleetId, accountId}` | `apps/api/src/billing/billing.controller.ts:89` |
| `BillingService.linkFleet` → `links.link` + `entitlements.adoptFleetRecords` | `billing.service.ts:149` |
| `FleetLinkStore` port, Mongo + memory stores, `{fleetId}` unique index | `billing/ports.ts:98`, `persistence/billing.*.stores.ts`, `billing.schemas.ts:57` |
| `recordsForFleet` reads `links.accountFor(fleetId)` — the link is what makes a fleet entitled | `billing.service.ts:159` |
| The BFF pattern that signs a web → api hop from **session** identity | `apps/web/app/api/billing/checkout/route.ts` |
| `resolveBrowserOwner()` → `{ id, fleetId }`, resolved through `apps/api` from the httpOnly credential | `apps/web/lib/devices.ts` |

Grepped across `apps/` and `packages/`: **nothing posts to `/v1/billing/link`.** The
endpoint has no caller, which is the item.

## 2. The two identities, and why neither comes from the body

The API's DTO takes `fleetId` and `accountId` in the body, which is correct
*there* — it sits behind `InternalSignatureGuard`, so the only caller that can
reach it is a process holding `INTERNAL_BILLING_SECRET`. The security question
this item answers is what that process is allowed to put in those two fields.

**Decision: the BFF route takes no body at all.** Both identities are proven, not
asserted:

- `accountId` ← `getSession().userId`. A route that accepted an account id would
  let any signed-in user attach a fleet to someone else's account (BP §9 IDOR),
  which is the rule `/api/billing/checkout` already states in its own header.
- `fleetId` ← `resolveBrowserOwner()`, which resolves the browser's httpOnly
  device credential through `GET /v1/fleet`. A route that accepted a fleet id
  would be strictly worse than the account case: a signed-in user could name
  **any** fleet and take over the machines — and the subscription — of a stranger
  who never paired with them.

That is the same pairing of proofs `POST /api/reports/claim` already requires,
and for the same reason: the session proves who the account is, the device
credential proves the caller is a member of the fleet that is moving.

## 3. The bug this item has to fix before the screen is safe

`MongoFleetLinkStore.link` is an unconditional `$set`:

```ts
await this.model.findOneAndUpdate({ fleetId }, { $set: { accountId, linkedAt } }, { upsert: true })
```

The port's own doc says *"Idempotent. Relinking a fleet to the same account is a
no-op."* It is silent on relinking to a **different** account, and the code
allows it. The brief's acceptance criterion says it must not:

> Linking is idempotent and cannot attach a fleet already owned elsewhere.

This is not theoretical. A fleet is a set of paired devices, and pairing is how it
grows — two people can both hold a credential for one fleet. Today:

1. Alice links fleet F to her account and subscribes. `accountFor(F) === alice`,
   so `recordsForFleet(F)` reads Alice's entitlements and F has cloud.
2. Bob, paired to the same F, signs into his own account and links.
   `accountFor(F) === bob`.
3. `recordsForFleet(F)` now reads Bob's records. Alice's subscription record was
   **not** moved (`adoptFleetRecords` refuses a record already bound elsewhere),
   so it is still Alice's — and it no longer entitles the fleet she bought it for.

Alice keeps paying and loses cloud access, silently. Shipping a screen that
invokes this is shipping the reproduction.

**Decision: `link` becomes a claim, not a set.** First writer wins, and the write
is atomic in one round trip:

```ts
{ $setOnInsert: { fleetId, accountId, linkedAt: Date.now() } }, { upsert: true, new: true }
```

`$setOnInsert` writes only on insert, so the returned document is always the
*incumbent*. Comparing its `accountId` to the caller's yields the outcome without
a second read — which matters, because `findOne`-then-`update` is exactly the
race CP §6.3 names and the `{fleetId}` unique index means the loser of a genuine
tie is resolved by the index rather than by application order.

## 4. The vocabulary, in the contract

Three surfaces render this (the web page, the API's response, the Mac's settings
model), so it is defined once in `packages/contract/src/entitlement.ts` beside the
entitlement rules it decides. Same reasoning that moved `CLOUD_UNAVAILABLE_NOTE`
there: a user who checks two clients must not read two claims.

```ts
export type FleetLinkState = 'unlinked' | 'linked' | 'owned-elsewhere';

export type FleetLinkOutcome =
  | { kind: 'linked'; adopted: number }
  | { kind: 'already-linked'; adopted: number }
  | { kind: 'owned-elsewhere' };
```

**`owned-elsewhere` carries no `adopted` field, and that is deliberate.** It is
the `PurchaseOffer` discipline applied again: the case that did not do the thing
does not carry the thing's result. An `{ kind: 'owned-elsewhere', adopted: 0 }`
reads to a careless caller as "linked, nothing to adopt", and a caller that
destructures `adopted` off the union without narrowing will not compile.

**The state is a relation, never an identifier.** `linkStateFor(fleetId,
accountId)` answers `owned-elsewhere`; it never returns the other account's id.
The UI has to render "these machines belong to another account" and has no use
for *which* — and returning it would leak one user's account id to another's
browser through a route that is otherwise clean.

`FLEET_LINK_TAKEN_NOTE` is the single stated reason, exported alongside, for the
same reason `CLOUD_UNAVAILABLE_NOTE` is a constant.

## 5. Reading the state without writing it

The page must render before the user presses anything, so it needs a read. It
cannot be a `GET`: `InternalSignatureGuard` signs the raw **body**, so a GET
signs the empty string — a static, replayable signature that authorises nothing
in particular. A signed body is the authorisation.

**Decision: `POST /v1/billing/link/status`, signed body `{fleetId, accountId}`,
returns `{ state: FleetLinkState }`.** A POST that reads is in-house idiom rather
than an invention — `POST /v1/dispatch/preflight` is a pure read done as a POST
for exactly the same reason (the identity it needs travels in the body).

This is **not** a second link endpoint. Criterion A4 is about where the link is
*defined and written*; `linkFleet` remains the only writer, and `link/status`
cannot write.

## 6. The surface

The mock draws no fleet-link control anywhere — the brief says so ("no screen
calls them"). `design/mocks/html/dossier-web-mock.html` is authoritative on which
surfaces exist, so this composes from the mock's own vocabulary rather than
inventing a page, exactly as `DOS-auth-billing` did for the entitled `/pricing`
state.

**Decision: `/claim`.** Three reasons, in order of weight:

1. It is the mock's designated upgrade moment. Its panel reads *"You have been
   running without an account. These 14 reports are stored against your device id
   and can move to this account now."* A fleet attached to a device id rather
   than an account is the same sentence about a different object.
2. It is the only surface in the app that already holds **both** proofs §2
   requires. Every other candidate has a session or a credential, not both.
3. `/devices` is a live fleet view whose red is spent and whose job is
   reachability. A billing relationship on it would be a second subject.

**The link is its own control, not folded into `Claim all N`.** Two writes with
two different failure modes — a fleet can be refused while reports claim fine,
because the reports belong to the device and the device credential proves it —
and a single button could not report that honestly. It also keeps
`/api/reports/claim` untouched.

### 6.1 States

| Link state | What `/claim` renders |
|---|---|
| `unlinked` | A panel: the copy from §6, and a **ghost** `Attach these machines` button. |
| `linked` | `chip-ok` `Machines attached`, and a line saying budget notices can reach this account. No control. |
| `owned-elsewhere` | A `notice` stating `FLEET_LINK_TAKEN_NOTE`. No control, no retry — retrying cannot succeed. |
| device or session missing | Unchanged. The existing `Missing` component already names which half is absent. |

The panel renders in **both** the `total === 0` and `total > 0` branches. The
zero branch is the one that matters most and is the easiest to miss: a fleet with
nothing to claim still needs linking, and that is precisely the fleet whose budget
notices report `unaddressable` today.

### 6.2 Accent budget

`/claim`'s one proof-red fill is `Claim all N` and stays that way. The attach
control is `btnGhost`. Attaching is a consequence of having signed in, not the
page's headline action, and a second filled red on one viewport is the rule
DESIGN.md is checked on. `owned-elsewhere` is a `notice`, not a red bar — it is a
statement about ownership, not a breach.

## 7. Budget notices — closing the loop the brief exists for

`deliverBudgetNotice` resolves recipients by *claimed reports* and its own comment
says why:

> The fleet-to-account link is currently indirect: an account that has claimed
> reports from a fleet is the only account this app knows about for it.
> `DOS-auth-billing` owns the direct link, and until it lands a fleet that has
> claimed nothing has no addressable owner.

It has landed. **Decision: `apps/api` resolves the owner and sends it.** The link
lives in the API's store, the API already decides a notice is owed, and having the
web re-derive an owner it cannot see would be a second link by another name.

- `BudgetNotification` gains an optional `accountId`.
- The notifier resolves it through the existing `FleetLinkStore.accountFor`.
- `deliverBudgetNotice` mails the linked account **union** the accounts that have
  claimed reports, de-duplicated by user id, and reports `unaddressable` only when
  both are empty.

Union rather than replacement: a fleet that claimed reports but never linked is
addressable today and must not stop being addressable. This is additive.

## 8. The macOS half

The Mac cannot link — it holds a device credential and has no account session, and
inventing one would contradict "an account is an upgrade, not a precondition"
(APPS-00). What it can do is stop *claiming* something that may be false: the
Settings copy reads "Keys, budgets and device names sync to **your account**",
which is a claim about a fleet that may have no account.

**Decision: the model lands in `packages/dossier-kit`, pinned to the TypeScript
side by `fleet-link.fixtures.json`; the view is a deferred child.** This is the
precedent `DOS-auth-billing` set for the iOS paywall and `DOS-ledger` and
`DOS-keys-budgets` set before it, taken for the same reason: the row needs a
networking path into the Mac shell that `DOS-macos-shell` owns, and the decisions
worth getting wrong — what the three states are, what each says — are testable
now, so the view is later a view over a tested model.

## 9. Acceptance criteria

| # | Criterion (brief) | Where it is proved |
|---|---|---|
| A1 | A signed-in user can attach an unlinked fleet and see it in their account | `billing.service.spec.ts` link → `accountFor`; `claim/page` renders `linked`; e2e `attaches an unlinked fleet` |
| A2 | Linking is idempotent | Re-link to the same account → `already-linked`, one row, `linkedAt` unchanged |
| A3 | Cannot attach a fleet already owned elsewhere | Second account links → `owned-elsewhere`, incumbent untouched, nothing adopted |
| A4 | After linking, a budget notice resolves a recipient rather than `unaddressable` | `budget-notices.test.ts`: a fleet with **zero** claimed reports and a linked account emails 1, `unaddressable: false` |
| A5 | Exactly one link endpoint exists | `linkFleet` is the only writer; grep for a second is in the report |
| A6 | Neither identity comes from the request body | Route tests: a body naming another fleet/account is ignored, not honoured |

### 9.1 The brief's open question

> What happens to reports already claimed against the device id.

**Nothing.** Claiming moves `Report.userId`; linking writes a `FleetLink` row.
They share no field and neither reads the other's. A user who claimed reports last
month and links today keeps every claim, and the linked account is added to the
notice audience rather than replacing the claimed-report audience (§7). Pinned by
a test that claims, then links, then asserts both.

## 10. Deliberately out of scope

- **Unlinking.** Not in the brief, not in the mocks, and a destructive billing
  operation with no designed surface. `owned-elsewhere` is stated, not resolved —
  a support action, which is `DOS-admin`'s trust domain.
- **The macOS Settings row.** §8, deferred child.
- **Linking from iOS.** Same reason as the Mac, plus `apps/ios` is still a shell.
- **A Stripe billing-portal link.** Still `DOS-auth-billing`'s open deferral.
