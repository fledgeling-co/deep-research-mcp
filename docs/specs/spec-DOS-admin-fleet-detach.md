# spec-DOS-admin-fleet-detach — the detach a user cannot do for themselves

**Brief:** [`docs/features-to-triage/DOS-admin-fleet-detach.md`](../features-to-triage/DOS-admin-fleet-detach.md)
**Surface:** admin · api · contract
**Status:** In review
**Branch:** `feature/DOS-admin-fleet-detach`
**Deferred by:** [`spec-DOS-fleet-unlink`](spec-DOS-fleet-unlink.md) §5, §6, §10, §11

---

## 1. The case that is left

`DOS-fleet-unlink` gave the holder a way out of `owned-elsewhere` and said, in
§6, that it could not help the case the feature exists for: **the holder is
unreachable.** An account that is gone, an inherited Mac, a former colleague's
login. `FLEET_LINK_SUPPORT_NOTE` already tells that user support can detach the
machines and to quote their device id. Today that sentence is a promise the
product cannot keep — there is no staff-initiated path of any kind.

Verified at this branch's base:

| Already built | Where |
|---|---|
| `release` as `findOneAndDelete({fleetId, accountId})` — the holder, and only the holder | `persistence/billing.mongo.stores.ts:168` |
| `releaseFleetRecords` filtering `adoptedAt: {$ne: null}` | `billing.mongo.stores.ts:92` |
| `BillingService.releaseFleet`, link row first then records | `billing/billing.service.ts:201` |
| `FLEET_LINK_SUPPORT_NOTE` promising a support route | `packages/contract/src/entitlement.ts:583` |
| `AdminAuditAction`, `AdminAuditEntry`, the void-fired audit write | `contract/src/admin.ts:144`, `admin/admin.service.ts:226` |
| `FleetLinkStore.accountFor` / `fleetsForAccount`, already injected into `AdminService` | `admin/admin.service.ts:81` |
| The console's subject page, its `HoldForm`, its signed BFF hop | `apps/admin/app/subject/[kind]/[id]/` |

Three things are missing, and the brief names all three: the forced detach, a
tenancy history, and a decision about rows written before `adoptedAt` existed.

## 2. One writer, two authorisations

The brief's hard constraint, and the one everything else is arranged around:

> An admin action must go through the **same writer** with a different
> authorisation, not around it.

`DOS-fleet-account-link` was fixed because two paths wrote one link row and the
second one took the fleet. A staff detach implemented as its own delete would be
that shape again — and this time the second writer is the one with no holder
check at all, so a later refactor that generalised it would be handing out
takeovers.

**Decision: the authorisation becomes an argument to `release`, and the release
path stays single.**

```ts
export type FleetReleaseAuthorisation =
  | { kind: 'holder'; accountId: string }
  | { kind: 'admin' };
```

Three properties follow, and each is the reason a cheaper design was rejected.

**It is still a filter, never a check.** §3 of the parent put the caller's
account id in the delete filter rather than in a branch around it, because "there
is no branch to loosen". That survives: `holder` filters `{fleetId, accountId}`,
`admin` filters `{fleetId}`. Neither reads first and decides after.

**Every call site must now say who is asking.** The signature change is the
point. A new caller of `release` cannot omit the authorisation and get the
permissive default, because there is no default — it does not compile.

**The admin path is one round trip, and strictly fewer than the holder's.**
`findOneAndDelete` returns the document it deleted, so the former holder's
account id and the tenancy's `linkedAt` arrive as *results* of the delete rather
than as inputs to it. The holder path's second read exists only to separate
`not-linked` from `owned-elsewhere`; under `admin` authorisation there is no
refusal to distinguish, so an empty delete is unambiguously `not-linked` and no
second read happens.

```ts
export type FleetReleaseResult =
  | { claim: 'released'; accountId: string; linkedAt: number }
  | { claim: 'not-linked' }
  | { claim: 'owned-elsewhere' };   // holder authorisation only
```

The two cases that released nothing carry no former holder, for the reason
`FleetLinkOutcome` gives about `adopted`: the case that did not do the thing does
not carry the thing's result, and a caller reaching for `accountId` without
narrowing does not compile.

