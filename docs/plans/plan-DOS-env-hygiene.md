# plan-DOS-env-hygiene — implementation

**Spec:** `docs/specs/spec-DOS-env-hygiene.md`
**Tier:** Small (four independent slices; D4 is the only one with real surface area)
**Branch:** the fleet worktree's own branch, cut from `ai/monorepo-and-design-contract`

Four slices, each committed as it goes green. They touch disjoint files, so a
failure in one never strands another.

---

## Slice 1 — D1, one entry per key

**`apps/web/.env.example`**
Delete line 20's `JWT_SECRET=` and fold line 19's comment into the line 11
header, which already carries the same instruction. Net: one key, one comment
block, `RESEND_*` keeps its own header.

**`scripts/env-example-lint.mjs`** (new)
Follows `scripts/a11y-checks.mjs`: pure exported functions plus a CLI tail.

- `duplicateKeys(text)` → `[{ key, lines }]`. Parses `^KEY=` only, so a `KEY=`
  inside a comment or a value is not a declaration.
- `findEnvExamples(root)` → every `.env.example` under `root`, skipping
  `node_modules`, `.next`, `.git`, `.worktrees`, `dist`.
- `lintEnvExamples(root)` → `{ file, key, lines }[]`.
- CLI: prints each finding and exits 1, else prints the file count and exits 0.

**`apps/web/lib/env-example.test.ts`** (new)
Imports the module and asserts `lintEnvExamples(repoRoot)` is empty, printing
file + key on failure. A second case runs `duplicateKeys` over an inline fixture
with a planted duplicate and a decoy (`# JWT_SECRET=` and a value containing
`=`), proving the guard would have caught the real one.

Repo root from `import.meta.dirname` → `../../..`.

**Gate:** `apps/web` vitest picks up `lib/**/*.test.ts` — no config change.

---

## Slice 2 — D2, the decision records

**`docs/decisions/README.md`** (new) — what the directory is, the `DR-NNNN-slug`
naming, the four fields every record carries (Status, Decision, Why,
Reversal cost), and that `Provisional` is a legitimate terminal state for a
record whose decision is genuinely the owner's.

**`docs/decisions/DR-0001-anonymous-report-retention.md`** (new)
Status **Provisional — awaiting the owner (APPS-00 open question 3)**. Decision:
180 days, via `REPORT_ANON_RETENTION_DAYS`. Why: reports published without an
account cost storage for ever otherwise, and claiming is the escape hatch.
Reversal cost: one env var, no deploy of new code, and it applies to already
published reports because expiry is evaluated at read time. Alternatives: 30 / 90
/ never-expire, each with what it changes.

**`docs/decisions/DR-0002-report-pages-are-noindex.md`** (new)
Status **Accepted**. Decision: `<meta name="robots" content="noindex">` on the
document plus `X-Robots-Tag: noindex, nofollow` on `/r/:path*` for the download
routes. Why: the 22-character, ≥128-bit slug IS the access control
(`spec-DOS-reports.md` AC4, A12) — an index defeats a capability URL. Reversal
cost: two lines, and it would need a different access-control story first.

**Citations added** (comment-only, no behaviour):
- `apps/web/lib/reports/availability.ts` — the `anonymousRetentionDays` doc
  comment cites DR-0001.
- `apps/web/next.config.ts` — the `X-Robots-Tag` comment cites DR-0002.
- `apps/web/app/r/[slug]/document.tsx` — the `noindex` prop's comment cites
  DR-0002.

No value changes. `apps/web/lib/reports/reports.test.ts` already asserts the 180
default; it stays green untouched, which is the proof of A2.5.

---

## Slice 3 — D3, close the write door

**`packages/contract/src/budget.ts`**
Beneath `BUDGET_PERIODS`, add:

- `SELECTABLE_BUDGET_PERIODS = ['calendar-month'] as const` with the comment
  explaining wire-vocabulary vs selectable-set, citing
  `spec-DOS-keys-budgets.md` §3.2 for why the wire keeps all three.
- `selectableBudgetPeriodSchema = z.enum(SELECTABLE_BUDGET_PERIODS)`.
- `SelectableBudgetPeriod` type.

Change `setBudgetRequestSchema.period` from `budgetPeriodSchema.default(...)` to
`selectableBudgetPeriodSchema.default('calendar-month')`. `budgetSchema`,
`budgetPeriodSchema`, `BUDGET_PERIODS`, `periodWindow` and
`UnsupportedPeriodError` are untouched.

Export the new names from the package index if `budget.ts` is not re-exported
wholesale — check first.

**`apps/api/src/budgets/dto/budgets.dto.ts`**
`SetBudgetDto.period`: `@IsIn([...BUDGET_PERIODS])` → `@IsIn([...SELECTABLE_BUDGET_PERIODS])`,
with a comment naming the 500 this prevents. Swap the import.

**Tests**
- `packages/contract/src/budget.test.ts` — `setBudgetRequestSchema` accepts
  `calendar-month`, defaults when absent, and **rejects** both others. The
  existing `periodWindow` throw cases stay exactly as they are (A3.4).
