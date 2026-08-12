# spec-DOS-fleet-link-surface — who holds this fleet, and since when

**Status:** Ready for Work · **Priority:** P2 · **Round 7, wave 4**
**Branch:** `feature/DOS-fleet-link-surface` · **Worktree:** `.worktrees/DOS-fleet-link-surface`
**Surfaces:** `apps/web` (`/claim`) · `apps/admin` (subject page) · `apps/api` · `packages/contract`
**Brief:** `docs/features-to-triage/DOS-fleet-link-surface.md`

---

## 1. What the brief asked for, and what the tree already answered

The brief carries two halves. **One of them is already shipped**, and building it
again would have produced a second renderer of the same rows.

| Brief claim | Verdict against the tree |
|---|---|
| *"A released fleet leaves no trace on any surface."* | **FALSE — closed by `DOS-admin-fleet-detach` (`f9bb353`).** `apps/admin/app/subject/[kind]/[id]/page.tsx` already renders a **Previously attached to** section over `view.tenancies`, showing `linkedAt → releasedAt`, distinguishing `endedBy: 'admin'` from a holder release, naming the acting admin, and carrying the hint *"Tenancies that ended. Never who holds it now."* `FleetTenancy`, `FleetTenancyStore`, both adapters and `fleet-tenancy.stores.contract.ts` all exist. |
| *"`linkedAt` is recorded and rendered nowhere."* | **TRUE, and it is this item.** `FleetLinkStore.accountFor(fleetId)` returns `string \| null` and throws the timestamp away. `AdminSubjectView.heldBy` is a bare id. `apps/web/app/claim/fleet-link-panel.tsx` has no `linkedAt` at all. |

So the gap is **not** the released tenancy — it is the **live** one. Every
surface in this product can say *who* holds a fleet and not one can say *since
when*. The history of ended tenancies is rendered in full; the tenancy actually
in progress is the only one nothing reads.

That inversion is worth stating plainly because it is the reason the brief read
as two items: the ended half was built by the item that invented the record, and
the live half was left with the item that only ever had an id to render.

### 1.1 A third claim, from a sibling this round

`DOS-mac-networking` established that `attachFleet` is not performable from the
Mac — it holds a **device credential**, not an account session, and the fleet
schema carries no link field. **This item therefore has no macOS surface**, and
that is a decision rather than an omission. The link is created and read where
both proofs exist together, which is the browser: the session says which account,
the device credential says which fleet. `/claim` is the only surface in the
product that holds both, and it stays that way.

---

## 2. Success criteria

| # | Criterion |
|---|---|
| A1 | The admin fleet subject page states when the **current** holder took the fleet, rendered as an **open** interval — never a closed range with a blank end. |
| A2 | The live holder and the ended tenancies remain in two separate sections over two separate **types**. A released row cannot be read as a claim about who holds the fleet now. |
| A3 | `/claim` tells the signed-in **holder** when their own machines were attached. |
| A4 | `linkedAt` is **never** disclosed for a fleet held by another account — unrepresentable in the wire type, and proved by grepping the serialised response bytes. |
| A5 | The count of entitlement records that **cannot be decided about** is rendered on the admin fleet page *before* a detach, not only inside the response to one, and is stated as a count rather than left as a blank cell reading "never". |
| A6 | No self-service detach is added. `FLEET_LINK_SUPPORT_NOTE` remains the route for `owned-elsewhere`. |
| A7 | No macOS surface (§1.1). |
| A8 | The Nest container boots in a test — DI has broken this repo twice with no gate covering it. |
| A9 | `packages/mcp` shows **0** diff lines. |

---

## 3. The disclosure rule, and why it is a type rather than a check

`packages/contract/src/admin.ts` states the existing rule for the console's
`heldBy`:

> `FleetLinkState` is documented as a relation and never an identifier because
> returning it there would hand one user's account id to another user's browser.

**A `linkedAt` for a fleet held by somebody else is the same leak in a different
field.** It is not an identifier, but it is another account's activity: when
those machines were claimed, and therefore when that person signed up, bought a
subscription, or lost a laptop. A claimant refused with *"held by another
account, since 3 August"* has been told something about a stranger that the
refusal itself was careful not to tell them.