### 2.1 What the service shares, and what it does not

`BillingService` grows one private `endTenancy` that both public methods call.
It does the same three things in the same order every time: delete the link row,
write the tenancy row, move the records back. `releaseFleet` (holder) and
`detachFleet` (admin) differ only in the authorisation they pass in and the
outcome they project — not in what happens to any row.

The order is inherited from the parent §4 and unchanged: **link row first.** If a
later step fails the fleet is detached and the subscription is still on the
account, which the account can recover by attaching again. The reverse order
fails toward a holder whose subscription silently left while they still held the
fleet.

## 3. The tenancy history

The brief: *nothing records that a fleet was once held by another account, so a
support conversation has no evidence to work from.* And the constraint on the
answer: *without becoming a second source of truth about who holds it now.*

```ts
export const fleetTenancySchema = z.object({
  fleetId, accountId,
  linkedAt: number,      // carried from the row that was deleted
  releasedAt: number,
  endedBy: 'holder' | 'admin',
  actor: string | null,  // the admin's email; null when the holder let it go
}).strict();
```

**A row is written only when a tenancy ends, never when one begins, and
`releasedAt` is not nullable.** That single property is what keeps it from
becoming a second answer to "who holds this now": there is no open row to
mis-read. A query that tried to use this collection for the current holder would
find nothing for every fleet that is currently held, which fails loudly rather
than plausibly. `FleetLinkStore` remains the only thing that answers the present
tense, and the tenancy store has **no method that could be mistaken for it** —
which is why it is a separate port rather than two more methods on the link
store.

**`endedBy` and `actor` make the row self-describing.** *Held by `acct_alice`
from 3 June to 10 August, detached by `luke@` (admin)* is the whole support
answer in one row. `actor` is null on a holder release because the holder is the
account already named in the row, and naming it twice would be a second copy of
the same fact.

**Both authorisations write one.** A history that recorded only staff detaches
would say a fleet had never been held before, of a fleet two accounts had
attached and released voluntarily — a partial record that lies by omission is
worse than none, because it looks complete. It is also the deferral the parent
actually filed: §10 defers "a tenancy history for **released** fleets", not for
detached ones.

**What it deliberately does not carry.** Not `restored`, not `stranded`, not the
reason. Those are facts about an operation, and this is a record of a tenancy;
the audit row is where the operation lives. A row that grew a reason field would
be an audit log with an identity crisis, and there is already an audit log.

### 3.1 Account ids, and why the console may see one

`FleetLinkState` is documented as *a relation, never an identifier* —
`owned-elsewhere` refuses to tell a user which account holds their machines,
because that would hand one user's account id to another user's browser. The
tenancy history hands account ids to the console.

That is not an exception being carved; it is a different audience. The console
already renders account ids as its primary subject key, is reachable only behind
`ADMIN_EMAILS` re-checked on every session read, and **audits every read** —
`subject.lookup` exists precisely so that browsing somebody's records is
recorded. The property the parent protects is that a *user* cannot learn who
holds a fleet. Nothing here reaches a user surface: `apps/web` is not touched by
this item.

## 4. The backfill decision, argued

The brief asks for this to be decided and argued rather than chosen in code.

The situation. `releaseFleetRecords` filters `{fleetId, accountId, adoptedAt:
{$ne: null}}`, and in MongoDB `$ne: null` does not match a **missing** field. Rows
written before `DOS-fleet-unlink` added `adoptedAt` therefore stay with the
account on release. The parent called this fail-closed and correct, and listed it
in §11 as not verified and not fixed.

**The discriminator, first, because the options are only concrete once it
exists.** A pre-stamp row is not a guess. Every write path in this codebase sets
the field explicitly — `apply` passes `adoptedAt: stored?.adoptedAt ?? null`,
`adoptFleetRecords` sets a number, `releaseFleetRecords` sets null, and the
Mongoose schema carries `default: null` for anything that omits it. So a document
where the field is **absent** was written before that field existed, provably,
and `{ adoptedAt: { $exists: false } }` separates it from a row that carries an
explicit `null`. Those two populations are genuinely different and it matters
which one is being discussed:

