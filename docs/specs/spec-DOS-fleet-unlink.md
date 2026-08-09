# spec-DOS-fleet-unlink — a route out of `owned-elsewhere`

**Brief:** [`docs/features-to-triage/DOS-fleet-unlink.md`](../features-to-triage/DOS-fleet-unlink.md)
**Surface:** api · web · contract
**Status:** In review
**Branch:** `feature/DOS-fleet-unlink`
**Deferred by:** [`spec-DOS-fleet-account-link`](spec-DOS-fleet-account-link.md) §13, finding 4

---

## 1. What exists, and the door that has no handle

`DOS-fleet-account-link` made linking a claim. Verified at this branch's base:

| Already built | Where |
|---|---|
| `link` as `$setOnInsert` + `{fleetId}` unique index — first writer wins | `persistence/billing.mongo.stores.ts:98` |
| `FleetLinkStore.link` returning `FleetLinkClaim`, not void | `billing/ports.ts:102` |
| `linkStateFrom`, `stateOfOutcome`, `FLEET_LINK_TAKEN_NOTE`, the outcome union | `packages/contract/src/entitlement.ts:476-565` |
| `POST /v1/billing/link` and `POST /v1/billing/link/status`, both behind `InternalSignatureGuard` | `billing.controller.ts:102,120` |
| The BFF hop that proves both identities from session + device credential | `apps/web/lib/billing-link.ts`, `app/api/billing/link/route.ts` |
| `/claim`'s three-state panel, `owned-elsewhere` among them | `app/claim/fleet-link-panel.tsx` |

That fix was correct and it is the reason a person can now be stuck. `owned-elsewhere`
is stated honestly and **nothing acts on it**. There is no `release`, no `unlink`, no
delete of a `FleetLink` row anywhere in the repo — grepped across `apps/` and
`packages/`. A wrong attach, a shared machine, an inherited Mac or a typo'd account
at setup is permanent from the user's side.

## 2. The asymmetry is the feature

One sentence carries the whole security property:

> **The incumbent can release a fleet they hold. The claimant cannot take one.**

Everything below is an argument about how to build that without weakening it, because
the tempting implementations all weaken it in the same way.

## 3. The trap, named precisely

The brief warns against implementing release as "link, but overwrite". It is worth
being exact about why, because the dangerous version does not look like an overwrite.

`link` was an unconditional `$set` and the second person to press took the fleet.
A `release` that deletes the row **without checking who is asking** is that same
takeover in two steps rather than one: Bob releases Alice's fleet, then links it to
himself, and `recordsForFleet` reads Bob. The refusal `DOS-fleet-account-link` built
becomes a speed bump.

**Decision: the caller's account id is in the delete FILTER, not in a check around
it.** One atomic round trip, and the authorisation is the query:

```ts
await this.model.findOneAndDelete({ fleetId, accountId }).lean<FleetLinkDoc>().exec();
```

A row comes back only if the caller held it. This is the same discipline as
`adoptFleetRecords`, whose own comment says `accountId: null` is in the filter rather
than checked afterwards because "a post-fetch check would be one refactor away from
letting an account adopt a subscription already bound to someone else". Read-decide-
delete is the check-then-act CP §6.3 names; the filter form cannot be loosened by
accident because there is no branch to loosen.

When nothing is deleted, one further **read** distinguishes "there was no link" from
"somebody else holds it". It runs only on the refusal path, it writes nothing, and the
worst a race can do is report `not-linked` for a row deleted a millisecond earlier —
which is true by the time it is said.

## 4. What happens to records adopted at link time

The brief asks for this to be decided and argued rather than guessed. Three candidate
answers: they move back, they stay, or release is refused while any exist.

**Decision: they move back — but only the ones adoption actually moved.**

The case that decides it. A fleet is a set of paired devices; an office iPad is in one.
Bob buys a subscription on that iPad before it has any account, so the record binds to
the fleet (`bindToFleet`, `accountId: null`). Alice signs in, attaches the office fleet
by mistake, and `adoptFleetRecords` moves Bob's record onto Alice's account. If release
leaves it there, Alice keeps Bob's subscription for ever, the iPad loses cloud, and
Apple keeps billing Bob for something that no longer works. **Leaving records behind
makes linking an irreversible capture of other people's purchases** — a worse version
of the theft this feature's parent existed to remove, and release would be the moment
it became permanent.

Refusing release while adopted records exist (the third option) fails for the same
reason from the other end: it withholds the remedy in precisely the case that needs it
and leaves Bob's iPad dead with no route at all. It answers "do no harm" by doing
nothing, which is not the same thing.

So release un-adopts. The remaining question is **which** records, and the obvious
filter is wrong:

`{ fleetId, accountId }` does not mean "adopted". A record can carry both fields
without adoption ever touching it: `apply` sets `accountId = stored?.accountId ??
event.accountId`, so a fleet-bound record whose next Apple notification carries an
`appAccountToken` acquires its account from Apple, not from a link. Un-adopting that on
release would hand one person's subscription back to a fleet, where the next account to
link would adopt it — the takeover again, arriving by a route nobody was watching.

**Decision: adoption is stamped.** `EntitlementDoc` gains `adoptedAt: number | null`,
written by `adoptFleetRecords` and cleared by `releaseFleetRecords`, which filters
`{ fleetId, accountId, adoptedAt: { $ne: null } }`. Release is then the exact inverse
of adoption rather than an inference about it. One nullable field, `apps/api`-side
only — `EntitlementRecord` in the contract does not carry `accountId` or `fleetId` and
is untouched, so no client learns a new word for this.

It also fails closed on history: rows written before this item have no `adoptedAt`, and
`$ne: null` does not match a missing field, so a pre-existing adoption stays with the
account rather than being un-adopted on a guess about how it got there.

**Order of the two writes.** The link row is deleted first, the records second. If the
second step fails, the fleet is detached and the record is still on the account — the
account can attach again and re-adopt, so the state is recoverable. The reverse order
fails toward a holder whose subscription silently left while they still held the fleet,
which is not.

## 5. `linkedAt`, and why the row is deleted rather than emptied

`linkedAt` records when a fleet was FIRST attached. A release-then-relink must therefore
read as a new attachment carrying a new `linkedAt`, and it does, because the row is gone
and `link` inserts.

Emptying the row instead — keeping it with `accountId: null` — would be actively broken,
not merely different. `link` claims with `$setOnInsert`, which writes **only on insert**;
a surviving row is never an insert, so its `accountId` could never be set again and the
`{fleetId}` unique index would keep any second row out. A soft delete would wedge the
fleet permanently unlinkable. The delete is not a preference; it is what the parent's
claim mechanism requires.

No history row is written. A released-then-relinked fleet's earlier tenancy is not
recoverable from this collection afterwards, which is a real limit and is recorded as a
deferred child rather than smuggled in — see §10.

## 6. The support path, and which item owns it

The brief asks for the case a user cannot resolve alone: the holding account is gone and
the person has no access to it.

**Decision: the statement lands here, the mechanism lands in `DOS-admin`.**

`/claim`'s `owned-elsewhere` state gains one line naming the route — the holder can
detach, and failing that support can, quoting the device id. A user staring at a refusal
needs to know a route exists; that is copy, and copy about this refusal belongs beside
the refusal.

The mechanism does not belong here, for a reason stronger than tidiness. Every
authorisation in this item is "the caller proved they are the holder". A staff-initiated
detach is authorised by something else entirely — an admin identity, and an audit row
naming who did it. `spec-DOS-admin` §9 already requires every mutation to write that row
**in `apps/api`, beside the mutation**, and already carries `FleetLinkStore` for its
subject lookup and `fleetsForAccount` for the account-to-fleet direction. Putting a
staff-authorised path into `POST /v1/billing/link/release` would put two authorisation
models behind one endpoint, and the one with no audit requirement is the one a later
refactor would generalise. Filed as a deferred child (§10) with the port it needs
already in place.

## 7. The vocabulary, in the contract

Beside the link vocabulary it mirrors, for the reason that put `FleetLinkOutcome` there:
a user who checks two clients must not read two claims.

```ts
export type FleetReleaseOutcome =
  | { kind: 'released'; restored: number }
  | { kind: 'not-linked' }
  | { kind: 'owned-elsewhere' };
```

Same discipline as `FleetLinkOutcome`, applied to the mirror image: **the two cases that
released nothing carry no `restored` count.** `{ kind: 'owned-elsewhere', restored: 0 }`
reads to a hurried caller as "detached, nothing came back", and a caller reaching for
`restored` without narrowing does not compile. Each member is `.strict()` so zod cannot
strip a smuggled key into the shape the union exists to forbid.

`not-linked` and `owned-elsewhere` are kept apart because they are different facts about
the world, and the page says different things about them: one is "there is nothing to
detach" (a second press of the button, and idempotent), the other is "these are not
yours" (a refusal). Collapsing them would tell a user with no link that somebody else
holds their machines.

`stateAfterRelease` projects an outcome to a `FleetLinkState` — `released` and
`not-linked` both to `unlinked` — the mirror of `stateOfOutcome`, so the panel never
computes the state itself.

`FLEET_LINK_SUPPORT_NOTE` is the §6 statement, a constant for the same reason
`FLEET_LINK_TAKEN_NOTE` is one: `DOS-admin` will have to describe the same route, and
two descriptions of one policy is how a support answer contradicts a screen.

## 8. The surface

