# plan-DOS-admin — support and abuse console

Spec: [spec-DOS-admin.md](../specs/spec-DOS-admin.md) · Branch `feature/DOS-admin`
· Worktree `.worktrees/DOS-admin` · Base `ai/monorepo-and-design-contract`

Seven slices, each committed as it goes green. Slices 1–3 are the load-bearing
half: the vocabulary, the trust boundary, and the one place suspension is
enforced. 4–6 are the surfaces. 7 is the paperwork.

---

## Slice 1 — the vocabulary

**`packages/contract/src/admin.ts`** (new) and one append to the barrel.

| Export | What it is |
|---|---|
| `ADMIN_SUBJECT_KINDS` / `adminSubjectSchema` / `AdminSubject` | `{kind:'account'\|'fleet', id}` |
| `suspensionRecordSchema` / `SuspensionRecord` | subject, `suspendedAt`, `reason` (1–500), `actor` |
| `SUSPENSION_NOTE` | the `CloudAccess.unavailableReason` a suspended subject gets |
| `applySuspension(cloud, suspended)` | pure fold over the contract's **existing** `CloudAccess` |
| `ADMIN_AUDIT_ACTIONS` / `adminAuditEntrySchema` / `AdminAuditEntry` | §9 of the spec |
| `adminProviderRowSchema` / `AdminProviderRow` | `.strict()`, and **no `maskedKey`** |
| `adminUsageWindowSchema`, `adminLedgerRowSchema`, `adminDeviceRowSchema`, `adminCreditsSchema` | the read model |
| `adminSubjectViewSchema` / `AdminSubjectView` | the whole composed answer, `.strict()` |
| `redactProviderRow(doc)` | `BudgetDoc`-shaped in, `AdminProviderRow` out — the redaction, written once |

`CloudAccess`, `Cents`, `formatMoney`, `ProviderId`, `KeyStorageState`,
`BudgetPeriod`, `Entitlement`, `Reconciliation`, `RunLabel` are all **imported**
from their owning modules. Nothing is restated.

`packages/contract/src/admin.test.ts` — `applySuspension` overrides an available
cloud and leaves an already-unavailable reason intact; a suspended subject's
reason is never blank; `redactProviderRow` drops `maskedKey` given an input that
carries one; `adminSubjectViewSchema` rejects an object with a stray
`maskedKey` anywhere in it (the `.strict()` proof).

Gate: `pnpm --filter @dossier/contract test`.

## Slice 2 — the admin trust boundary in `apps/api`

**New**

- `src/auth/admin-signature.guard.ts` — HMAC-SHA256 over `request.rawBody` with
  `ADMIN_API_SECRET`, `timingSafeEqual` after a length check, throws
  `UnauthorizedException` when the env is unset. Modelled on
  `InternalSignatureGuard`, with its own secret (BP §9.5).
- `src/admin/ports.ts` — `SUSPENSION_STORE`, `AUDIT_LOG_STORE`, and the two
  interfaces. `SuspensionStore`: `find`, `suspend` (upsert on subject),
  `reinstate` (delete, returns whether a row existed), `list`.
  `AuditLogStore`: `record`, `recent(limit)`, `forSubject(subject, limit)`.
- `src/admin/admin.service.ts` — composes the subject view from
  `BillingService`, `BudgetStore`, `UsageStore`, `LedgerStore`, `CreditStore`,
  `DeviceStore`, `FleetLinkStore`; and owns `suspend` / `reinstate` / `audit`.
  Audit writes are `void`-fired with a `.catch` that logs (CP §6.8).
- `src/admin/admin.controller.ts` — `@UseGuards(AdminSignatureGuard)` on the
  class. Four POSTs: `subject`, `suspend`, `reinstate`, `audit`. Throttled.
- `src/admin/dto/admin.dto.ts` — class-validator DTOs (the global
  `ValidationPipe` only validates class DTOs).
- `src/admin/admin.module.ts`.
- `src/persistence/admin.schemas.ts` — `suspensionSchema` (unique
  `{subjectKind, subjectId}`), `auditSchema` (`{at:-1}` and
  `{subjectKind, subjectId, at:-1}`).
- `src/persistence/admin.memory.stores.ts`, `src/persistence/admin.mongo.stores.ts`.

**Appended (small, additive)**

- `src/app.module.ts` — one import, one entry.
- `src/persistence/persistence.module.ts` — two tokens in each of the mongo and
  memory branches, two model registrations, two exports.