| Population | Why it has no stamp | Should release move it? |
|---|---|---|
| `adoptedAt` **absent** | Written before the field existed. Might have been adopted; might not. Unknowable from the row. | Unknowable |
| `adoptedAt` **null**, both ids set | The record acquired its account from a later Apple notification's `appAccountToken`, never from a link. | **No** — parent §4. Moving it is the takeover route. |

**Backfill is rejected, and it is worth being precise about why, because there
are two backfills and they fail differently.**

*Backfill to a timestamp* — treat `{fleetId, accountId, adoptedAt absent}` as
adopted — is the inference the stamp was introduced to eliminate. It cannot tell
the two populations apart in the pre-stamp era either, so it would mark
Apple-acquired records as adopted, and the next release would hand one person's
subscription to a fleet for the next account to adopt. That is the takeover
`DOS-fleet-account-link` removed, reached by a migration.

*Backfill to null* — normalise absent to explicit null — changes no behaviour
whatsoever, because `$ne: null` already excludes both. What it does change is
that afterwards nothing can tell an ambiguous row from a decided one. It is a
migration whose only effect is to destroy the evidence that a question was ever
open.

**Refuse is rejected** for the reason the parent gave when it rejected refusing
release while adopted records exist: it withholds the remedy in exactly the case
that needs it. Here it is worse. The admin detach exists *because* nobody else
can act; a detach that refuses because of an old row leaves the stranded user
with no route at all, which answers "do no harm" by doing nothing.

**Decision: leave them, and stop leaving them silently.**

The behaviour is unchanged — `releaseFleetRecords` is not touched by this item,
and its filter still fails closed. What changes is that the detach **counts** the
rows it could not decide about and reports the number, in the outcome, in the
audit row's subject timeline and on the screen:

```ts
countUnstampedRecords(fleetId: string, accountId: string): Promise<number>;
```

`{ fleetId, accountId, adoptedAt: { $exists: false } }` — the absent population
only. Rows with an explicit `null` are **not** counted, because they are correct
by design rather than undecided, and a number that included them would be
non-zero on healthy data and trained an admin to ignore it.

This is "leave and document" with the document put where somebody will read it:
beside the action, at the moment it happens, naming a count rather than a policy.
An admin holding the support conversation can then do what no filter can — ask
the customer which subscription it was, and settle it at the till or by a
re-link-and-release. That judgement is the thing a human is present for.

**The holder path is not given this count.** `FleetReleaseOutcome` is unchanged,
and so is `/claim`. A user who releases their own fleet can re-attach it in one
press, so the leftover is recoverable without anybody's help, and adding a number
about adoption stamping to a consumer screen would explain a schema to somebody
who has a button.

## 5. The forced detach, end to end

### 5.1 The API

```
POST /v1/admin/fleet/detach   { fleetId, reason, actor }
```

On the existing `AdminController` — same class, same `AdminSignatureGuard`, same
all-`POST` rule, so no subject id lands in a URL. Throttled at the **suspend**
rate (20/min) rather than the read rate: it is the console's third mutation and
the only one that acts on somebody's machines.

`reason` is required and bounded by `MAX_SUSPENSION_REASON`, which is the bound
`AdminAuditEntry.reason` already carries — the audit row is what actually
constrains it, and a second constant for one bound would be the drift this
codebase keeps removing.

```ts
export type FleetDetachOutcome =
  | { kind: 'detached'; formerAccountId: string; restored: number; stranded: number }
  | { kind: 'not-linked' };
```

Two cases, not three. There is no `owned-elsewhere` under admin authorisation —
that state is the refusal of a *claimant*, and an admin is not claiming. And
`not-linked` carries nothing, per the union discipline the link and release
outcomes both follow.

`AdminService.detachFleet` calls `BillingService.detachFleet` and writes the
audit row. It does not touch a link row itself; the console's write path into
billing is the billing service, exactly as its read path is.

### 5.2 The audit row

```ts
ADMIN_AUDIT_ACTIONS = [..., 'fleet.detach']
```

