# spec-DOS-env-hygiene — four defects found in passing

**Status:** In Review
**Surface:** web · api
**Priority:** P2
**Brief:** `docs/features-to-triage/DOS-env-hygiene.md`
**Plan:** `docs/plans/plan-DOS-env-hygiene.md`
**Source:** flagged by the `DOS-reports` and `DOS-auth-billing` runners, outside their diffs

---

## 1. What this is

Four unrelated defects collected into one item because each is too small to
justify its own and too real to drop. They share no code. They are specified,
built and verified independently, and the only thing that binds them is that
they were each found by a runner working on something else and correctly left
alone as out of scope.

The brief is reproduced faithfully below; nothing here widens it.

| # | Defect | Where | Kind |
|---|---|---|---|
| D1 | `JWT_SECRET` declared twice | `apps/web/.env.example` | ambiguity in the canonical env list (BP §13) |
| D2 | Retention and `noindex` are engineering defaults with no recorded decision | `apps/web/lib/reports/availability.ts`, `apps/web/next.config.ts` | undocumented product call |
| D3 | `rolling-30d` / `provider-cycle` are accepted on a write and then throw on every read | `packages/contract/src/budget.ts`, `apps/api/src/budgets` | availability bug |
| D4 | No Stripe billing-portal link for the entitled state | `apps/web/app/pricing`, `apps/api/src/billing` | missing affordance |

## 2. Grounding

`packages/mcp` is untouched — it is off limits and its `.env.example` is read
by D1's guard but never written.

Reviewed before writing: `CLAUDE.md`, `design/DESIGN.md`,
`design/mocks/html/dossier-web-mock.html`, `ORCHESTRATOR.md`,
`docs/specs/spec-DOS-reports.md` §Deferred work, `docs/specs/spec-DOS-auth-billing.md`
§10 Deferred children, `docs/specs/spec-DOS-keys-budgets.md` §3.2.

**`codex: opted out`** — the fleet dispatch sets `external-model-clis: off`, so
the triage, plan and completeness reviews all ran in-family. Carried forward as
a known weakness in the evidence, not as a skipped gate.

---

## 3. D1 — one entry per key

### The defect

`apps/web/.env.example` lines 12 and 20 both declare `JWT_SECRET=`, under two
different comment headers. BP §13 makes that file the canonical list of an app's
required environment, so a duplicated key makes the list ambiguous: a reader
cannot tell whether two secrets are wanted or one, and `vercel env pull`
round-trips only one of them.

Confirmed by scan: `apps/web/.env.example` is the **only** one of the repo's
seven `.env.example` files with a duplicate key.

### The decision

Remove the second declaration (line 20) and merge the two comment headers into
one, because the surviving line 11–12 block already says what line 19 says. The
key itself is unchanged; nothing that reads `JWT_SECRET` moves.

A guard is added so the next one is caught by the gate rather than by a runner
noticing in passing. It lives at `scripts/env-example-lint.mjs` and is imported
by a test, following the precedent `scripts/a11y-checks.mjs` set — one
implementation, a CLI and a test over it, rather than a rule stated in a doc.

### AC

- **A1.1** `apps/web/.env.example` declares each key exactly once.
- **A1.2** A test fails if **any** `.env.example` in the repo declares a key
  twice, naming the file and the key.
- **A1.3** The guard is also runnable standalone, and exits non-zero on a
  duplicate.

---

## 4. D2 — a recorded decision, not a default

### The defect

Two values are engineering stand-ins for a product call, and neither says so
anywhere durable:

- **Anonymous-report retention, 180 days.** `anonymousRetentionDays()` returns
  180 when `REPORT_ANON_RETENTION_DAYS` is unset. `APPS-00-product-brief.md`
  §Open questions item 3 — "how long an unclaimed report id lives" — is still
  open. The number is recorded only in a code comment and an env comment.
- **`noindex` on published report pages.** Set in two places: a
  `<meta name="robots" content="noindex">` on the document and an
  `X-Robots-Tag: noindex, nofollow` header on `/r/:path*` for the download
  routes, which cannot carry a meta tag.

### The decision

Write both down as decision records, in a new `docs/decisions/` directory, and
point the code at them. **This item does not change either value** — changing
one is the owner's call, and the whole point of the defect is that the call was
never recorded.

The two are not in the same state and the records say so:

- **`noindex` is settled, and the evidence settles it.** The slug is a 128-bit
  CSPRNG capability and IS the access control (`spec-DOS-reports.md` AC4, A12).
  A search index defeats that. This is a decision with a stated reason that
  happened to live only in a test comment and a config comment; the record makes
  it durable. Status: **Accepted**.