The rule is therefore: **`linkedAt` crosses to the browser only when the
signed-in account is the holder.**

Enforcing that with a conditional would leave the leak one careless spread away.
Instead the wire type makes it **unrepresentable**, following the discipline
`FleetLinkOutcome` and `FleetDetachOutcome` already establish in this same file —
*the case that did not do the thing does not carry the thing's result, and a
caller reaching for it without narrowing the union does not compile*:

```ts
export const fleetLinkStandingSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('linked'), linkedAt: z.number().int() }).strict(),
  z.object({ state: z.literal('owned-elsewhere') }).strict(),
  z.object({ state: z.literal('unlinked') }).strict(),
]);
```

`owned-elsewhere` has no `linkedAt` field to populate and `.strict()` rejects one
that arrives anyway. There is no branch to forget, and a future edit that tried
to add the leak would fail to compile and then fail to parse.

**`FleetLinkStanding` supersedes `FleetLinkState` on the wire and does not
replace it in the domain.** `stateOf` / `stateOfOutcome` / `stateAfterRelease`
keep returning `FleetLinkState`, because the state is genuinely a three-valued
relation and the standing is that relation *plus the evidence the holder is
entitled to*. `standingOf` derives one from the other in the contract, so the
page on load and the page after a write cannot disagree — the same reason
`stateAfterRelease` exists.

---

## 4. Live is not released, and the guarantee is structural

**This is the defect most likely to ship**, and the brief says so. A surface that
renders a released row beside a live one without saying which is which
re-creates the takeover ambiguity that `FleetTenancy.releasedAt` was made
non-nullable to prevent.

Three separate things carry the distinction, and none of them is prose:

1. **Two types with no common shape.** A holder is `{ accountId, linkedAt }`. A
   tenancy is `FleetTenancy`, which carries a **non-nullable** `releasedAt`. A
   holder has no `releasedAt` field to leave empty and a tenancy has no way to
   omit one. A function that renders a tenancy cannot be handed a holder; a
   holder cannot be widened into the tenancy list without inventing an end date
   that did not happen.
2. **Two sections, and the live one renders an OPEN interval.** The history
   renders `linkedAt → releasedAt`. The live holder renders `Held since X` with
   **no arrow and no terminator** — a range with a blank right-hand side is
   exactly the ambiguity, so the live row never uses the range form at all.
3. **A test that asserts the shapes cannot converge**: the live panel never
   renders the `→` the history uses, and the history section never renders the
   word `since`. Two renderings that could not be confused by a reader who
   glanced.

`FleetLinkStore` remains the **sole** answer to "who holds this now", exactly as
`fleetTenancySchema`'s own doc comment requires. This item adds a field to that
answer; it does not add a second place to look for it.

---

## 5. One holder field, not two

`AdminSubjectView.heldBy` changes from `string | null` to:

```ts
heldBy: z.object({
  accountId: z.string().min(1).max(128),
  linkedAt: z.number().int(),
}).strict().nullable(),
```

Rather than keeping `heldBy` and adding `heldSince` beside it. Two fields can
disagree — `heldBy` set with `heldSince` null is a fleet held by somebody since
nothing, a state the store cannot produce and a renderer would have to invent
copy for. One nullable object makes it unrepresentable, which is the same
argument `FleetTenancy` gives for putting `actor` at null on a holder release
rather than duplicating the account id: *a second copy of one fact is how two
fields end up disagreeing.*

A live link is **always** stamped, so the inner `linkedAt` is not nullable.
Verified rather than assumed: `fleetLinkSchema` in
`apps/api/src/persistence/billing.schemas.ts` declares `linkedAt: { type:
Number, required: true }`, `FleetLinkDoc` types it non-optional, and `link()`
writes it in the same `$setOnInsert` that creates the row — so there is no insert
path that omits it and no stored row that can lack it.

---

## 6. Unstamped is reported as unstamped

`DOS-admin-fleet-detach` rejected backfilling `adoptedAt` **both** ways with an
argument: to a timestamp re-creates the takeover route by marking Apple-acquired
records as adopted, and to null destroys the evidence a row was ever undecided.
It reports the count instead — as `stranded`, inside `FleetDetachOutcome`.