Subject is the **fleet**: `{ kind: 'fleet', id: fleetId }`. The row carries the
actor, the reason, and `before`/`after` as `null`.

`before`/`after` are typed `AdminSuspensionSnapshot`, whose comment says *two
values, so a row cannot record a third*. A link is a different axis from a
suspension, and widening that enum with `linked`/`unlinked` would make
`before: 'linked'` type-check on a **suspend** row — it would buy one row's
detail by removing the property that comment names. So the detach row leaves
them null, and the tenancy row is where the state change is recorded, in fields
that describe a tenancy rather than a hold.

Two collections, then, and they answer different questions: the audit row is
*who did this and why*, the tenancy row is *what the tenancy was*. They are read
together because the fleet subject page renders both, which is where the join
belongs — in the page, not in a denormalised field that can disagree with its
source.

The write stays **void-fired with a catch that logs**, per CP §6.8 and
`spec-DOS-admin` §9. Inventing a stricter rule for one action would be the
inconsistency review catches, and the argument for the existing rule is stronger
here than anywhere: the detach's evidence is written to *two* collections by two
independent calls, so losing it needs both to fail.

### 5.3 The console

The fleet subject page. Not the account page: a detach is per-fleet, and offering
it from the account side would need a fleet picker on a page whose subject is
already the wrong noun. The admin arrives with a fleet or device id because
`FLEET_LINK_SUPPORT_NOTE` told the user to quote one.

`AdminSubjectView` gains two fields:

- `heldBy: string | null` — the account holding a fleet subject, from
  `accountFor`. Null for an account subject, which holds its own fleets and
  already lists them.
- `tenancies: FleetTenancy[]` — closed tenancies, by fleet for a fleet subject
  and by account for an account subject. Same evidence from whichever side the
  support email arrived on.

| Fleet subject state | What the page renders |
|---|---|
| `heldBy` is null | "Not attached to any account." No control — there is nothing to detach and a button that refuses is not a route. |
| `heldBy` set | The holding account, linked, and a **ghost** `Detach from this account`. |
| Confirming | A warn-toned card naming what stops working, then `Detach` and `Keep it attached`, both plain. |
| After a detach | The count restored, and the stranded count when it is non-zero, with its reason. |

