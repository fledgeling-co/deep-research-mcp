# plan-DOS-ledger

Spec: `docs/specs/spec-DOS-ledger.md`. Seven slices, **mock first, then
vocabulary**, then the two languages, then the three consumers, then the gates.

The order is not arbitrary. The web screen does not exist in any mock, and the
fleet rule is that a screen the mocks do not carry needs a mock first — so that
is slice 1 and it is a design artefact, not a placeholder. Everything after it
builds against a mock that exists.

Each slice is committed as it goes green.

---

## Slice 1 — `design/mocks/html/dossier-web-mock.html`

The web Spend screen, which the nav has always pointed at and no mock has ever
carried.

- A new `Spend` frame: the existing budget board (already implemented at
  `/budgets`) with a **Ledger** section beneath it — the same composition the
  iOS Spend tab uses, balances above and transactions below.
- Four rows reproducing the macOS ledger's four cases verbatim: a normal
  settled run, a free-panel run at `$0.00` faint, a cancelled run keeping its
  committed cost, and — new, and absent from every existing mock — a
  `committed` in-flight row, plus the period bar and the basis sentence.
- An **empty state**. `INDEX.md`: a surface with no empty state is sketched,
  not mocked.
- `INDEX.md` updated: the web screen list gains Spend; the macOS list's
  existing Ledger entry gains the states it now carries.

**Constraint:** this file is one of the two the orchestrator's deferred
dark-scheme fix names (`--ink-faint` → `#8A8E94`, plus the three dark `*-ink`
tokens). It was owned by `DOS-reports`, which has since merged — check whether
the fix landed and apply it here if it did not, since I am now the branch
editing this file.

**Done when:** the frame renders in light and dark with 0 real contrast
failures, verified by the probe described in slice 7.

## Slice 2 — `packages/contract/src/ledger.ts`

The vocabulary, and the one place the rules live. **Extends the merged budget
model; does not fork it** — `Cents`, `formatMoney`, `ProviderId`,
`periodWindow` are imported, not redefined.

- `runLabelSchema` — `{ title, summary, provenance }`, both strings non-empty
  and `.max()`-capped (CP §1: every user-controlled string gets an explicit
  max), `provenance` a three-case enum.
- `labelFromQuestion(question)` — **total**. Trims, collapses whitespace, cuts
  at the first sentence boundary or the width limit, and never returns an
  empty title. This is the function that makes an unlabelled charge
  unrepresentable.
- `ledgerStateSchema`, `ledgerEntrySchema`, `ledgerPageSchema`.
- `ledgerMetaParts(entry)` — the mock's `8 Aug 14:09 · gemini max · panel of 5`
  assembled from data, so three clients render one string.
- `ledgerAmountStyle(entry)` — `'normal' | 'faint'`. A zero amount is faint.
  Returned as a style token rather than decided per client, for the same
  reason `MeterStyle` is.
- `encodeCursor` / `decodeCursor` — keyset on `(at, runId)`, validated,
  malformed input returns a typed failure rather than throwing.
- `LEDGER_BASIS_NOTE`.
- `commitRequestSchema` in `budget.ts` gains the required `label`.
- `ledger.fixtures.json` — the four mock rows plus edge cases, the table both
  languages read.

**Done when:** `pnpm --filter @dossier/contract test` green, including a test
that the four fixture rows format to the mock's exact strings.

## Slice 3 — `packages/dossier-kit/Sources/DossierKit/Ledger.swift`

The Swift mirror, pinned by `ledger.fixtures.json` — the same mechanism that
caught the 86-vs-87 percentage divergence in `DOS-keys-budgets`.

- `RunLabel`, `LedgerState`, `LedgerEntry`, `labelFromQuestion`,
  `ledgerMetaParts`, `ledgerAmountStyle`, `LEDGER_BASIS_NOTE`.
- Tests read the fixture file and assert identical output, including the
  label-truncation edge cases, where two languages' string handling most
  plausibly diverges (grapheme clusters, not UTF-16 units).

**Done when:** `pnpm swift:gate` shows the dossier-kit count rising from 73,
read from `Executed [0-9]+ tests` rather than from the tail.

## Slice 4 — `apps/api` — the ledger module

- `LedgerStore` port + memory and Mongo implementations, following
  `budget.*.stores.ts` exactly. One document per `{ fleetId, runId }`;
  `{ fleetId, at: -1, runId: -1 }` index for the keyset page.
- `record` is called from `BudgetsService.commit`, inside the same flow that
  moves the number, so a committed charge without an entry is not a state the
  service can reach.
- `settle` amends the entry's amount and state; `cancel` sets state and leaves
  the amount alone.
- `PATCH` upgrades a `provisional` label to `generated`; it may never downgrade
  a `generated` one.
- `GET /budgets/ledger` — page + whole-period summary, device-credential
  guarded like every other budgets route, malformed cursor → 400.

**Done when:** `pnpm --filter @dossier/api test` green with the concurrency and
pagination cases from spec §10.

## Slice 5 — `apps/web` — the Spend screen's ledger

- `apps/web/lib/ledger.ts` — typed client, mirroring `lib/budgets.ts`.
- A server-rendered `Ledger` section on `/budgets`, `force-dynamic` for the
  same reason the budget board is.
- All four row shapes, the period bar, the basis note, the empty state, and a
  "Load more" that walks `nextCursor`.
- CSS module using existing tokens only — no literal colours (CP §6.15).

**Done when:** `pnpm --filter @dossier/web test` green.

## Slice 6 — `apps/macos` — the Ledger section

- `AppCore/Presentation/LedgerModel.swift` — the presentation model over
  `DossierKit`'s types. Pure, testable, and the place the design rules are
  asserted: a `committed` row yields no terminal style and no meter.
- `DossierUI/Ledger/LedgerView.swift` — the section, built to the macOS mock's
  three-line row and 70pt mono amount column.
- Registered in `SectionCatalog` so the window's navigation carries it, next to
  the Keys & budgets section that already exists.

**Done when:** `pnpm swift:gate` green with the macOS count risen from 264.

## Slice 7 — gates and verification

- `pnpm gate --force` (never a cached replay), `pnpm swift:gate`,
  `pnpm gate:all`.
- `pnpm mcp:gate` is **not** run and `packages/mcp` is verified at **0 diff
  lines** — it is off limits to this fleet.
- Contrast sweep over the new web mock frame and the built web page, light and
  dark, with the theme asserted **in the same probe that reports the result**
  (the failure mode that once reported a light-scheme pass as a dark one).
  The probe rasterises colour through a canvas and resolves each element's own
  painted background; it excludes no pair by name; and it is negative-controlled
  by injecting a known-bad value and confirming it is reported.
- The four acceptance criteria that are checkable by grep — no render path
  producing a bare row — asserted as tests, not as a claim.
