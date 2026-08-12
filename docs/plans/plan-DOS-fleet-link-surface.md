# plan-DOS-fleet-link-surface

**Spec:** `docs/specs/spec-DOS-fleet-link-surface.md` · **Tier:** Standard
**Branch:** `feature/DOS-fleet-link-surface`

Seven slices, bottom-up: the contract types first (they make the leak
unrepresentable, so everything above inherits the guarantee), then the store
read, then the two surfaces. Each slice commits green.

---

## Slice 1 — the contract vocabulary (`packages/contract/src/entitlement.ts`)

`FleetLinkHolder = { accountId, linkedAt }` — the live link, beside
`fleetTenancySchema` so a reader meets the pair together. Its doc comment
carries §4: no `releasedAt`, and that absence is the type-level half of "a
released row is not a claim about who holds it now".

`fleetLinkStandingSchema` — the discriminated union of spec §3. Only the
`linked` member carries `linkedAt`; every member `.strict()`.

`standingOf(holder: FleetLinkHolder | null, accountId: string): FleetLinkStanding`
— derives the standing the way `linkStateFrom` derives the state, so the two
cannot disagree about the same rows. Its `linked` branch is the **only**
construction site of a standing carrying a timestamp.

Tests: the union rejects `linkedAt` on `owned-elsewhere` (`.strict()` proves it);
`standingOf` returns `owned-elsewhere` **without** a `linkedAt` key present at all
for a non-holder — asserted with `in`, not by value, because `undefined` and
absent serialise differently and only absence survives `JSON.stringify`.

## Slice 2 — the console read model (`packages/contract/src/admin.ts`)

`heldBy` becomes the nullable `{ accountId, linkedAt }` object of spec §5.
`unstampedRecords: z.number().int().min(0)` added with the §6 reasoning.

Tests: `heldBy` with an account and no `linkedAt` fails to parse — the
disagreeing pair is unrepresentable rather than merely unused.

## Slice 3 — the store read (`ports.ts`, both adapters, the shared contract suite)

`FleetLinkStore.holderOf(fleetId): Promise<FleetLinkHolder | null>`.

`accountFor` stays (many callers only need the relation) and is **reimplemented
in terms of `holderOf`** in both adapters, so there is one source for the row and
no second query to drift from it. The Mongo read projects `{ accountId, linkedAt }`
and never returns Mongo's own key, per the adapter's existing rule.

Cases added to `fleet-link.stores.contract.ts` — so they execute twice, memory
and real `mongod`: `holderOf` is null for an unheld fleet; carries the account
and a `linkedAt` that does not move on a repeat `link`; is null again after a
release; and reports a **later** `linkedAt` after a relink, which is the
"a relink is a new attachment" property read from the live side rather than from
the deleted row `release` returns.

## Slice 4 — the API (`billing.service.ts`, `billing.controller.ts`, `admin.service.ts`)

`BillingService.standingFor(fleetId, accountId)` beside `linkStateFor`, over
`holderOf`. `POST /v1/billing/link/status` returns the standing object (spec §8:
`state` remains its discriminant, so the shape is additive for a reader parsing
only that).

`AdminService` builds `heldBy` from `holderOf` and calls
`countUnstampedRecords(fleetId, heldBy.accountId)` only when a fleet subject is
currently held — an unheld fleet has no account to have stranded anything with,
and an account subject is not the axis the count is about.

Tests: the **serialised bytes** of a `link/status` response for a non-holder are
grepped for a distinctive seeded `linkedAt` and for the holder's account id —
the DOS-delivery-observability A12 / DOS-vault-history shape, on
`JSON.stringify`, not field-by-field. Seeds are fixed distinctive constants,
never `Math.random()`.

## Slice 5 — `/claim` (`apps/web/lib/billing-link.ts`, `fleet-link-panel.tsx`, `page.tsx`)

`readFleetLinkStanding` replaces `readFleetLinkState`, parsing with
`fleetLinkStandingSchema`; every way of not knowing still collapses to `null` and
the panel still renders nothing for it.

The panel's `linked` branch renders `Attached {formatLongDateUTC}` — reusing the
contract's own formatter, which is hand-built precisely to avoid the
locale-dependent hydration mismatch CP §3 names. The `owned-elsewhere` branch is
**unchanged**: no date, and no control (spec §3, A6).

After a successful attach the client holds the outcome's own state; the panel
keeps the server-rendered date for a fleet already attached on load and shows no
date for one attached in this session, rather than reading a clock in render.

## Slice 6 — the console page (`page.tsx`, `present.ts`)

`heldSince(holder)` in `present.ts` — the presenters are where the design
contract is honoured or broken, and this one's rule is that it emits the **open**
form only. It takes no `releasedAt` and has no parameter that could supply one.

The "Attached to" panel gains the held-since line; the unstamped note renders
only for a non-zero count.

Tests: `heldSince` output contains no `→`; the rendered live panel contains no
`→`; the rendered history section contains no `since`. Spec §4 item 3.

## Slice 7 — DI and the gate

A test that boots the real Nest container and resolves `BillingService` and
`AdminService`. Nest DI has broken this repo twice with no gate covering it, and
a new store method reached through an injected symbol is exactly that shape.

Then: `pnpm exec turbo run lint typecheck build test --force`, asserting the
`Cached:  0 cached` line; `git diff --stat` over `packages/mcp` showing 0.

---

## Risks

- **`accountFor` has many callers.** Mitigated by keeping its signature and
  deriving it, so no call site changes and the sibling in `apps/api` this wave
  cannot collide on them.
- **`heldBy`'s shape change breaks existing admin tests.** Expected and correct —
  they assert the old bare id. Updated, not deleted.
- **Load average ~190.** A red gate whose every failure line is a hook timeout
  and whose failures include no assertion is contention; re-run the package alone
  to prove it. Never raise a timeout.