**Accent budget.** This page's one proof-red **filled** moment is `Suspend cloud
runs`, and it stays that. Detach is `.btn`, and so is the confirm's affirmative
— for the reason `DOS-fleet-unlink` §8.2 gives about the same decision on
`/claim`: a second filled red on one viewport is the rule review checks, and
detaching is a consequence of a support conversation rather than the page's
headline. The confirm is a panel state rather than a `confirm()`, and it is
confirmed against **what it costs** rather than against "are you sure".

**Mocks.** `design/mocks/html/INDEX.md` states that admin is out of scope for
these mocks, and `spec-DOS-admin` §11 records the consequence: the console has no
frame to build against and invents none, reusing the web app's chrome vocabulary
and adding no new component type. This item adds no component type either — a
card, a hairline-ruled row list, a ghost button and a warn wash, all already in
`console.module.css`. Drawing a mock for a surface the design contract excludes
would put a second authority under `design/mocks/`.

## 6. Acceptance criteria

| # | Criterion | Where it is proved |
|---|---|---|
| D1 | An admin can detach a fleet held by an account that is not theirs | Store contract, both legs; `billing.service.spec.ts`; `admin.service.spec.ts` |
| D2 | The holder's own release is unchanged — same outcomes, same refusals | The parent's existing cases still pass verbatim against the new signature |
| D3 | There is still exactly one writer of a link row | `release` is the only delete; both service methods route through `endTenancy` |
| D4 | A detach records an audit row naming actor, reason and the fleet | `admin.service.spec.ts`; the row is asserted, not the call |
| D5 | Detaching an unheld fleet is `not-linked`, writes nothing, and is not an error | Second press is idempotent |
| D6 | Adopted records return to the fleet on a forced detach | Link → adopt → detach → `listForFleet` sees it; `restored` counts it |
| D7 | Records the account acquired independently do not return | `adoptedAt: null` with both ids set survives a detach |
| D8 | A tenancy row is written on **both** paths and carries `endedBy` | Tenancy store contract, both legs |
| D9 | No tenancy row is ever open — `releasedAt` is always set | Schema `.strict()`; contract case asserts the store cannot answer "who holds it now" |
| D10 | Pre-stamp rows are counted, not moved, and not confused with `null` ones | Entitlement store contract with a planted unstamped row, both legs |
| D11 | The reason is required and comes from the session, never the form | Server Action test; DTO validation |
| D12 | The accent budget is unchanged — one filled red on the fleet page | `.btnPrimary` is the only proof-fill rule and this item does not use it (§8) |

## 7. Deliberately out of scope

- **Detaching from the account subject page.** §5.3 — the wrong noun, and a
  picker to fix it.
- **Any user-facing change.** `apps/web`, `apps/macos`, `apps/ios` and the
  `/claim` panel are untouched; `FLEET_LINK_SUPPORT_NOTE` already names the
  route and is now true.
- **Re-attaching a fleet from the console.** Detaching frees a fleet so its owner
  can attach it themselves, with both proofs, on the surface built for it. A
  console that could attach a fleet to an account would be minting a link on
  behalf of a user with no proof of either identity — the impersonation
  `spec-DOS-admin` §9 answered "no" to.
- **A backfill migration.** §4, argued and rejected in both directions.
- **Suspending as part of detaching.** Two decisions, two audit rows.

---

## 8. What was verified, and what was not

**Verified, forced, at this branch's head.**

| Surface | Result |
|---|---|
| JS workspace (`pnpm gate --force`) | **24/24 successful, `Cached: 0 cached, 24 total`** — against the repo's OWN `mongod`, `[mongo] reachable`, **0 skipped** |
| `@dossier/contract` | 16 files, **635 tests** |
| `apps/api` | **51 suites, 1,001 tests passed, 0 skipped** — Mongo legs included, verified by the skip count rather than by the task tally |
| `apps/admin` (vitest) | 4 files, 51 tests |
| `apps/admin` (`next build`) | clean, `/subject/[kind]/[id]` still dynamic |
| Store contracts, both legs | `fleet-link` + `fleet-tenancy` + `billing.stores`, memory and a real `mongod` — the tenancy's Mongo leg rides the billing harness (§8.5) |
| `apps/api/test/admin-hop.spec.ts` | 13 tests — the console's client against a real socket |
| Contrast sweep, light | 43 nodes examined, **0 failures**, negative + gradient controls CAUGHT |
| Contrast sweep, dark | 43 nodes examined, **0 failures**, both controls CAUGHT |
| Swift (`pnpm swift:gate`) | `Executed 290 / 21 / 794 tests, with 0 failures` — run although the Swift diff is zero |
| `packages/mcp` | **0 diff lines** — not run, and not reachable from this branch |
| `pnpm-lock.yaml` | **0 diff lines**. Nothing here added a dependency. |
| `apps/web` `apps/macos` `apps/ios` `packages/dossier-kit` `packages/typefaces` `design/` | **0 diff lines** |
| `docs/features-to-triage/LEDGER.md` | **0 diff lines** |

The release path was verified against a real `mongod`, not only in memory. The
property the admin path rests on — that the authorisation is the delete filter,
and that the deleted row is what carries the former holder back — is not
something a `Map` can stand in for.

**A divergence the contract suite found while it was being written.**
`MemoryEntitlementStore.releaseFleetRecords` compared `row.adoptedAt === null`,
so a row with the key **absent** did not match and was un-adopted — the exact
opposite of what Mongo's `$ne: null` does with a missing field. The memory twin
would have moved precisely the legacy records the Mongo one leaves behind, and
every existing case passed either way because no case had ever planted a
pre-stamp row. Fixed with `?? null`, and the case that catches it now runs on
both legs. It is the same class of defect `DOS-fleet-account-link` found in
`link`: two adapters agreeing, and both wrong.

**The accent budget, proved statically rather than by eye.** `.btnPrimary` is the
only rule in `console.module.css` that fills with `--proof`, and its call sites
are `search-form.tsx`, `hold-form.tsx` and `login/page.tsx`. Nothing this item
adds uses it: the detach control, the confirm's affirmative and its way out are
`.btn` and `.btnQuiet`. So the fleet subject page still spends exactly one filled
red — on `Suspend cloud runs`, and none at all when the subject is already
suspended.

**Not verified, and why.**

1. **The console's new surfaces were swept as a snapshot, not as a live page.**
   The markup and both stylesheets are the real ones, rendered in a browser with
   `data-theme` asserted in the same evaluation that reported the result — but
   `spec-DOS-admin` §11's sweep was taken from a running dev server with a real
   session, and this was not. What that leaves unmeasured is layout under real
   data rather than colour: every pairing this item introduces is measured
   above, and the one new surface (`--warn-ink` on `--warn-wash`, with `.hint` at
   `--ink-muted` on the same wash) measures 5.91 / 5.01 light and 6.03 / 4.79
   dark.
2. **A genuine multi-process race on the detach.** Ten simultaneous detaches in
   one process resolve to one `released`, which exercises the adapter's shape.
   Two API instances racing across a network needs a harness this repo does not
   have. `findOneAndDelete` is what actually decides it.
3. **A pre-stamp row in a real deployment.** The undecidable rows are planted by
   the harness, because no production path in this codebase can write one any
   more — which is the point, and also the limit: what is proved is that the
   discriminator separates the two populations, not that any such row exists
   anywhere.
4. **The gate had been running against another project's database, and then
   against none at all.** `mongo-available.setup.js` defaults to
   `mongodb://127.0.0.1:27017`, and on this machine that port was held by a
   container belonging to a different project. Mid-session it went down, and the
   probe then did exactly what `spec-DOS-fleet-unlink` §12 finding 2 warned
   about — **`pnpm gate` reported 24/24 successful and `Tests: 243 skipped, 758
   passed`, exit 0.** The line saying the durable adapter was not exercised is
   printed; the summary a runner greps is silent about it. Corrected by starting
   the repo's own `docker compose -f docker-compose.dev.yml up -d mongo`, which
   is what the probe's message says to do, and **every figure in the table above
   was re-taken against it with `[mongo] reachable` and zero skipped.** Reading
   the task tally alone would have accepted a run that exercised no Mongo
   adapter at all.