**That count is only ever seen after the detach it describes.** The admin who
needs it is the one deciding *whether* to detach, and today they learn the fleet
left undecidable records only once the records have been left. The reader already
exists: `countUnstampedRecords(fleetId, accountId)` on the entitlement store.

So `AdminSubjectView` gains `unstampedRecords: number` for a fleet subject that
is currently held, and the page states it in words rather than as a bare number
or a blank cell: *N subscription records on these machines were written before
adoption was recorded, so we cannot say whether they came with the fleet.* Zero
renders nothing — an absent problem is not a row.

This is a **read**. It does not backfill, does not decide, and does not change
what a detach does with those records; §4 of `spec-DOS-admin-fleet-detach`
argues both backfills and rejects both, and that argument stands.

---

## 7. Files this item owns

Named here because `DOS-run-title-summary` is in `apps/macos`, `apps/api` and
`packages/contract` in the same wave.

| File | Change |
|---|---|
| `packages/contract/src/entitlement.ts` | `FleetLinkHolder`, `FleetLinkStanding`, `standingOf` |
| `packages/contract/src/admin.ts` | `heldBy` becomes an object; `unstampedRecords` added |
| `apps/api/src/billing/ports.ts` | `FleetLinkStore.holderOf` |
| `apps/api/src/persistence/billing.memory.stores.ts` | `holderOf`; `accountFor` derived from it |
| `apps/api/src/persistence/billing.mongo.stores.ts` | same, one projected read |
| `apps/api/src/persistence/fleet-link.stores.contract.ts` | cases for `holderOf` |
| `apps/api/src/billing/billing.service.ts` | `standingFor` beside `linkStateFor` |
| `apps/api/src/billing/billing.controller.ts` | `link/status` returns a standing |
| `apps/api/src/admin/admin.service.ts` | holder object + unstamped count |
| `apps/web/lib/billing-link.ts` | `readFleetLinkStanding` |
| `apps/web/app/claim/fleet-link-panel.tsx`, `apps/web/app/claim/page.tsx` | the attached date |
| `apps/admin/app/subject/[kind]/[id]/page.tsx` | held-since line, unstamped note |
| `apps/admin/lib/present.ts` | `heldSince` presenter |
| `design/mocks/html/dossier-web-mock.html` | the attached frame's date |

**Not touched:** `apps/api/src/app.module.ts` (the modules are already
registered — nothing new to wire), `packages/mcp`, `design/DESIGN.md`,
`ORCHESTRATOR.md`, `docs/features-to-triage/LEDGER.md`,
`orchestrator-hierarchy.html`, and every macOS/iOS target.

---

## 8. Compatibility

`POST /v1/billing/link/status` currently answers `{ state }`. It will answer the
standing object, which **contains** `state` as its discriminant — so an existing
reader parsing `state` keeps working, and the only new key appears in the one
case entitled to it. `apps/web` is the sole caller (`signedBillingHop`), and it
is updated in the same change.

---

## 9. Deferred children

- **The `owned-elsewhere` refusal cannot say how long the other account has held
  it, even coarsely.** §3 forbids the exact date and a bucket ("over a year")
  narrows the same fact. Left disclosed to nobody rather than approximated,
  because there is no threshold at which another account's activity becomes the
  claimant's business.
- **`unstampedRecords` is a count and not a list.** Resolving each record needs
  the support conversation the count exists to inform; a list would be a second
  entitlement browser in the console.
- **No macOS surface** — §1.1. Reopening it needs an account session on the Mac,
  which is `DOS-mac-networking`'s territory and not a display decision.

---

## 10. Gate policy

`codex: opted out (ORCHESTRATOR.md) -> claude` — the fleet is Anthropic-only, so
the triage spec review, the plan review and the Phase D completeness critic all
run in-family. Correct run, no escalation. No `Task` fan-out tool exists in this
session; every phase ran in-session on Opus at high effort.

---

## 11. Progress

Seven slices plus a gap-fix, each committed green on
`feature/DOS-fleet-link-surface`.

### What the gates said

`pnpm exec turbo run lint typecheck build test --force`:

```
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
```