**Tests** — `admin.service.spec.ts` (composition + redaction + audit-failure
tolerance), `admin.controller.spec.ts` / guard spec (unsigned → 401, wrong
signature → 401, unset secret → 401).

Gate: `pnpm --filter api test`.

## Slice 3 — enforcement, in exactly one place

`StoredEntitlements.forFleet` (`src/billing/billing.adapters.ts`) gains the
suspension fold: read the fleet's own suspension, and — via `FleetLinkStore` —
its account's, then `applySuspension`. Because this is the sole binding of the
`ENTITLEMENTS` token, `DevicesService`, the dispatch guard and `CreditsService`
all inherit it with no change of their own.

`BillingModule` gains the `SUSPENSION_STORE` and `FLEET_LINK_STORE` injections
(both already exported by the global `PersistenceModule`, so no `forwardRef`).

Tests: a suspended fleet is refused with a stated reason though its entitlement
is untouched; a suspended **account** suspends its linked fleet; an unlinked
fleet is unaffected by another account's suspension; reinstating restores.

## Slice 4 — the account directory hop in `apps/web`

- `lib/admin-hop.ts` — `verifyAdminSignature(raw, header)` using
  `ADMIN_WEB_SECRET`, constant-time, fails closed. Mirrors
  `verifyNoticeSignature`.
- `app/api/internal/admin/account/route.ts` — POST, **signature before parse**,
  `{ email }` → `{ accountId, email, createdAt, claimedDeviceIds, reportCount }`
  or `{ found: false }`. Explicit projection; never a raw `UserDoc`.
- `lib/admin-hop.test.ts` (vitest, alongside the existing `entitlement.test.ts`).

## Slice 5 — hardening the admin scaffold

- `lib/auth-admin.ts` — allowlist re-checked in `getAdminSession`; per-IP
  buckets added beside the per-email ones; `assertAdminConfig()` for boot.
- `proxy.ts` — deny by default, four public paths, static matcher.
- `next.config.ts` — CSP with `frame-ancestors 'none'`.
- `lib/http.ts` — `sameOrigin` for the Server Actions and auth routes.
- `app/api/admin-auth/*` — take the IP bucket and the origin check.
- Tests (vitest, new to this app): allowlist revocation, per-IP isolation,
  origin rejection, proxy path matching.

## Slice 6 — the console

- `lib/api-admin.ts` — the signed client for `/v1/admin/*` and the web hop;
  Zod-parses every response against the contract schemas (CP §1: a value
  crossing a trust boundary gets a schema, not a cast).
- `app/globals.css` — imports `@dossier/design-tokens/tokens.css`; the app gains
  the `@dossier/contract` and `@dossier/design-tokens` workspace deps.
- `app/console.module.css` — every value a token.
- `app/page.tsx` — search (email / account id / fleet id) + the recent audit
  feed. Server Action resolves and redirects to the subject route, so no email
  ever appears in a URL (CP §4).
- `app/subject/[kind]/[id]/page.tsx` — entitlement (both tills, `alsoActive`
  included), sandbox usage, providers, credits, devices, per-subject audit; and
  the suspend / reinstate form.
- `app/subject/[kind]/[id]/actions.ts` — `'use server'`: session → allowlist →
  origin → Zod → call → `revalidatePath`.
- `app/audit/page.tsx` — the global feed.
- `app/layout.tsx` — chrome, wordmark, sign-out.

## Slice 7 — paperwork

`.env.example` for admin / api / web; `docs/features-to-triage/LEDGER.md` row
(append-only); a `CONTRACTS.md` note is **not** added — the shared package is
the contract, which is CP §6.10's preferred answer.

---

## Risks carried

1. **`pnpm-lock.yaml` moves.** `apps/admin` gains `@dossier/contract`,
   `@dossier/design-tokens` and `vitest`. Unavoidable, and the merge rule is the
   orchestrator's: never hand-resolve it — delete, `pnpm install`, commit.
2. **`persistence.module.ts` and `app.module.ts` are shared surfaces.** Edits
   are append-only and each is a handful of lines.
3. **Suspension changes an existing behaviour** — `ENTITLEMENTS` can now answer
   unavailable for a reason that is not "no subscription". Every consumer
   already renders `unavailableReason` verbatim, which is why the reason is a
   sentence rather than a code.
4. **No mock to build against.** Mitigated by adding no new component type: the
   console is the web app's existing vocabulary rearranged.