5. **Roughly one settled gate run in four fails on `beforeAll`, and it is not
   semantic.** Two of seven settled forced runs failed; across them **244
   failures, every one `Exceeded timeout of 5000 ms for a hook`, and zero
   assertion-shaped failures.** The affected suites vary between runs —
   `run.stores`, `pairing.stores`, `ledger.store`, `fleet-link.stores` — and
   three of those four are collections this branch does not touch. The mongod is
   up throughout; its own log shows it serving, with `dropDatabase` taking over a
   second under lock waits. The mechanism is that each Mongo suite creates a
   per-suite database and drops it in `afterAll`, and the next run's connect plus
   `createIndexes` races jest's 5,000 ms hook timeout while turbo runs two Next
   builds and every suite concurrently.

   **What this branch contributed, and what was done about it.** The tenancy
   history originally opened an eleventh database of its own. It now rides the
   connection `billing.stores.mongo.spec.ts` already holds, so this branch opens
   **exactly as many Mongo databases as its base: ten.** The pressure is
   pre-existing and is left that way — the 5,000 ms hook timeout and the 2,000 ms
   selection timeout are shared harness settings, and raising a timeout to fit
   the noisiest machine is how a real regression later reads as green. Handed to
   the orchestrator with the measurement.

6. **One gate run failed on a filesystem walk.**
   `apps/web/lib/env-completeness.test.ts` timed out against vitest's 5,000 ms
   default under the same concurrency; the file took 18,580 ms in that run and
   2,815 ms unloaded, so the margin is roughly 2x and load-sensitive by
   construction — it walks the whole repo. Nothing here touches it, adds an env
   var, or reads `process.env`. Same treatment: recorded, not tuned.
