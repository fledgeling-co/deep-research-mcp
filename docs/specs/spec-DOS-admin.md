# spec-DOS-admin — support and abuse console

**Brief:** [DOS-admin](../features-to-triage/DOS-admin.md) · **Surface:** admin ·
**Priority:** P2 · **Status:** Ready for Work · **Branch:** `feature/DOS-admin`

## 1. What is being built

An allowlisted support console on `admin.dossier.*`, in **its own trust domain**.
An operator looks up an account, reads its subscription and entitlement state
across both tills, reads the sandbox usage that subscription exists to cover,
and — when the usage is abuse rather than use — suspends it. Every action is
written to an audit log naming the admin who took it.

Four acceptance criteria come straight from the brief and each one is made
structural rather than procedural:

| Brief says | Made true by |
|---|---|
| Separate secret and audience from user auth (BP §9.5) | `ADMIN_JWT_SECRET` + `aud: dossier-admin`, already in the scaffold; extended so the allowlist is re-checked on **every** session read, not only at sign-in |
| Every action written to an audit log with the acting admin | The audit row is written **in `apps/api`**, beside the mutation — the admin app cannot skip it, because it does not do the write |
| A non-allowlisted email cannot reach any admin route | `proxy.ts` denies by default and allowlists four public paths; every page and Server Action re-derives the session server-side |
| No provider key material is ever rendered, even to an admin | The admin's provider row **has no field a key could occupy** — not the key, and not the masked last-four the owner's own screens show |

## 2. What already exists, and is not re-derived

`DOS-auth-billing` is merged and owns the two-till reconciliation. This feature
**reads** it and adds nothing to it.

- `packages/contract/src/entitlement.ts` — `reconcile()`, `statusOf()`,
  `EntitlementRecord`, `CloudAccess`, `Entitlement`, `Reconciliation`. The
  winner is the record whose access runs latest, Apple on a tie.
- `apps/api/src/billing` — `BillingService.viewForAccount` /
  `viewForFleet` / `cloudAccessForFleet`, the `EntitlementStore` and
  `FleetLinkStore` ports, and `StoredEntitlements`, which is the single binding
  of the `ENTITLEMENTS` token every other module reads cloud access through.
- `apps/api/src/budgets` — `BudgetDoc` (which by construction has no key field)
  and `UsageDoc` (settled / committed cents per period).
- `apps/api/src/ledger` — `LedgerStore.summarise` and `.page`.
- `apps/web/lib/users.ts` + `UserModel` — the account directory: **email lives
  here and only here.**

Nothing in this spec defines a second device, budget, ledger, lifecycle, sync,
entitlement or credits model. The one new noun is a **suspension**, which is not
any of those.

## 3. Naming: why `suspension` and not `standing` or `status`

`standing` is taken — `ProviderStanding` (budget) and `CreditStanding`.
`status` is taken — `EntitlementStatus`. `state` is taken three times over
(`LedgerRunState`, `RunState`, `KeyStorageState`). A fourth homonym in a repo
that has already paid for two device models is a bad trade for a familiar word,
so the abuse hold is a **`Suspension`**, and its verbs are `suspend` and
`reinstate`.

## 4. Architecture — three processes, and who owns what

```
                    ┌───────────────────────────────┐
   admin's browser  │ apps/admin  (BFF, Next 16)    │
   ── cookie ─────► │  aud: dossier-admin           │
                    │  ADMIN_EMAILS allowlist       │
                    └───┬───────────────────────┬───┘
       HMAC(raw body)   │                       │   HMAC(raw body)
       ADMIN_API_SECRET │                       │   ADMIN_WEB_SECRET
                        ▼                       ▼
        ┌───────────────────────┐   ┌──────────────────────────┐
        │ apps/api  /v1/admin/* │   │ apps/web                 │
        │  entitlements         │   │  /api/internal/admin/    │
        │  budgets + usage      │   │        account           │
        │  ledger (sandbox use) │   │  email → account id      │
        │  credits              │   │  (the ONLY email owner)  │
        │  devices              │   └──────────────────────────┘
        │  SUSPENSIONS + AUDIT  │
        └───────────────────────┘
```

**Why the admin app calls services instead of reading Mongo.** A console that
queried the collections directly would be a second reader of six schemas that
three other apps own, and CP §6.10 names that drift as the most frequent
cross-app failure. It would also put the redaction rule in the wrong place: "no
key material is ever rendered" has to hold at the boundary that produces the
data, not at the template that happens to consume it today.