- **Retention is genuinely open.** APPS-00 Q3 is unanswered. The record states
  the default, its reversal cost (one env var, no code change, and it applies to
  existing reports because expiry is evaluated at read time), and what changes at
  each of the plausible alternatives. Status: **Provisional — awaiting the
  owner**, with the owner named as the decision-maker.

Recording a provisional decision as settled would be the same defect in a new
place, so it is not done. What changes is that the open question is now visible
in a file whose job is to hold it, instead of in a comment inside a function.

### AC

- **A2.1** `docs/decisions/DR-0001-anonymous-report-retention.md` exists, states
  the 180-day default, its status as provisional pending the owner, the reversal
  cost, and the alternatives considered.
- **A2.2** `docs/decisions/DR-0002-report-pages-are-noindex.md` exists, states
  the decision as accepted, and gives the capability-URL reason.
- **A2.3** Both call sites (`availability.ts`, `next.config.ts`, `document.tsx`)
  cite their record by path, so the code and the record cannot drift apart
  unnoticed.
- **A2.4** `docs/decisions/README.md` says what the directory is and how a
  record is added.
- **A2.5** Neither value changes.

---

## 5. D3 — a declared option that cannot be selected

### The defect, which is worse than the brief states

`BUDGET_PERIODS` declares three periods. `periodWindow()` throws
`UnsupportedPeriodError` for two of them. The brief calls this "a declared option
that cannot be selected"; tracing it shows a reachable availability bug:

1. `PUT /v1/budgets/:provider` validates `period` with
   `@IsIn([...BUDGET_PERIODS])` — `rolling-30d` **passes**.
2. `BudgetsService.setBudget` stores it.
3. The same request then returns `rowsFor()`, which calls
   `periodWindow(doc.period, …)` → **throws** → 500.
4. Every later `GET /v1/budgets` for that fleet also calls `rowsFor()`, which
   iterates every provider and reads each stored period. **The whole budgets
   board 500s, for every client — Mac, iOS and web — until the row is deleted.**
5. `AdminService` reads the same field (`admin.service.ts:397`), so the support
   console 500s on that fleet too.

A user can brick their own budgets screen with one well-formed, schema-valid
request, and the recovery path (`DELETE /v1/budgets/:provider`) returns
`rowsFor()` as well, so it 500s on the way out even though it did delete.

### The decision

The brief's acceptance sketch offers a binary — "either the declared periods
work or they are removed from the type". Neither branch survives contact:

- **Making them work** is impossible for `provider-cycle`: it means the
  provider's own billing anniversary and this product holds no such anchor for
  any provider. Building it would invent the data.
- **Removing them from the type** reverses a decision `spec-DOS-keys-budgets.md`
  §3.2 recorded deliberately, and the reason is load-bearing:
  `packages/dossier-kit`'s `BudgetPeriod` is a Swift `Codable` enum with raw
  values, so a shipped Mac or iOS client decoding a period its enum lacks fails
  to decode **the entire budgets response**. Declaring all three early is what
  keeps a future second period a partial degradation (`window()` returns nil, the
  shell already renders "the period resets") instead of a blank screen.

So the fix is neither: **separate the wire vocabulary from the selectable set.**
`BUDGET_PERIODS` stays exactly as it is — three values, the shape every client
decodes. A new `SELECTABLE_BUDGET_PERIODS` holds the periods a **write** may
choose, and it currently holds one. Both the Zod request schema and the Nest DTO
validate against the selectable set.

After this change the set a request advertises and the set a request can use are
identical, which is the defect stated precisely. `periodWindow()` keeps throwing,
because §3.2 is right that a silent monthly fallback hides the gap — and once the
write door is closed, nothing that validates can reach the throw.

`rolling-30d` is not implemented here. It has no picker in any mock, no surface
would expose it, and building an unreachable feature is the failure mode this
pipeline warns about. When a period picker is specified, `SELECTABLE_BUDGET_PERIODS`
is the one line that admits it.

### AC

- **A3.1** `PUT /v1/budgets/:provider` with `period: 'rolling-30d'` or
  `'provider-cycle'` answers **400**, not 500, and stores nothing.
- **A3.2** `setBudgetRequestSchema` rejects both, with the same vocabulary.
- **A3.3** `BUDGET_PERIODS`, `budgetPeriodSchema` and the Swift `BudgetPeriod`
  enum are unchanged — the wire shape does not drift (CP §6.10).
- **A3.4** `periodWindow('calendar-month', …)` is unchanged in every respect,
  and still throws for the other two.
