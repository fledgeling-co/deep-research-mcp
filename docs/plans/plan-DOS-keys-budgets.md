# plan-DOS-keys-budgets

Spec: `docs/specs/spec-DOS-keys-budgets.md`. Six slices, bottom-up: the
vocabulary first so every consumer compiles against one shape, then the two
native mirrors, then the two web surfaces. Commit per slice.

## Slice 1 — `packages/contract/src/budget.ts`

The shared vocabulary. Nothing else can be written until this exists, because
four surfaces would otherwise each invent a period.

- `Cents` (integer minor units) + `formatMoney` / `formatPair`, pinned to the
  mock's strings.
- `PROVIDERS`: the five from APPS-00, each with `label` and `consoleUrl` (the
  `Get a key ↗` link) and `keyPrefix` (`sk-`, `pplx-`, `sk-proj-`, `xai-`).
- `budgetPeriodSchema`, `periodWindow(period, now, zone)` → `{ start, end,
  label, resetLabel }`. Half-open. Only `calendar-month` implemented; the other
  two refuse with a stated reason.
- `budgetPositionOf({ limit, spent, committed, warnThreshold })` → `{
  fraction, tone, meter, remaining }`. `meter` is `ink-fill` | `hatched` —
  **no red case exists**.
- `decideSpend()` per spec §6.
- `decideNotice()` per spec §7.
- `maskKey()` — prefix + a fixed-width bullet run + last four.
- Zod schemas for every wire shape, exported through `index.ts`.

Tests: `budget.test.ts`. Month boundary, leap year, formatting parity with the
mock, every `decideSpend` rule, the latch and its rollover, masking length.

## Slice 2 — `packages/dossier-kit/Sources/DossierKit/Budget.swift`

The Swift mirror, the way `PairingPolicy.swift` mirrors `policy.ts`. Consumed
by macOS now and by iOS when its shell exists (spec §4).

- `BudgetPeriod`, `BudgetPosition`, `MeterStyle` (`inkFill` / `hatched`),
  `BudgetTone`, `SpendDecision`, `NoticeDecision`, `maskKey`.
- Decodes integer cents into `Decimal`.
- `BudgetTests` runs the **same fixture table** as `budget.test.ts` — the two
  implementations are pinned to each other, not each to itself.

`apps/macos` does not depend on `dossier-kit` today (its `Package.swift` has
no external dependency and the app links `DossierUI`). Rather than restructure
another feature's package graph, `AppCore` keeps its own
`BudgetPresentation` — which already exists and already has no red case — and
the fixture table is shared as a **checked-in JSON file** both suites read.
That is the smaller change and it still fails loudly on drift.

## Slice 3 — `apps/api` `BudgetsModule`

Pattern-matched to `DevicesModule`: ports → memory + Mongo stores → service →
controller, all behind `DeviceCredentialGuard` and scoped by `fleetId` from
the credential, never from the body (CP §4 A01).

- `ports.ts` — `BudgetStore`, `UsageStore`, `Notifier`.
- `GET /v1/budgets` · `PUT /v1/budgets/:provider` · `DELETE
  /v1/budgets/:provider` · `POST /v1/budgets/preflight` · `POST
  /v1/budgets/commit` · `POST /v1/budgets/settle`.
- Usage rows keyed `{ fleetId, provider, periodStart }` — unique compound
  index, so a rollover cannot double-insert.
- Commit is atomic: `findOneAndUpdate` with `$inc` on `committedCents`,
  upserting the period row. The preflight decision is re-run **inside** the
  commit against the freshly-read row (CP §6.14: re-check at process time),
  so two concurrent commits cannot both fit in one remainder.
- Notification fan-out: latch written in the same update as the spend, send
  after. Resend + APNs, both behind a port so the spec tests assert calls
  rather than network.
- Rate-limited (CP §6.11) — every mutating route, keyed by device.

Tests: `budgets.service.spec.ts` covering A1, A2, A3, A6, A7, A8.

## Slice 4 — `apps/web`

- `app/budgets/page.tsx` + `budgets-client.tsx` + `budgets.module.css`,
  following `/devices` exactly (server component reads, client component
  mutates through the route handlers).
- `components` for the aside (reused on the dashboard when one exists) and the
  refusal card, both from the mock.
- `app/api/budgets/route.ts` and `[provider]/route.ts`.
- `emails/budget-warning.tsx` — the Resend template, wording from the iOS
  push (`Perplexity budget at 87% — $2.60 left of $20 this month`).
- The server-side-storage disclosure sits on the budgets card, per the mock.

Tests: vitest over the presentation decisions; Playwright over the three tones
and the refusal.

## Slice 5 — `apps/macos`

- `AppCore/State/ProviderKeyStore.swift` — Keychain-backed, protocol-fronted
  so tests inject an in-memory backend. Read returns the **masked** string;
  the plaintext is reachable only by the run path, never by the view.
- `AppCore/Presentation/KeysBudgetsModel.swift` — rows, tones, the four card
  treatments, the accent budget (zero filled reds).
- `DossierUI/Keys/KeysBudgetsView.swift` + `BudgetMeter.swift` — the hatched
  meter drawn as a `Canvas` stripe pattern, no red fill available.
- Two intent kinds: `setBudget`, `setProviderKey` (payload carries a Keychain
  reference, never the secret).
- `ShellSection.keys` stops rendering its empty state when rows exist.

Tests: `swift test` — store round-trip, masking, tone boundaries against the
shared fixture table, accent budget, and `RunStoreBoundaryTests`' rule that no
new writer escapes its directory.

## Slice 6 — gates and verification

`pnpm gate --force`, `pnpm macos:gate`, `pnpm mcp:gate` (must be untouched),
and a contrast sweep over the new web surface in **both** schemes that
resolves each element's own painted background and computes the ratio —
never excluding a pair by name (DESIGN.md §2).