**Why two secrets and not one.** `apps/web` and `apps/api` are separate
deployables. One shared `ADMIN_*` secret means a compromise of the web process
mints admin calls into the API — where suspension lives. BP §9.5's rule is about
exactly this. Two env vars is a cheap price.

**Why every admin route is a POST.** The hop is authenticated by an HMAC over
the **raw request bytes**, which is the scheme `InternalSignatureGuard` and
`verifyNoticeSignature` already use in both directions. A GET has no body to
sign, so signing it would mean a second scheme over a URL — and two signing
schemes is how one of them ends up weaker. Reads are POSTs carrying their query
in the signed body. The admin console has no cacheable read anyway.

**Why the actor travels in the signed body.** `apps/api` cannot verify an admin
cookie — that cookie belongs to another trust domain and another audience. The
admin app resolves the acting admin from its own verified JWT and names them in
the body the HMAC covers. This is the same shape `POST /v1/billing/checkout`
already uses for `accountId`, and it is why possession of `ADMIN_API_SECRET` is
guarded like a credential: it is one.

## 5. The subject

An admin looks things up by whatever a support email gave them, so the console
takes three keys and resolves all of them to one subject:

```
AdminSubject = { kind: 'account'; id }   // an entitlement's normal subject
             | { kind: 'fleet';   id }   // a device group with no account yet
```

Both are needed and neither is redundant. Entitlement is keyed on the account —
that is what makes "subscribe on the iPhone, use it on the web" true. But a
StoreKit purchase made before sign-in binds to the **fleet** (`billing/ports.ts`
says so), and a free anonymous fleet can burn sandbox time without ever having
an account. A console that could only address accounts could not act on the
abuser who never made one.

Search accepts an **email** (resolved through `apps/web`, since that is the only
process that knows one), an **account id**, or a **fleet id**.

## 6. Suspension, and where it is enforced

```ts
type SuspensionRecord = {
  subjectKind: 'account' | 'fleet';
  subjectId: string;
  suspendedAt: number;
  /** Free text the admin must supply. Rendered back to the admin, never to the user. */
  reason: string;
  /** The admin's email. */
  actor: string;
};
```

A suspension is present or absent; reinstating **deletes the row** rather than
setting a flag, so there is no "suspended: false" state that a query could
forget to filter on. The audit log is what remembers that it happened.

**Enforcement is one line in one place.** `StoredEntitlements.forFleet` is the
sole binding of the `ENTITLEMENTS` token, and every cloud decision —
`DevicesService`'s fleet row, the dispatch refusal, `CreditsService`'s gate —
reads through it. It folds the suspension into the `CloudAccess` the contract
already defines:

```ts
applySuspension(cloud: CloudAccess, suspended: boolean): CloudAccess
```

A suspended fleet gets `available: false` and a **stated reason**, because
DESIGN.md §11 and the `CLOUD_UNAVAILABLE_NOTE` precedent both say the reason is
the actionable part. A fleet is suspended when its own row exists **or** when
the account it is linked to has one — checked in that order, and a fleet with no
link only has its own.

What suspension deliberately does **not** do: it does not revoke the
entitlement, cancel the subscription, or refund anything. Those live at the
tills, are visible to the customer's bank, and an admin console that silently
performed them would be taking money decisions no audit row can undo. Suspension
withholds *our* execution; the subscription is the customer's to cancel.

## 7. Redaction — the property, not the promise

The admin's provider row is:

```ts
type AdminProviderRow = {
  provider: ProviderId;
  keyState: KeyStorageState;   // 'absent' | 'held-in-keychain' | 'held-in-cloud' | …
  limitCents: Cents | null;
  period: BudgetPeriod | null;
  settledCents: Cents;
  committedCents: Cents;
  periodStart: number;
};
```

`BudgetDoc.maskedKey` is **not** on it. The owner's own screens show
`sk-••••••••••••••••3f9a` because it helps them tell two of their keys apart;
an admin looking at somebody else's account has no such need, and last-four is
still key material. The Zod schema is `.strict()`, so a field added upstream
cannot arrive here by spread, and a test asserts that a `BudgetDoc` carrying a
masked key produces a row with no `maskedKey` property at all.

The same rule holds at the sync surface: `DOS-cloud-sync` seals key material
with AES-GCM into an envelope the server cannot open. The admin view never
touches the sync store, so there is nothing to redact there — which is the point
of that design.

## 8. Sandbox usage

The brief's reason for this screen: *"sandbox cost is the thing the subscription
exists to cover, so runaway usage needs to be visible before it is a bill."*

Per subject, per fleet:

- **This period and last period** — `LedgerStore.summarise` gives
  `{ totalCents, runCount }` over run rows only. Two windows, not one, because a
  single number cannot show a change in slope and a change in slope is what
  "runaway" means.
- **Ten most recent ledger rows** — `LedgerStore.page`, each with the run's
  AI-generated title and one-line summary. DESIGN.md §7: a bare amount and a
  timestamp is not an acceptable row, and that rule does not relax because the
  reader is an admin.
- **Per-provider position** — settled and committed cents against the ceiling.
- **Credit balance** — granted, settled, committed.
- **Devices** — name, last seen, running count. An unreachable machine is
  **dimmed, never hidden** (DESIGN.md §7).

Amounts are rendered with the contract's own `formatMoney`. Ledger figures are
settled or committed actuals, so they are exact; nothing on this screen quotes a
future cost, so the estimate-band rule has no filled instance to break here.

## 9. The audit log

```ts
AdminAuditAction =
  | 'subject.lookup'      // a read of somebody's account IS an action
  | 'subject.suspend'
  | 'subject.reinstate'
```

```ts
AdminAuditEntry = {
  id, at, actor,                       // actor is the admin's email
  action, subjectKind, subjectId,
  reason: string | null,               // required on suspend
  before: string | null,               // 'clear' | 'suspended'
  after:  string | null,
}
```

Reads are audited as well as mutations. A support console's real risk is not
that somebody suspends the wrong account — that is loud and reversible — it is
that somebody browses accounts they have no business in, and only an access log
ever catches that.

Per CP §6.8 the audit write is **void-fired with a catch that logs**: an audit
hiccup must not fail the operation. Indexes `{ at: -1 }` for the global feed and
`{ subjectKind, subjectId, at: -1 }` for a per-subject timeline.

**Open question from the brief, answered:** *whether admins can act on behalf of
a user.* **No.** There is no impersonation, no session minting, no
act-as. Every admin capability in this feature is a read or a suspension, and
the reason is that impersonation would let an admin take actions that the audit
log records as the *user's*, which is the one failure an audit log cannot
compensate for. If it is ever added it needs its own brief, its own consent
story and its own row type.

## 10. Trust-domain hardening on the existing scaffold

The scaffold's email-code login is sound and is kept. Five gaps are closed,
each of which the brief's third criterion depends on:

1. **The allowlist is re-checked on every session read.** Today a valid 12-hour
   JWT outlives removal from `ADMIN_EMAILS`. `getAdminSession()` now returns
   null for a subject that is no longer allowlisted — revocation is immediate
   and needs no key rotation.
2. **`proxy.ts`, deny by default.** Next 16 renamed `middleware.ts` (CP §3).
   Everything except `/login`, `/api/admin-auth/*` and `/api/health` requires a
   verified session; an unverified request is redirected, never rendered.
   Per BP, the proxy is defence in depth — every page and action still checks.
3. **Per-IP rate limits alongside per-email.** The scaffold limits by email
   only, so anyone who knows an admin's address can spend that admin's three
   requests an hour and lock them out (CP §6.1 names this exact shape). The IP
   bucket is primary; the email bucket stays as the anti-enumeration guard.
4. **`Origin === Host` on every state-mutating POST** (CP §6.2), including the
   Server Actions, which are reachable as direct POSTs (CP §3).
5. **A CSP** with `frame-ancestors 'none'`, and `ADMIN_EMAILS` asserted
   non-empty at boot — an empty allowlist is currently a console nobody can
   reach, which is the safe direction, but it fails silently at sign-in rather
   than loudly at start.

## 11. Design

`design/mocks/html/INDEX.md` says *admin is out of scope for these mocks*, so
there is no frame to build against and none is invented. The console reuses the
**web app's chrome vocabulary** — the same tokens, the same hairline-ruled rows,
the same mono numerals — and adds no new component type.

Rules that apply and how each is satisfied:

| Rule | Here |
|---|---|
| One proof-red **filled** moment per viewport | Search page: the `Look up` button. Subject page: the `Suspend` button — and when the subject is *already* suspended that button becomes `Reinstate`, which is **not** red, so the count stays one either way. |
| A breach is never a filled red bar | Budget meters use an ink fill; a breached row carries `--error-wash`, an icon and a label. Copied from the rule, not from a screen. |
| No fake progress percentages | Nothing here reports progress. |
| Costs are estimate **bands** | Nothing here quotes a future cost; every figure is a settled or committed actual. |
| The dark terminal block appears only where a run executes | No run executes in the admin console, so there is no dark block anywhere in it. |
| An unreachable machine is dimmed, never hidden | The device list dims a stale device to `--ink-faint` and states its last-seen in mono. |
| `--info` marks provenance only | Used once: the mono line stating which service each panel was read from and when. That is literally where the claim came from. |
| Reading serif, chrome grotesk, numbers mono | The console is entirely chrome; there is no reading register in it, so no serif appears. |
| Contrast | Every colour is a `var(--*)` token; there is no literal hex in the stylesheet, so a value cannot drift in without appearing as a new hex in review. |

