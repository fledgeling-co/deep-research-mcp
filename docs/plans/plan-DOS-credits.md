# plan-DOS-credits — six slices, the vocabulary before either client

**Spec:** `docs/specs/spec-DOS-credits.md`
**Branch:** `feature/DOS-credits` off `ai/monorepo-and-design-contract`
**Worktree:** `.worktrees/DOS-credits`

Bottom-up, because the ledger union in slice 1 changes a shape that four merged
consumers read. Doing it first means the compiler enumerates every one of them
rather than a reviewer trying to remember them.

## Shared-surface warning for the merge

Two sibling runners are live in this wave and both are likely to touch files
this branch also touches:

| File | Also touched by | Resolution rule |
|---|---|---|
| `packages/contract/src/index.ts` | any item adding a module | Take both export lines. A duplicate export name is a compile error, which is the right place to find out — it is how the merged `RunTier` collision surfaced. |
| `apps/api/src/app.module.ts` | `DOS-auth-billing`, `DOS-cloud-sync` | Take both module registrations. |
| `apps/api/src/pairing/ports.ts` | `DOS-auth-billing` **owns** `Entitlements` | **Take theirs.** This branch only reads the port and adds no field to it. |
| `pnpm-lock.yaml` | both | Never hand-merge. Delete, `pnpm install`, commit the regenerated file. |

No new dependency is added by this branch, so its lockfile delta should be
empty. If it is not, that is a mistake to investigate rather than commit.

---

## Slice 1 — the vocabulary (`packages/contract`)

**New:** `src/credits.ts`, `src/credits.test.ts`, `src/credits.fixtures.json`.
**Changed:** `src/ledger.ts` (the row union), `src/ledger.test.ts`,
`src/ledger.fixtures.json`, `src/index.ts`.

1. **`ledgerEntrySchema` becomes a discriminated union on `kind`.** The `run`
   arm is the merged object, field for field, plus `kind: 'run'`, keeping its
   `superRefine` sum and free-panel checks. The `credit-purchase` arm is
   `{ kind, purchaseId, label, amountCents (min 1), state, at }` and carries no
   engine, no panel and no charges.
2. **Row helpers narrow rather than branch on a boolean.** `ledgerMetaParts`,
   `formatLedgerAmount` and `ledgerAmountStyle` all `switch (entry.kind)` with
   the exhaustiveness `default` CP §1 requires. A purchase's amount is
   `+$25.00`; its meta line is `9 Aug 10:31 · credit top-up`, appending
   `committed` while a payment is unconfirmed.
3. **`ledgerEntryId`** — one accessor returning `runId` or `purchaseId`, so the
   clients have a list key without either of them knowing which arm they hold.
4. **`purchaseLabel(cents)`** in `label.ts`'s idiom: total, no model call, so
   DOS-ledger's "a charge cannot be unlabelled" holds for the new arm with no
   new mechanism.
5. **`credits.ts`** — `creditBalanceSchema` (available / committed / lifetime,
   all `Cents`), `creditsViewSchema` (the union of §4), `TOP_UP_OPTIONS`,
   `runsEstimate` (the `≈ 6–24 fast runs` band, derived from the same tier
   bands the composer uses), `decideFunding`, `creditRefusalSchema`,
   `startTopUpRequestSchema`, `grantCreditsRequestSchema`, and the stated
   sentences (`CREDITS_GATE_REASON`, `CREDITS_SPEND_RULE`,
   `PAYMENTS_NOT_CONNECTED`, `CREDITS_NO_EXPIRY_NOTE`).
6. **`decideFunding` composes with `decideSpend`.** It partitions requested
   providers by `keyState`, delegates the keyed set to `decideSpend` verbatim,
   and checks the unkeyed set against the one balance in aggregate. Refusals
   from either source come back in one list.

**Consumers the union breaks, all fixed in this slice:**
`apps/api/src/ledger/{ports,ledger.service}.ts`,
`apps/api/src/persistence/ledger.{memory,mongo}.store.ts` and
`ledger.schemas.ts`, `apps/web/app/budgets/ledger-rows.ts`.

