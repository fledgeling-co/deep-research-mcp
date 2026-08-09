# plan-DOS-fleet-unlink

**Spec:** [`spec-DOS-fleet-unlink.md`](../specs/spec-DOS-fleet-unlink.md)
**Tier:** Standard — 6 slices, 2 languages, one new field on a shipped collection.
**Branch:** `feature/DOS-fleet-unlink`

Each slice is committed as it goes green. Slice 0 (the mock) is already on the branch.

---

## Slice 1 — the vocabulary (`packages/contract`)

`src/entitlement.ts`, appended beside the link vocabulary it mirrors:

- `fleetReleaseOutcomeSchema` / `FleetReleaseOutcome` — the three-case union of spec §7,
  `discriminatedUnion` on `kind`, every member `.strict()`. `not-linked` and
  `owned-elsewhere` carry no `restored`.
- `FleetReleaseClaim = FleetReleaseOutcome['kind']` — derived, not declared, so the port
  signature and the wire shape cannot drift into three cases and two.
- `stateAfterRelease(outcome): FleetLinkState` — the mirror of `stateOfOutcome`.
- `FLEET_LINK_SUPPORT_NOTE` — the §6 statement.

`src/fleet-link.fixtures.json` gains the release outcomes, so the Swift suite keeps
reading one file.

**Green when:** `pnpm --filter @dossier/contract test` passes with the new cases.

## Slice 2 — adoption is stamped (`apps/api`)

The field spec §4 turns on, before anything can release.

- `billing/ports.ts`: `EntitlementDoc.adoptedAt: number | null`, documented as what makes
  release the inverse of adoption rather than an inference about it.
- `persistence/billing.schemas.ts`: `adoptedAt: { type: Number, default: null }`.
- Both stores' `adoptFleetRecords` set it alongside `accountId`.
- `persistence/billing.stores.contract.ts`: `makeEntitlement` defaults it; a case asserts
  adoption stamps it and that `apply` acquiring an account from an event does not.

**Green when:** the shared store-contract suite passes against **both** stores.

## Slice 3 — release, in the stores (`apps/api/src/persistence`)

- `FleetLinkStore.release(fleetId, accountId): Promise<FleetReleaseClaim>`.
  **Mongo:** `findOneAndDelete({ fleetId, accountId })` — the account id is the
  authorisation and it is in the filter (spec §3). Nothing deleted ⇒ one read to
  separate `not-linked` from `owned-elsewhere`.
  **Memory:** the map's value becomes `{ accountId, linkedAt }` so B6 is provable against
  both stores rather than only against mongod.
- `EntitlementStore.releaseFleetRecords(fleetId, accountId): Promise<number>` —
  `updateMany({ fleetId, accountId, adoptedAt: { $ne: null } }, { $set: { accountId: null,
  adoptedAt: null, updatedAt } })`.
- Shared store-contract cases for B1, B2, B3, B4, B5, B6.

**Green when:** the shared suite passes against memory and against a real `mongod`
(`billing.stores.mongo.spec.ts`), including the `{fleetId}` unique index.

## Slice 4 — the operation (`apps/api/src/billing`)

- `BillingService.releaseFleet(fleetId, accountId): Promise<FleetReleaseOutcome>` —
  link row first, records second (spec §4, fail toward the recoverable state); a refusal
  calls `releaseFleetRecords` **not at all**, mirroring `linkFleet`.
- `billing.controller.ts`: `POST /v1/billing/link/release`, `InternalSignatureGuard`,
  `LinkFleetDto`, throttled — a leaked secret should not also be an unlimited detach
  hammer. A refusal is a 200 carrying its `kind`, matching `link`.
- `billing.service.spec.ts` + controller spec.

**Green when:** `pnpm --filter @dossier/api test` passes.

## Slice 5 — the hop and the route (`apps/web`)

- `lib/billing-link.ts`: the path union gains `'link/release'`. No other change — the
  signing rule is already in one place.
- `app/api/billing/link/release/route.ts`: **no body**, session + `resolveBrowserOwner`,
  origin check, `fleetReleaseOutcomeSchema.safeParse` on the way back. The header states
  the two proofs, as its sibling does.
- Route tests: B7, unauthenticated, cross-origin, unconfigured billing.

## Slice 6 — the panel (`apps/web/app/claim`)

- `fleet-link-panel.tsx`: `linked` gains a ghost `Detach these machines`; a confirm state
  naming what stops working; `owned-elsewhere` gains `FLEET_LINK_SUPPORT_NOTE`.
  `stateAfterRelease` decides what renders next — the panel does not.
- `fleet-link-panel.test.tsx`: the confirm is reachable and escapable, the copy names all
  three consequences, `not-linked` lands on `unlinked` rather than on an error, and no
  state spends a filled red (B10).

**Green when:** `pnpm --filter @dossier/web test` passes.

## Slice 7 — e2e (`apps/web/e2e/fleet-link.spec.ts`)

Appended to the existing describe blocks rather than a new file: the same fixtures
already stand up a signed-in browser with a device credential.

B1, B2, B3, B7 and B10 end to end, plus the confirm being required — pressing `Detach`
once must not detach. Run green twice.

## Gates

`pnpm exec turbo run lint typecheck build test --force` (assert `0 cached`);
`pnpm mcp:gate` only if `packages/mcp` diffs, which it must not. No Swift surface
changes, so `swift:gate` is asserted by a zero diff rather than run.

`codex: opted out` — the fleet contract sets `external-model-clis: off`, so every
review gate runs in-family.