### What the sweep actually measured

Not asserted — rendered. Six page snapshots (sign-in, search, audit, subject
clear, subject **suspended**, search with a live hold) were taken from the real
dev server with a real session, stylesheets inlined, then swept with
`scripts/contrast-sweep.mjs` in both themes. The negative control was CAUGHT on
all twelve runs.

**Light: 0 failures.** 5 / 26 / 20 / 84 / 86 / 31 text nodes examined.

**Dark: two, and neither is a call-site choice.**

1. **`--on-proof` on dark `--proof` measures 4.49 against a 4.5 floor.** DESIGN.md
   §2 computes 4.65 for *white* on the corrected dark accent, but the token it
   ships is `--on-proof: #FBFBF9` — the sanctioned near-white, since pure `#FFF`
   is forbidden — and that lands 0.01 short. This is a **token-level defect
   affecting every red filled button in dark on every surface**, not something
   this branch introduced by a bad pairing: it used exactly the sanctioned pair.
   Not fixed here, because the fix is in `packages/design-tokens` and
   `design/DESIGN.md`, and `DOS-a11y-verification` was live in a sibling
   worktree — the shared-surface clobber ORCHESTRATOR.md warns about. Handed to
   that item with the measurement.
2. **The wordmark's proof-red full stop, 3.96 in dark.** Already recorded in
   `design/mocks/html/INDEX.md` as a known deferred defect, exempt under WCAG
   2.2 SC 1.4.3 as brand logotype. It reproduces here because §6's logotype is
   used verbatim. Left alone rather than diverged from on a P2 branch.

A second probe rasterises every element's own background against the resolved
`--proof` and counts filled red moments per viewport — measuring the fill rather
than excluding `oklch()` by name. Result in both themes: **at most one per page,
and zero on a suspended subject and on a breached budget row.** The breach and
the hold carry their role by wash, border and label; the meter fill is ink at
every position, and there is no red `.meterFill` in the stylesheet to reach for.

**A method note.** The first run of this sweep reported `examined=4, failures=0`
on every page, which reads as a clean result. It was measuring a 404: port 3222
was already held by a sibling worktree's mock server, so the snapshot host never
bound. The negative control still reported CAUGHT — it was injected into the 404
page and duly flagged, which proves the probe works and says nothing about what
it was pointed at. The tell was the node count, not the control.

## 12. Out of scope, stated

- Impersonation / act-on-behalf-of (§9).
- Refunds, cancellations and plan changes — those belong to the tills.
- Editing a user's budgets, keys or reports. The console reads them.
- Bulk actions, exports, and a search over run content.
- Any mock or design-contract change. `design/` is not touched by this branch.
- `packages/mcp`, which this fleet may not modify.

## 13. Acceptance criteria

1. A request with no admin cookie reaches no admin page and no admin API route.
2. A verified session whose email has been removed from `ADMIN_EMAILS` is
   rejected on the next request, without rotating any secret.
3. The admin JWT is signed with `ADMIN_JWT_SECRET` and pinned to
   `aud: dossier-admin`; a token minted with the user-side `JWT_SECRET` or
   audience is rejected.
4. An unsigned or wrongly-signed call to `/v1/admin/*` is a 401, and the guard
   fails closed when `ADMIN_API_SECRET` is unset.
5. Looking up a subject shows entitlement state reconciled across Stripe **and**
   StoreKit, including the `alsoActive` case where a user is paying twice.
6. Sandbox usage shows this period and last period, per-provider position, the
   credit balance, and the ten most recent labelled ledger rows.
7. No admin response and no admin page contains provider key material, masked or
   otherwise.
8. Suspending a subject makes `CloudAccess.available` false for every fleet it
   covers, with the reason stated; reinstating restores it.
9. Suspension does not alter any entitlement record.
10. Every lookup, suspension and reinstatement writes an audit row naming the
    acting admin; an audit-store failure does not fail the operation.
11. `pnpm gate --force` is green across the workspace and the new tests pass.