**Gate:** `pnpm --filter @dossier/contract test`, then the workspace typecheck.

## Slice 2 — the Swift mirror (`packages/dossier-kit`)

**New:** `Sources/DossierKit/Credits.swift`,
`Tests/DossierKitTests/CreditsTests.swift`.
**Changed:** `Sources/DossierKit/Ledger.swift`, `Tests/.../LedgerTests.swift`.

`LedgerEntry` becomes an enum with the same two arms and the same coding keys,
decoding `kind` first. `LedgerRow.metaParts` / `.amount` / `.amountStyle` switch
over it. `Credits.swift` mirrors the balance, the view union, `runsEstimate` and
`decideFunding`.

Both suites read `credits.fixtures.json` and the extended `ledger.fixtures.json`,
so drift on either side fails the other side's suite — the mechanism that caught
the 86-vs-87 percentage divergence in `DOS-keys-budgets`.

**Gate:** `pnpm swift:gate`, reading `Executed [0-9]+ tests` and never the tail.

## Slice 3 — the API (`apps/api`)

**New:** `src/credits/{credits.module,credits.controller,credits.service,ports}.ts`,
`src/credits/dto/credits.dto.ts`, `src/credits/credits.service.spec.ts`,
`src/persistence/credits.{memory,mongo}.store.ts`, `credits.schemas.ts`.
**Changed:** `src/budgets/budgets.service.ts` (funding routing inside
`preflight`/`commit`), `src/persistence/persistence.module.ts`,
`src/app.module.ts`, `src/ledger/*` for the union.

- `GET /credits` — the view, gated through the **existing** `Entitlements` port.
- `POST /credits/top-up` — asks the `CreditPayments` port for a handoff. With
  no provider wired it returns the stated refusal and grants nothing.
- `grantFromPayment` — service-level, idempotent on the payment id, writes the
  balance and the ledger purchase row in one call for the same reason
  `BudgetsService.commit` writes its ledger row inline: a separate "now record
  it" step opens a window where money exists with nothing saying what it is.
- `BudgetsService.commit` consults `decideFunding` first; credit-funded
  providers reserve against the balance, key-funded ones take the existing path
  untouched.
- `LedgerService.summarise` filters to run rows.

**Gate:** `pnpm --filter @dossier/api test`.

## Slice 4 — the web mock

**Changed:** `design/mocks/html/dossier-web-mock.html`,
`design/mocks/html/INDEX.md`.

Two frames on the Spend screen, above `Balances · August`: entitled and not
subscribed. Built in the mock's own classes, no new tokens. The entitled frame's
`+ $100` is the viewport's one red fill and the existing Spend frame therefore
keeps none — checked, not assumed.

## Slice 5 — the web surface (`apps/web`)

**New:** `app/budgets/credits-panel.tsx`, `credits-panel.ts`,
`credits-panel.test.tsx`, `lib/credits.ts`, `credits.module.css`.
**Changed:** `app/budgets/page.tsx`.

Server component. The panel is fetched independently of the budget board and its
failure is not fatal, exactly as the ledger section already is. `toPanel()`
holds every decision so the gate rule is asserted against a value rather than
against markup.

## Slice 6 — macOS (`apps/macos`)

**New:** `Sources/AppCore/Presentation/CreditsModel.swift`,
`Sources/DossierUI/Credits/CreditsView.swift`,
`Tests/AppCoreTests/CreditsModelTests.swift`,
`Tests/DossierUITests/CreditsViewTests.swift`.
**Changed:** `Sources/DossierUI/Window/RootWindow.swift` — the `.credits`
section renders the real view once loaded, keeping the shell's empty state
until then, exactly as `.ledger` and `.keys` already do.

`CreditsModel` is a union mirroring the contract's, so the Mac cannot render a
top-up control without an entitlement any more than the wire can describe one.

## Slice 7 — gates and status

`pnpm gate --force` (never cached), `pnpm swift:gate`, `pnpm mcp:gate` only to
prove `packages/mcp` is untouched, and a `git diff --stat` on `packages/mcp`
showing zero lines. Spec status to In review with what was verified and what was
not.