`design/mocks/html/dossier-web-mock.html` drew no release control, because no such
operation existed. **The mock was drawn first and committed alone** (`bf30db3`,
corrected by `1aa3ffe`), which is this repo's rule and the one `DOS-ledger`,
`DOS-credits` and `DOS-key-vault` each followed by appending frames. Three frames on
`/claim`: attached, detaching, and held by another account.

`/claim` is the surface for the same three reasons the parent chose it, unchanged: it is
the designated upgrade moment, it is the only surface holding **both** proofs, and
`/devices` is a reachability view whose red is already spent.

### 8.1 States

| Link state | What `/claim` renders |
|---|---|
| `unlinked` | Unchanged — the panel and its ghost `Attach these machines`. |
| `linked` | Unchanged, plus a **ghost** `Detach these machines`. |
| `linked`, confirming | A warn-toned card naming what stops working, then `Detach them` and `Keep them attached`. |
| `owned-elsewhere` | The existing notice, plus `FLEET_LINK_SUPPORT_NOTE`. No control — retrying cannot succeed and a button that refuses is not a route. |

**Deliberate and legible.** The confirm is a panel state rather than a `confirm()`, and
it is confirmed against *what it costs* rather than against "are you sure": cloud runs
stop for those machines, budget warnings stop reaching this account by email, and a
subscription bought on them before sign-in goes back to them. That last line is the one
a person cannot derive, so it is stated where the decision is made. It also states that
re-attaching is a new attachment — §5 rendered rather than documented.

### 8.2 Accent budget

`/claim`'s one proof-red fill is `Claim all N` and stays that way. Detach is `btnGhost`
and so is the confirm's affirmative: detaching is a consequence of having signed in, not
the page's headline, and a second filled red on one viewport is the rule review checks.
`owned-elsewhere` remains a notice, not a bar — a statement about ownership, not a
breach.

## 9. Acceptance criteria

| # | Criterion | Where it is proved |
|---|---|---|
| B1 | The holder can release a fleet, and it becomes `unlinked` | Store contract test (both stores); `billing.service.spec.ts`; e2e `detaches a fleet it holds` |
| B2 | A non-holder releasing changes nothing | `owned-elsewhere`, row untouched, `accountFor` unchanged, no record moved |
| B3 | Releasing an unlinked fleet is `not-linked` and writes nothing | Second press is idempotent, not an error |
| B4 | Records adopted at link time return to the fleet | Link → adopt → release → `listForFleet` sees it again, `restored` counts it |
| B5 | Records the account acquired independently do NOT return | A record with `adoptedAt: null` and both ids set survives release on the account |
| B6 | A relink after release is a NEW attachment | `linkedAt` strictly greater than the first; mongo and memory both |
| B7 | Neither identity comes from the request body | Route test: a body naming another fleet or account is ignored |
| B8 | Release is its own operation, not an overwrite | `link` is still the only writer of a link row; the delete filter carries `accountId` |
| B9 | The refusal states a support route | `FLEET_LINK_SUPPORT_NOTE` rendered on `owned-elsewhere` |
| B10 | The accent budget is unchanged | No new filled red on `/claim` in any state |

## 10. Deliberately out of scope

- **The admin forced detach.** §6 — `DOS-admin`'s trust domain, deferred child.
- **A tenancy history for released fleets.** §5. Nothing records that a fleet was once
  held by an account that released it, which a support engineer will eventually want.
  Deferred child, and the natural companion to the parent's own "`linkedAt` on the
  surface" child.
- **Releasing from macOS or iOS.** Both hold a device credential and no account session,
  so neither can prove the account half. Same reason they cannot link. `FleetLink.swift`
  needs no new state: a released fleet is `unlinked`, which it already carries.
- **Cancelling the subscription.** Detaching machines and cancelling a subscription are
  different decisions and the confirm copy says so. The billing portal is still
  `DOS-auth-billing`'s open deferral.

---

## 11. What was verified, and what was not

**Verified, forced, at this branch's head.**

| Surface | Result |
|---|---|
| JS workspace (`turbo lint typecheck build test --force`) | **24/24 successful, 0 cached** |
| `@dossier/contract` | 596 tests |
| `apps/api` | **788 tests, 45 suites** — including the Mongo leg |
| `apps/web` (vitest) | 324 passed, 7 skipped (Blob and Resend integration, pre-existing) |
| `apps/admin` | 51 tests |
| `dossier-app-mcp` | 241 passed, 1 skipped |
| `apps/web` (Playwright, `fleet-link.spec.ts`) | **22/22**, green **three** times |
| `packages/dossier-kit` | `Executed 285 tests, with 0 failures` |
| `packages/mcp` | **0 diff lines** — not run, and not reachable from this branch |
| `pnpm-lock.yaml` | **0 diff lines**. Nothing here added a dependency. |
| `apps/macos` `apps/ios` `packages/dossier-kit` `packages/typefaces` | **0 diff lines** |
| `docs/features-to-triage/LEDGER.md` | **0 diff lines** |

