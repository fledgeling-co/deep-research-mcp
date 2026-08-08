# plan-DOS-auth-billing

Spec: [`docs/specs/spec-DOS-auth-billing.md`](../specs/spec-DOS-auth-billing.md).
Branch `feature/DOS-auth-billing`, worktree `.worktrees/DOS-auth-billing`, rebased
onto `ai/monorepo-and-design-contract`.

Four slices, bottom-up. Each ends green and is committed on its own, so an outage
costs one slice rather than the run.

---

## Slice 1 — `packages/contract/src/entitlement.ts`

The vocabulary, pure, with no I/O. Everything else imports it.

**Imports, never restates:** `Cents`, `centsSchema`, `formatMoney` from `./budget`.

- `PLAN_IDS = ['monthly','quarterly','annual']`, `planSchema`.
- `BillingPlatform = 'web' | 'app-store'`.
- `PLANS: readonly PlanDescriptor[]` — per plan: `webCents`, `appStoreCents`,
  `label`, `months`, and `crossPlatformNote(platform)`. Values verbatim from the
  two mocks (§2.4 of the spec).
- `appStoreUplift(plan): number` — measured, not computed from a constant.
- `EntitlementSource = 'stripe' | 'apple'`.
- `entitlementRecordSchema` — what one till told us: `source`, `planId`,
  `currentPeriodEnd`, `graceUntil | null`, `revokedAt | null`,
  `cancelAtPeriodEnd`, plus the source's own key (`stripeSubscriptionId` /
  `originalTransactionId`).
- `EntitlementStatus = 'active' | 'grace' | 'lapsed' | 'revoked'`, derived by
  `statusOf(record, now)`. `revokedAt` is checked first and is terminal.
- `isEntitledStatus(status)` — `active` and `grace` only, one place.
- `reconcile(records, now): Reconciliation` — the winner (latest expiry, Apple on
  a tie), `alsoActive`, and the `CloudEntitlement` the API port already returns.
- `purchaseOffer(reconciliation, platform): PurchaseOffer` — the union whose
  `offer` case is the only one carrying plans (spec §2.3).
- `CLOUD_UNAVAILABLE_NOTE`, `FREE_TIER_NOTE`, `statusChip(...)` — the copy, once.
- `entitlement.fixtures.json` — the cross-language table Swift reads too.

Tests: `entitlement.test.ts`. Price invariants (App Store ≥ web, uplift in
`[14%,16%]`), the status machine at each boundary including the exact instant of
expiry, revocation beating an unexpired period, reconciliation across both tills
in both orders, and — the structural one — that no `purchaseOffer` result carrying
an entitlement also carries plans.

Export from `src/index.ts`. **Check the barrel compiles**: the Wave 3 merge broke
on a duplicate `RunTier` exported from two modules.

## Slice 2 — `packages/dossier-kit` Swift mirror

`Sources/DossierKit/Entitlement.swift` — the same catalogue, `statusOf`,
`reconcile` and `purchaseOffer`, and `SubscriptionPurchasing`, the protocol the
StoreKit 2 adapter implements. `Tests/DossierKitTests/EntitlementTests.swift`
reads `packages/contract/src/entitlement.fixtures.json` by the same
`#filePath`-relative walk `LedgerTests.swift` uses, so a drift on either side
fails the other side's suite.

The concrete StoreKit adapter is written and compiled but **not** unit-tested:
`Transaction.currentEntitlements` needs a StoreKit test configuration and a
signed build, which this gate has neither of. Recorded as unverified rather than
asserted.

Gate: `pnpm swift:gate`, grepping `Executed [0-9]+ tests` — the tail of
`swift test` prints a green `0 tests` from swift-testing beside the real counts.

## Slice 3 — `apps/api` `BillingModule`

- `billing/ports.ts` — `ENTITLEMENT_STORE`, `FLEET_LINK_STORE`,
  `WEBHOOK_EVENT_LOG` (idempotency), `CHECKOUT` (the Stripe session port, so the
  service tests without the SDK).
- `billing.service.ts` — `entitlementFor(accountId)`, `applyStripeEvent`,
  `applyAppleNotification`, `linkFleet`, `adoptUnboundRecord`. Pure decisions
  come from the contract; this orchestrates and persists.
- `StoredEntitlements implements Entitlements` replaces `NoEntitlements` in
  `persistence.module.ts` — fleet → account → records → `reconcile`. An unlinked
  fleet answers with `CLOUD_UNAVAILABLE_NOTE`, which is what `NoEntitlements`
  already did, so no surface changes shape.
- `billing.controller.ts` — `POST /v1/billing/webhooks/stripe`,
  `POST /v1/billing/webhooks/apple` (both `@Public`, signature-verified before
  parse, `@RawBody()`), `POST /v1/billing/checkout`, `GET /v1/billing/entitlement`.
  `main.ts` gains `{ rawBody: true }`.
- Memory + Mongo stores in `persistence/`, schema mirroring the contract's enums
  per CP §6.3, unique indexes on `(source, sourceKey)` so a retried webhook
  cannot double-insert, and `findOneAndUpdate(..., upsert)` never `findOne`-then-
  `create`.

Tests: `billing.service.spec.ts` — the Apple-purchase-then-web-read path (A1),
refund revoking mid-period (A4), replayed event ids being no-ops, out-of-order
delivery, an unlinked fleet, and the Mac-still-works-while-lapsed regression (A3).

## Slice 4 — `apps/web`

- `app/login/page.tsx` rebuilt against the OTP mock: mono six-box code entry, one
  red `Continue`, `Check your email` copy, the dev-login button gated by a server
  answer rather than `process.env.NODE_ENV` in client code (BP §24).
- `app/pricing/page.tsx` + `pricing-client.tsx` — the three cards, App Store
  disclosure, the free-path sentence, driven by `purchaseOffer` so the entitled
  state cannot render a Subscribe button.
- `lib/entitlement.ts` — the web's read of the shared collection, mirroring the
  API's schema, with a parity test.
- `app/api/billing/checkout/route.ts` — session auth, then the API (BFF, BP §24).
- The nav chip in `app/devices/app-nav.tsx`, from the same `statusChip`.

Tests: `vitest` over the pure view models; a Playwright spec for the pricing page
in both states.

---

## Gates

`pnpm gate --force` (never cached), `pnpm swift:gate` (grep the real counts),
`pnpm mcp:gate` only to prove `packages/mcp` is untouched — the expected diff
there is zero lines. `external-model-clis: off` — codex: opted out.

## Risks

1. **A second device/money/plan type.** Mitigated by importing from
   `./budget` and by the barrel, which is where Wave 3's duplicate `RunTier` was
   caught.
2. **`main.ts` and `app.module.ts` are shared registration files** — a sibling
   runner adding a module touches them too. Expect a conflict there and resolve
   by keeping both registrations.
3. **StoreKit cannot be tested here.** Stated in the report, not papered over.
4. **`$37.90`** may be a mock typo for `$37.95`; carried as-is with a flag.