- `apps/api/src/budgets/budgets.service.spec.ts` or the DTO's own spec — a
  validated `SetBudgetDto` carrying `rolling-30d` fails validation. Locate how
  the suite validates DTOs and follow it; if DTOs are not currently unit-validated
  there, add the case in the contract test only and say so.

**Swift:** unchanged. `packages/dossier-kit`'s enum keeps all three, which is the
point.

---

## Slice 4 — D4, the billing portal

Built inner-out so each layer is green before the next.

**4a — the mock** (`design/mocks/html/dossier-web-mock.html`)
A new `<figure>` immediately after the "Pricing · pairing · claiming" figure,
holding a `g3` grid with one `.bw` frame at `/pricing`: the `chip chip-ok
Subscribed · monthly`, the one-entitlement note, and a full-width
`btn btn-ghost` **Manage subscription**. Figcaption states the state and why the
control is ink rather than red. Zero red fills on the new figure.

**4b — the port + adapter** (`apps/api/src/billing/`)
- `ports.ts`: `PORTAL_SESSIONS` symbol, `PortalSession = { url: string }`,
  `interface PortalSessions { create(input: { subscriptionId: string; returnUrl: string }): Promise<PortalSession> }`.
- `billing.adapters.ts`: `StripeBillingPortal implements PortalSessions`.
  `STRIPE_SECRET_KEY` or throw; `assertAllowedReturnUrl(returnUrl)`;
  `GET https://api.stripe.com/v1/subscriptions/{id}` → `customer` (string, or the
  `id` of an expanded object); `POST https://api.stripe.com/v1/billing_portal/sessions`
  with `customer` + `return_url`; read `url`, require `https://`. Both fetches
  set `AbortSignal.timeout(10_000)` (CP §6.12) and log status only, never the
  body (CP §4 A09).
- `billing.module.ts`: bind `PORTAL_SESSIONS` to `StripeBillingPortal`.

**4c — the service** (`billing.service.ts`)
`startPortal({ accountId, returnUrl, now })`:
1. `viewForAccount(accountId, 'web', now)`.
2. `offer.kind === 'offer'` → `{ ok: false, reason: 'No subscription to manage.' }`.
3. `offer.manageAt !== 'stripe-portal'` → `{ ok: false, reason: offer.note }`.
4. `listForAccount(accountId)`, take the live `source === 'stripe'` record → its
   `sourceKey`. None → `{ ok: false, reason: … }`.
5. `portal.create({ subscriptionId, returnUrl })` → `{ ok: true, url }`.

Inject `PORTAL_SESSIONS`.

**4d — the API route** (`billing.controller.ts`)
`@Post('portal') @UseGuards(InternalSignatureGuard) @Throttle({ default: { limit: 20, ttl: 60_000 } })`
taking a `StartPortalDto { accountId, returnUrl }` mirroring `StartCheckoutDto`,
returning the same union `startCheckout` returns.

**4e — the web BFF** (`apps/web/app/api/billing/portal/route.ts`, new)
A near-copy of the checkout route, and deliberately so — same session-first
ordering, same origin check, same 503 on missing config, same signed hop, same
discriminated-union parse. Body: none (there is nothing to choose). `returnUrl`
is `${NEXT_PUBLIC_APP_URL}/pricing`.

**4f — the client** (`apps/web/app/pricing/pricing-client.tsx`)
In the non-`offer` branch, when `manageAt === 'stripe-portal'`, render a
`btn btnFull` (ghost — **not** `btnRed`) **Manage subscription** that POSTs to
`/api/billing/portal` and assigns the returned URL, with the same busy/error
handling `subscribe()` has. `app-store-settings` keeps today's sentence and gets
no control. Extract the fetch-and-assign into a small shared helper rather than
duplicating the body-reading logic twice.

Check `apps/web/app/account.module.css` for a ghost class; if the pricing surface
has none, add one alongside `btnRed` following DESIGN.md, not invented.

**Tests**
- `billing.service.spec.ts`: portal URL for a Stripe-entitled account; `ok:false`
  for no subscription; `ok:false` for an Apple-sourced entitlement.
- `billing.adapters.spec.ts`: `assertAllowedReturnUrl` refusal, and the
  two-call sequence against a stubbed `fetch`.
- `apps/web/lib` or an `app/pricing/*.test.ts`: the entitled branch renders the
  control for `stripe-portal` and not for `app-store-settings`, and the control
  carries no red class (A4.7).

---

## Gates

Run last so no wrapper masks the exit code.

1. `pnpm exec turbo run lint typecheck build test --force` — confirm the
   `Cached:` line reads `0 cached` and no `FULL TURBO`.
2. `pnpm mcp:gate` is **not** run and `packages/mcp` must show 0 diff lines —
   verified with `git diff --stat`.
3. Swift is untouched by design; `pnpm swift:gate` is not required unless a diff
   lands under `apps/macos`, `apps/ios`, `packages/dossier-kit` or
   `packages/typefaces`.

## Risks

- **`current_period_end` / subscription retrieval shape.** The adapter reads
  only `customer` and tolerates it being either a string or an expanded object.
- **A ghost button class may not exist on the pricing surface.** Checked in 4f
  before writing; DESIGN.md decides, not invention.
- **Turbo cache.** `--force` every time; a `FULL TURBO` line invalidates the
  evidence.
