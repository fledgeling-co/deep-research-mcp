# plan-DOS-fleet-account-link

**Spec:** [`spec-DOS-fleet-account-link.md`](../specs/spec-DOS-fleet-account-link.md)
**Tier:** Standard — 7 slices, 3 languages, one behaviour change to a shipped store.
**Branch:** `feature/DOS-fleet-account-link`

Each slice is committed as it goes green.

---

## Slice 1 — the vocabulary (`packages/contract`)

`src/entitlement.ts`, appended beside the entitlement rules:

- `FleetLinkState = 'unlinked' | 'linked' | 'owned-elsewhere'`
- `FleetLinkOutcome` — the three-case union of spec §4; `owned-elsewhere` carries
  no `adopted`.
- `fleetLinkStateSchema`, `fleetLinkOutcomeSchema` (zod, `discriminatedUnion` on
  `kind`) so the web can parse the hop's response rather than cast it.
- `FLEET_LINK_TAKEN_NOTE` — one stated reason.
- `linkStateFrom(incumbentAccountId: string | null, callerAccountId: string): FleetLinkState`
  — the pure decision, so both stores and the status read share one rule.
- `stateOfOutcome(outcome): FleetLinkState` — the outcome→state projection, so the
  page after a write and the page on load cannot disagree.

`src/fleet-link.fixtures.json` — the three states and the three outcomes, read by
`entitlement.test.ts` and by the Swift suite.

Export from `src/index.ts`.

**Green when:** `pnpm --filter @dossier/contract test` passes with the new cases.

## Slice 2 — the store becomes a claim (`apps/api/src/persistence`)

`FleetLinkStore.link` changes signature: `Promise<void>` → `Promise<FleetLinkState>`.

- **Mongo:** one `findOneAndUpdate({fleetId}, {$setOnInsert:{...}}, {upsert:true, new:true})`.
  The returned doc is always the incumbent; `linkStateFrom(doc.accountId, accountId)`
  is the answer. A duplicate-key error from the `{fleetId}` unique index (the
  genuine race) is caught and re-read, which is the only branch that costs a
  second round trip.
- **Memory:** same semantics, `Map.get` before `set`.
- `linkedAt` is never rewritten — it records when the fleet was first attached,
  and a repeat link must not move it (A2 asserts this).

**Green when:** the store contract tests cover create / repeat / takeover on both
implementations.

## Slice 3 — the service refuses a takeover (`apps/api/src/billing`)

`BillingService.linkFleet` returns `FleetLinkOutcome`:

```
state = await links.link(fleetId, accountId)
if (state === 'owned-elsewhere') return { kind: 'owned-elsewhere' }   // no adopt
adopted = await entitlements.adoptFleetRecords(fleetId, accountId)
return { kind: state === 'linked' ? 'linked' : 'already-linked', adopted }
```

`adoptFleetRecords` is **not called** on refusal. It already refuses records bound
elsewhere, but calling it after a refused link would be asking a store to move
records for an account that just failed to prove ownership.

New: `linkStateFor(fleetId, accountId): Promise<FleetLinkState>` — `accountFor`
through `linkStateFrom`. Read-only.

**Green when:** `billing.service.spec.ts` covers A1/A2/A3 including "the incumbent's
entitlement still reaches the fleet after a refused takeover".

## Slice 4 — the controller (`apps/api/src/billing/billing.controller.ts`)

- `POST link` returns `FleetLinkOutcome` (was `{adopted}`). No route added.
- `POST link/status` — `LinkFleetDto`, `InternalSignatureGuard`, returns
  `{ state }`. Throttled: it is a read behind a shared secret, but a compromised
  secret should not become a fleet-membership oracle at unlimited rate.

**Green when:** `billing.controller` coverage in `billing.service.spec.ts` /
`app.module.spec.ts` still passes and the new route is exercised.

## Slice 5 — budget notices resolve the link (`apps/api` + `apps/web`)

1. `BudgetNotification` gains `accountId?: string` (`apps/api/src/budgets/ports.ts`).
2. `HttpBudgetNotifier.deliver` sends it when present. The resolution itself is
   done by the notifier's caller — `PushAndEmailBudgetNotifier` already holds the
   composition point and is where a fleet is turned into recipients.
3. `apps/web` `noticeSchema` accepts `accountId` (optional, `.max(128)`).
4. `deliverBudgetNotice` unions the linked account with the claimed-report
   accounts, de-duplicated by user id, and returns `unaddressable` only when the
   union is empty.

**Green when:** `budget-notices` tests prove a fleet with **zero** claimed reports
and a linked account emails 1 with `unaddressable: false`, and that a fleet with
claims and no link is unchanged.

## Slice 6 — the web surface (`apps/web`)

1. `app/api/billing/link/route.ts` — the BFF hop. `sameOrigin` → `getSession` →
   `resolveBrowserOwner` → sign `{fleetId, accountId}` → `POST /v1/billing/link`.
   **No body is read from the request.**
2. `lib/billing-link.ts` — `readFleetLinkState()` server-side, the `link/status`
   hop, used by the page. Fails to `null` (renders nothing) rather than throwing:
   a billing read must not take down the claim page.
3. `app/claim/page.tsx` — read the state, render §6.1.
4. `app/claim/fleet-link-panel.tsx` — the client control. Ghost button, three
   states, `chipOk` when linked.

**Green when:** route + page tests cover the four states and the body-ignoring
property (A6).

## Slice 7 — the Swift model + e2e

- `packages/dossier-kit/Sources/DossierKit/FleetLink.swift` — `FleetLinkState`,
  `FleetLinkOutcome`, decoded from the wire shape, with the settings copy each
  state implies.
- `Tests/DossierKitTests/FleetLinkTests.swift` — pinned to
  `packages/contract/src/fleet-link.fixtures.json`, same loader as `BudgetTests`.
- `apps/web/e2e/fleet-link.spec.ts` — the AC matrix over the running branch.

**Green when:** `pnpm swift:gate` shows a raised `Executed N tests` for
dossier-kit, and the e2e suite passes twice.

---

## Risk register

| Risk | Mitigation |
|---|---|
| Changing `FleetLinkStore.link`'s return type breaks a caller | Only `BillingService.linkFleet` calls it; `tsgo` across the workspace proves it |
| `$setOnInsert` with `upsert` silently no-ops an existing row | That IS the semantics wanted; the returned doc is the incumbent and is what decides |
| Union in `deliverBudgetNotice` double-mails a user who both claimed and linked | De-duplicated by user id before the send loop |
| `packages/mcp` touched | Not reachable from any file in this plan; asserted as 0 diff lines in the report |