- **A3.5** A budgets read is reachable for a fleet that attempted an unsupported
  period — the attempt left no stored row.

---

## 6. D4 — the entitled user reaches the portal

### The defect

`spec-DOS-auth-billing.md` §10 defers it in one sentence: "**A Stripe
billing-portal link** for the `entitled` state. The state names where to manage
the subscription; it does not yet deep-link there." `PricingClient` renders the
sentence "Manage it in your Dossier account settings." and there is no such
control anywhere.

### The decision

Add the deep link along the path the checkout already uses, unchanged in shape:

```
PricingClient (entitled, manageAt === 'stripe-portal')
  → POST /api/billing/portal        web BFF: account from the SESSION, never the body
  → POST /v1/billing/portal         apps/api, InternalSignatureGuard, throttled
  → BillingService.startPortal      refuses unless entitled AND stripe-sourced
  → PortalSessions port             → StripeBillingPortal adapter
  → window.location.assign(url)
```

Four things it is deliberate about:

**The account comes from the session.** Identical to
`app/api/billing/checkout/route.ts` — a route that took an account id would let
any signed-in user open someone else's billing portal, which is the IDOR BP §9
names.

**The customer id is fetched, not stored.** Stripe's portal needs `cus_…`;
`EntitlementDoc` holds `sub_…` as `sourceKey` and the webhook parser never
captured a customer. The adapter reads `GET /v1/subscriptions/{id}` for its
`customer`, then creates the portal session. That is one extra call on a button
press, against changing a stored shape and back-filling it — the smaller change,
and it cannot go stale.

**`return_url` reuses `assertAllowedReturnUrl`.** The same origin allowlist that
guards the checkout redirect, for the same reason: a post-portal redirect is an
open redirect if it is not checked (CP §4 A01).

**A refusal is a 200 with `ok: false`.** Matching `startCheckout` exactly — "you
are not subscribed" is a state the UI has a screen for, not an error.

Apple-sourced entitlements are untouched: `manageAt === 'app-store-settings'`
keeps the existing sentence, because a web page cannot deep-link into an App
Store subscription and pretending otherwise would be a broken control.

### Design

The mock has no entitled `/pricing` frame — `DOS-auth-billing` invented that
state beyond it. This item adds the frame to
`design/mocks/html/dossier-web-mock.html` so the mock stays authoritative on
behaviour, and the build matches it.

The control is `btn-ghost`, and that is a design decision rather than a
preference. The pricing viewport already spends its one proof-red filled moment
on `Subscribe`; the adjacent "Credits, gated" frame's own caption states the rule
it follows — "this viewport spends its one red fill nowhere — **See plans** is
ink, because the accent is not for an upsell". Managing an existing subscription
is even less of an upsell than seeing plans.

### AC

- **A4.1** An entitled, Stripe-sourced user on `/pricing` sees a **Manage
  subscription** control and reaches a Stripe-hosted portal URL through it.
- **A4.2** An Apple-sourced entitlement shows no such control, and keeps its
  existing sentence.
- **A4.3** A signed-out caller of `POST /api/billing/portal` gets 401; a
  cross-origin caller gets 403; an unconfigured deployment gets 503.
- **A4.4** `POST /v1/billing/portal` never takes an account id from its caller's
  request body being trusted over the signature — the web route sets it from the
  session and the hop is HMAC-signed over the exact bytes.
- **A4.5** `returnUrl` outside `BILLING_RETURN_ORIGINS` is refused.
- **A4.6** A non-entitled account gets `{ ok: false, reason }`, not an error.
- **A4.7** The control is not a filled red button, and the viewport keeps one
  filled red moment.

---

## 7. Out of scope, and why

- **Changing the retention value or the `noindex` behaviour.** D2 is about
  recording a decision; making it is the owner's.
- **Implementing `rolling-30d`.** No surface selects it. §5 states the one line
  that admits it when a surface does.
- **Capturing the Stripe customer id on the entitlement row.** §6 explains why
  the lookup beats the stored field here.
- **`INTERNAL_NOTIFY_SECRET` / `WEB_INTERNAL_URL` env-parity**, noted at
  `spec-DOS-auth-billing.md` §9 item 4. Different defect, different file, not in
  this brief. Recorded below as a deferred child.

## 8. Acceptance evidence

| AC | Evidence |
|---|---|
| A1.1–A1.3 | unit — the guard over all seven `.env.example` files, plus a fixture with a planted duplicate |
| A2.1–A2.5 | the records exist and are cited; a test asserts the retention default is still 180 |
| A3.1–A3.5 | unit — the contract schema; spec — the Nest DTO refusing both periods with a 400 |
| A4.1–A4.7 | unit — the service's refusals and the adapter's allowlist; unit — the client's two entitled branches |