| Package | Tests | Baseline | Δ |
|---|---|---|---|
| `apps/api` | **1221** | 1201 | +20 |
| `@dossier/contract` | **675** | 663 | +12 |
| `apps/web` | **427** passed, 7 skipped | 422 | +5 |
| `apps/admin` | **57** | 51 | +6 |
| `dossier-app-mcp` | 244 passed, 1 skipped | — | untouched |

`packages/mcp`: **0** diff lines. `apps/api/src/app.module.ts`: untouched — both
modules were already registered, so there was nothing to wire.

Mongo **ran** rather than skipped: `[mongo] reachable at
mongodb://127.0.0.1:27017 — the Mongo store and restart suites will run.` The 7
web skips are `blob-roundtrip` (4) and `resend-delivery` (3), which need live
Blob and Resend credentials; both are pre-existing and neither is this item's.

### Two measurements worth keeping

**A red gate under fleet load, discriminated rather than assumed.** The first
`apps/api` run read 246 failed across 10 suites. Every failure line was
`Exceeded timeout of 5000 ms for a hook` on a Mongo `beforeAll`, and **not one
was an assertion**. Re-running the same command unchanged gave 1214 passed with
**zero** timeout lines. The 3 that survived were genuine and were the ones this
change was expected to break — existing assertions pinning the old shapes. No
timeout was raised.

**A green `pnpm gate` said nothing about Playwright.** The e2e suite asserts
`toEqual({ state: 'linked' })`, which this change makes wrong, and Playwright is
not part of `pnpm gate` — so the workspace gate was green over a suite this
branch had broken. Found by reading the suite rather than by any gate. Three
assertions updated, kept exact (`linkedAt: expect.any(Number)`) rather than
loosened to `toMatchObject`, so a leaked extra field would still fail them.

### The e2e run, and what it did and did not prove

`apps/web/e2e/fleet-link.spec.ts`, run against this branch's own dev servers:

| Where | Result |
|---|---|
| base `ai/monorepo-and-design-contract` | 17 failed, 5 passed (22) |
| this branch | 17 failed, **6** passed (23) |

The failing set is identical and the cause is environmental, established from
both ends: `MONGODB_URI is not set` and `dev-login must be enabled for this
suite (DEV_LOGIN_ENABLED=true)`. `apps/web/.env.local` is gitignored and carries
`DEV_LOGIN_ENABLED` but no `MONGODB_URI`, so a fresh worktree cannot sign a
browser in. **This branch introduces no new e2e failure**, and the extra pass is
this item's own case.

That new case — *"the status read dates the holder and never a claimant"* — uses
`signedLink` rather than a browser session, so it does not depend on dev-login
and **it ran and passed**. It is the assertion that matters most here: over a
real signed HTTP round trip, the response body for a non-holder is byte-equal to
`{"state":"owned-elsewhere"}` and contains neither the holder's account id, nor
a fragment of it, nor the timestamp the holder's own read returns.

The three *updated* assertions sit inside dev-login-dependent cases and were
therefore **not exercised**. They are correct against the shape the unit suites
pin, but this run did not execute them, and that is a real limit rather than a
green.

**A third run is recorded because it is evidence about the harness, not about
the branch.** Supplying `MONGODB_URI` by hand to unblock dev-login made things
*worse* — 21 failed, 2 passed, and 12.2 minutes against 1.0 — with the failures
moving to `/devices/pair` never rendering a code. Pointing the web app at a
database the API does not share is an environment base was never measured under,
so that run is not a comparison and is not read as one. The like-for-like pair
is base at 17/5 and this branch at 17/6.

### The gap-fix found one defect

A CSS-module class that does not exist is `undefined`, and joining it into a
template literal writes the literal word into the class attribute. The date line
reached for a `num` class `devices.module.css` does not have; `listFoot` already
sets `font-family: var(--mono)`, which is what the line wanted. Guarded across
all three panel states, because the failure renders, reads correctly in a
screenshot, and loses only the styling.

### Not fixed, and not this item's

- **The e2e harness cannot sign a browser in from a fresh worktree.** It needs
  `MONGODB_URI` that neither `playwright.config.ts` nor the gitignored
  `.env.local` supplies. 17 pre-existing failures on base.
- `packages/design-tokens` and the mocks were not otherwise touched.