The release path was verified against a real `mongod`, not only in memory. The two
properties the whole feature rests on are the account id in the delete filter and the
row being deleted rather than emptied, and neither is a property a `Map` can stand in
for. `packages/dossier-kit` was run although its diff is zero, because
`fleet-link.fixtures.json` changed and `FleetLinkParityTests` reads that file — a zero
Swift diff does not mean the Swift suite was unaffected.

**Not verified, and why.**

1. **A genuine multi-process race on the release.** The concurrency case poses ten
   simultaneous detaches in one process and asserts exactly one `released`, which
   exercises the adapter's shape. Two API instances racing across a network needs a
   harness this repo does not have. `findOneAndDelete` is what actually decides it.
2. **The budget notice actually stopping.** The confirm states that budget warnings stop
   reaching the account, and the mechanism is verified by construction rather than by a
   test: `budget.push-notifier.ts:71` resolves `accountFor(fleetId)` **at send time**,
   so a released fleet resolves to `null` and the audience falls back to the accounts
   that claimed reports. That fall-back is `DOS-fleet-account-link`'s own union rule and
   is unchanged here; the send itself needs Resend.
3. **The admin forced detach.** Deferred by decision (§6), not by omission.
4. **A pre-existing adopted record migrating.** Rows written before this item have no
   `adoptedAt`, so release leaves them with the account. That is the deliberate
   fail-closed choice of §4 and there is no backfill — a fleet that adopted a
   subscription before this shipped, then detaches, does not get it back. Stated rather
   than fixed: guessing which historical rows were adopted is exactly the inference the
   stamp exists to avoid.

## 12. Findings for the orchestrator

1. **Two runners shared one checkout, and one of them was me.** The harness put this
   item in the repo root, where `DOS-notice-durability` was already working: it had
   checked out its branch there, I ran `git checkout -b` over it, it then committed
   `d9eb5ab` onto **my** branch, and my `--amend` orphaned that commit. Recovered —
   `feature/DOS-notice-durability` was fast-forwarded back to `d9eb5ab`, the root
   checkout was returned to that branch with its uncommitted slice-2 edits intact, and I
   moved to `.worktrees/DOS-fleet-unlink`. **Its branch still carries my first mock
   commit `bf30db3` as an ancestor**, which is why this branch keeps `bf30db3` unamended
   and corrects it in a second commit: a divergent amended twin of the same mock would
   have been a guaranteed conflict at merge. Nothing was lost, but the collision window
   was about twenty minutes and only the reflog proved what happened.

2. **The Mongo probe fails open, and a skip reads as green.** On this machine
   `127.0.0.1:27017` timed out mid-session while the container was still up, and the
   store contracts reported `34 passed` with `36 SKIPPED` and exit 0. The skip notice is
   printed, but the summary line a runner greps says nothing. Re-run with
   `MONGODB_TEST_URI` at a live server it is 70/70. A gate whose durable half can vanish
   without changing the exit code is the third member of "the gates that lie".

3. **The e2e harness cannot run from a fresh worktree.** `apps/web/.env.local` is
   gitignored, and `MONGODB_URI` is absent from it while `JWT_SECRET` is present but
   **empty**, so `POST /api/auth/dev-login` 500s and 17 of 22 cases fail on a message
   that says `DEV_LOGIN_ENABLED`. The suite needs `MONGODB_URI`, `JWT_SECRET` and the
   `dossier-e2e-mongo` container, none of which the Playwright config supplies although
   it supplies `PAIRING_HMAC_SECRET` and `INTERNAL_BILLING_SECRET` for the same reason.
   Worth adding to the `webServer` env block: the next runner will lose the same hour.

4. **`next dev` rewrites `next-env.d.ts`** to `./.next/dev/types/…` while `next build`
   writes `./.next/types/…`, so any item running the Playwright suite finds that file
   dirty afterwards. The fleet tip already settled on the build form (`2961ee2`); left
   reverted here.

## 13. Deferred children

- **An admin forced detach, and the audit row for it.** §6. `DOS-admin` already carries
  `FleetLinkStore` and `fleetsForAccount` and already requires an audit row beside every
  mutation, so the port it needs is in place. The user-facing half of this is shipped:
  `FLEET_LINK_SUPPORT_NOTE` promises support can do it.
- **A tenancy history for released fleets.** §5. Nothing records that a fleet was once
  held by an account that let it go, which is the first thing a support engineer will
  want when acting on the child above. The natural companion to the parent's own
  "`linkedAt` on the surface" child, and probably one item with it.
- **A backfill decision for pre-`adoptedAt` rows.** §11, not-verified 4.