## 9. Deferred children discovered

1. **`INTERNAL_NOTIFY_SECRET` and `WEB_INTERNAL_URL` appear in no
   `.env.example`** while `apps/api` reads them — the key-parity gap
   `spec-DOS-auth-billing.md` §9 item 4 raised. D1's guard catches duplicates,
   not omissions; catching omissions means reading `process.env` across a
   codebase, which is a different tool.
2. **A period picker.** `SELECTABLE_BUDGET_PERIODS` exists so that adding one is
   a one-line change plus a surface; neither the surface nor `rolling-30d`'s
   window arithmetic is built here.
3. **The owner's retention answer.** DR-0001 is provisional until APPS-00 Q3 is
   answered. Nothing is blocked by it; the mechanism ships either way.

---

## Progress

Five commits, one per slice, each committed as it went green.

| AC | How it was proved |
|---|---|
| A1.1 | `node scripts/env-example-lint.mjs .` → `7 .env.example file(s), no duplicate keys.` |
| A1.2 | `apps/web/lib/env-example.test.ts`, 5 cases — the repo sweep, plus a planted duplicate and two decoys (`# KEY=`, an `=` inside a value) |
| A1.3 | the CLI over a fixture with a planted duplicate → `app/.env.example: JWT_SECRET is declared 2 times, on lines 1, 3` and `CLI_EXIT=1` |
| A2.1–A2.4 | the three records exist; `availability.ts`, `next.config.ts` and `document.tsx` each cite one by path |
| A2.5 | `apps/web/lib/reports/reports.test.ts` still asserts the 180 default, untouched and green |
| A3.1 | `apps/api/src/budgets/dto/budgets.dto.spec.ts` — both periods fail `SetBudgetDto` validation on the `period` property, which the global `ValidationPipe` (`main.ts:23`) answers as 400 |
| A3.2, A3.3 | `packages/contract/src/budget.test.ts` — the request schema refuses both; `BUDGET_PERIODS` still reads all three and `budgetPeriodSchema` still accepts `rolling-30d` |
| A3.4 | the pre-existing `periodWindow` throw cases are unchanged and green; `pnpm kit:test` → `Executed 275 tests`, exit 0, no Swift diff |
| A4.1 | `billing.service.spec.ts` (portal opened on the stored `sub_1`), `billing.adapters.spec.ts` (subscription → customer → portal), `pricing-client.test.tsx` (the control renders) |
| A4.2 | `pricing-client.test.tsx` — the Apple variant renders no `<button>` at all, and `billing.service.spec.ts` refuses it server-side too |
| A4.3 | `apps/web/app/api/billing/portal/route.test.ts` — 401, 403 and 503 each with `fetch` asserted **not** called |
| A4.4 | same file — the signed body is exactly `{accountId: <session>, returnUrl}` with a 64-hex signature; there is no request body a caller could put an account in |
| A4.5 | `billing.adapters.spec.ts` — an off-allowlist `returnUrl` throws **before** `fetch` is called |
| A4.6 | `billing.service.spec.ts` — three refusal cases, each `ok: false` with the portal never called |
| A4.7 | `pricing-client.test.tsx` — the entitled markup contains `btnGhost` and not `btnRed`; the offer state still contains `btnRed` |

### Gates

```
pnpm exec turbo run lint typecheck build test --force
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
GATE_EXIT=0
```

`@dossier/contract` 576, `api` 427, `web` 258 (was 232), `admin` 51,
`dossier-app-mcp` 241 + 1 skipped. `pnpm kit:test` → `Executed 275 tests`,
exit 0. `packages/mcp` has **0 diff lines** and its gate was not run, by design.
Swift and iOS gates were not run: no file under `apps/macos`, `apps/ios`,
`packages/typefaces` or `packages/dossier-kit` is in the diff.

`codex: opted out` — `external-model-clis: off`.

### Two decisions worth re-reading before this merges

- **D3 took neither branch of the brief's binary**, because neither survives:
  `provider-cycle` cannot be implemented without a billing anchor we do not
  hold, and removing the periods reverses `spec-DOS-keys-budgets.md` §3.2 for a
  reason that is load-bearing on the Swift clients. §5 has the argument.
- **D2 records a Provisional decision rather than making one.** The retention
  number is the owner's, and DR-0001 says so rather than dressing a default as a
  choice. `noindex` was already decided and is recorded as Accepted.

