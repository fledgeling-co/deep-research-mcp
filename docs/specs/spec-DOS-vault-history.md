# spec-DOS-vault-history — a key was released, and nothing says to whom

**Id:** DOS-vault-history · **Surface:** api · admin · contract
**Priority:** P2 · **Status:** In review · **Branch:** `feature/DOS-vault-history`
**Brief:** `docs/features-to-triage/DOS-vault-history.md`
**Deferred by:** `DOS-key-vault` ("Deferred, and why", row 5) and `DOS-admin`.

---

## 1. The problem, stated precisely

`DOS-key-vault` stamps `lastReleasedAt`, `lastReleasedRunId` and `releaseCount`
on the vault document. That answers *"was this key used, and when"*, which is the
evidence half of the disclosure the owner accepted, and it is genuinely load
bearing — it is what makes "we can read this key" checkable by the person who
agreed to it.

It cannot answer the question a compromise actually raises. A counter and a
single timestamp are a **last-write-wins** record: the second release overwrites
the first, so the history is one row deep for ever. If a provider key leaks, the
questions are *what read this key*, *when did it start*, and *is something still
reading it* — and the vault document can answer none of the three. Its own
deferral says so: **a full history is a store `DOS-admin` should own.**

That is a P2 by scheduling and the most sensitive record in the product by
content. This item builds the store.

### The cheap moment, verified rather than assumed

**`VaultService.release` has no production caller.** Verified on this branch's
base rather than taken from the brief:

```
$ grep -rn "release(" apps packages --include="*.ts"   # VaultService only
apps/api/src/vault/vault.service.ts:183:  async release(
apps/api/src/vault/vault.service.spec.ts:  … 9 call sites, all tests
```

Nine references, every one in `vault.service.spec.ts`. (`links.release`,
`credits.release`, `usage.release` and `ledger.release` are four different
methods on four different services and are not this.) So the signature can gain a
required argument today at the cost of a test file, and after a cloud executor
exists it could not. **A history built before there is anything to lose is the
whole reason this is worth doing now**, and it is the one claim in the brief that
would have invalidated the item had it turned out false.

## 2. What is being built

One append-only log. Every call to `release` writes exactly one row, whatever the
call returned, and an admin can read the rows for one key.

```ts
type VaultReleaseRecord = {
  id: string;            // the log's own id. Identifies nothing outside the log.
  at: number;
  fleetId: string;       // stored. NEVER returned to an admin.
  provider: ProviderId;
  runId: string;         // stored. NEVER returned to an admin.
  executor: string;      // the identity that asked for the key.
  outcome: 'released' | 'absent' | 'revoked' | 'unopenable';
};
```

### D1 — Refused attempts are recorded, not only successful releases

`outcome` exists because the interesting rows in a compromise are the ones that
did **not** return a key. A burst of `absent` against a provider nobody has
deposited, or `unopenable` against a KEK that has not rotated, is something
probing the vault — and a log of successes only is blind to exactly the traffic
worth seeing. It is also the cheaper half to record: the refusal paths return
early, so recording there costs one call each and closes the gap where a caller
could hammer `release` and leave no trace.

This is a genuine widening of the brief, which asks for "one row per release".
It is kept because a log that only proves the honest case is not evidence.

### D2 — `executor` is required, for the reason `runId` already is

`release` gains a fourth required argument. `DOS-key-vault` made `runId`
required on the same argument — *"a release nobody can attribute to a run is not
evidence"* — and the identity of the **thing that asked** is the half that
sentence was missing. A default would let the first cloud executor omit it and
produce a log that says a key was read by nothing.

It is a bounded free-form string (120 chars) rather than an enum: this repo has
no cloud executor yet, so an enum here would be a closed set invented before its
members exist — the `held-in-cloud`-with-no-producer shape `DOS-key-vault` was
written to fix, rebuilt one layer down.

### D3 — Append-only is the port's shape, not a rule someone follows

```ts
export interface VaultReleaseLogStore {
  append(record: VaultReleaseRecord): Promise<void>;
  forKey(input: { fleetId; provider; limit }): Promise<VaultReleaseRecord[]>;
}
```

There is **no `update`, no `remove`, no `upsert` and no `clear`** — not on the
port, not on the memory store, not on the Mongo store. A compromised API process
holds a `VaultReleaseLogStore` and there is no method on it that erases the
record of what it did. "A history a compromised path can edit is not evidence" is
therefore a property of the type rather than a promise in a comment, which is the
same move `AdminProviderRow` makes for key material (`spec-DOS-admin` §7) and
`SuspensionStore.reinstate` makes by deleting rather than flagging.

The Mongo collection carries **no TTL index**, for the same reason: a TTL index
is a delete path that the port deliberately lacks, installed in the database
where no test can see it.

### D4 — The write is void-fired with a catch that logs (CP §6.8)

`release` is the path that lets somebody's research run. A log write that threw
— a replica-set election, a full disk — must not be the reason a run fails, so
the append is `void`-fired with a `.catch` that logs, exactly as
`AdminService.recordAudit` does and for the reason `spec-DOS-admin` §9 gives.

The consequence is stated rather than discovered: **a release can succeed and go
unlogged.** That is the correct trade — failing a release to protect a log fails
the user to protect a record *of* the user — and it is why the log is not the
only evidence: `lastReleasedAt` and `releaseCount` are still stamped
transactionally on the vault document by the same call, so a lost row still
leaves the counter moving. The log is the detail; the counter is the floor.

The append is fired **before** the key is returned, matching the existing
`recordRelease` ordering and its comment: a release the caller then used but that
nothing recorded is the gap the record exists to close.

### D5 — The admin response carries no key material and no tenant identifier

The console POSTs `{ subject, provider, actor }` and receives rows of
`{ id, at, provider, executor, outcome }`.

**`fleetId` is in the request and never in the response**, which is a stronger
property than it sounds: the response artifact is the thing that gets logged,
exported and screenshotted downstream of the trust boundary, and it cannot
identify a tenant to anyone who later reads it.

**`runId` is not returned either**, and this was the one genuinely open call in
the item. It is stored — the row records which run, as the brief asks — and it is
withheld from the admin wire for three reasons: `DOS-delivery-observability` A12
already treats a `runId` as a tenant identifier to grep for, so returning one
here converts a mechanical greppable invariant into a per-endpoint judgement
call; there is **no admin run-lookup surface to pivot to**, so it is inert data
in this trust domain; and an append-only log cannot retract an over-exposed
field. What the admin gets instead is the log's own `id`, which correlates rows
and identifies nothing outside the log — enough to quote in an escalation, not
enough to name a customer.

Reviewed out-of-session by a second Claude (`claude-fable-5`, high effort) with
the arguments for both sides; it reached the same conclusion independently and
named the cost this accepts: **during a live compromise the admin doing triage is
exactly who wants run-level correlation, and an escalation hop is friction at the
worst moment.** That argues for building an audited escalation path later, not
for weakening the invariant now. Filed in §7.

`codex: opted out (ORCHESTRATOR.md) -> claude` — the fleet is Anthropic-only, so
the cross-family reviews at triage, plan and Phase D ran in-family. A correct
run, not a degraded one.

### D6 — Reading the history is itself an action, and is audited as one

`ADMIN_AUDIT_ACTIONS` gains `'vault.history'`. Every read writes an audit row
naming the acting admin and the subject.

`DOS-admin` §9 established the argument for accounts — *"the real risk is that
somebody browses accounts they have no business in, and only an access log ever
catches that"* — and a key vault is that argument at full strength: this is the
one console surface whose subject is *who has been reading a secret*, and an
operator trawling it is doing something that leaves no other trace.

It is deliberately **not** the `DeliveryHealthController` posture. That view
audits nothing, and its own comment says why: it exposes no subject, so an audit
row would need an `AdminSubject` that does not exist. This view names a subject
in its request, so the row has one and the exemption does not apply.

Adding to `ADMIN_AUDIT_ACTIONS` is additive, verified rather than assumed: it is
a plain `as const` string union with **no Swift mirror**, and `apps/admin`'s
audit page renders `{entry.action}` as a raw string with no exhaustive switch.
The Mongo schema derives its enum from the constant
(`admin.schemas.ts`: `enum: [...ADMIN_AUDIT_ACTIONS]`), so it picks the new
member up with no second edit. `DOS-stranded-reservations` added
`reservations.reconcile` to the same array this round.

### D7 — Retention is stated, and the stated answer is "kept"

Recorded as **`DR-0004`**, because this is a product call standing in an
engineering position and `DR-0003` exists precisely so that does not happen
silently a third time.

**Release rows are kept indefinitely. Nothing deletes one.** A security log's
default is to keep: the value of this store is answering a question asked after
an incident nobody has noticed yet, and the window that matters is exactly the
one you cannot pick in advance. Deleting evidence on a timer is the thing an
append-only log exists to prevent, so a retention window here is not the same
kind of decision as a report's.

`DR-0001`'s 180 days is **not** inherited, and the brief is right to say so: that
number governs an anonymous *report*, which is somebody's content, and is a
privacy default where holding longer is the harm. This is a *security* log of
machine actions carrying no key material, no report text and no personal data —
the harm runs the other way. `DR-0003` is the reason to be careful with either:
it found `DR-0001`'s reversal-cost claim contradicted by the code
(`anonymousRetentionDays()` reaches only reports published afterwards, because
`publishReport` stamps `expiresAt` at publication), so `DR-0001` is cited here
for nothing at all.

The cost of the decision is stated in the DR: unbounded growth, bounded by how
often a cloud executor reads a key, and reversible only by *adding* a delete
path this feature deliberately does not build.

## 3. Files this item owns

Stated so a concurrent sibling can avoid them (`ORCHESTRATOR.md` merge policy).

**New:**
`packages/contract/src/vault-history.ts` ·
`apps/api/src/vault/vault-release-log.ports.ts` ·
`apps/api/src/persistence/vault-release-log.memory.store.ts` ·
`apps/api/src/persistence/vault-release-log.mongo.store.ts` ·
`apps/api/src/persistence/vault-release-log.schemas.ts` ·
`apps/api/src/persistence/vault-release-log.store.contract.ts` ·
`apps/api/src/persistence/vault-release-log.store.spec.ts` ·
`apps/api/src/persistence/vault-release-log.store.mongo.spec.ts` ·
`apps/api/src/admin/vault-history.controller.ts` ·
`apps/api/src/admin/vault-history.controller.spec.ts` ·
`apps/admin/app/subject/[kind]/[id]/vault/[provider]/page.tsx` ·
`docs/decisions/DR-0004-vault-release-log-retention.md`

**Edited, additively and in one or two lines each:**
`packages/contract/src/index.ts` (one export) ·
`packages/contract/src/admin.ts` (one enum member) ·
`packages/contract/src/admin.test.ts` ·
`apps/api/src/vault/vault.service.ts` (the fire) ·
`apps/api/src/vault/vault.service.spec.ts` ·
`apps/api/src/vault/vault.module.ts` ·
`apps/api/src/admin/admin.module.ts` (one import, two array entries) ·
`apps/api/src/persistence/persistence.module.ts` (one binding per branch) ·
`apps/api/src/app.module.spec.ts` (the DI assertion) ·
`apps/admin/lib/api-admin.ts` (one fetcher) ·
`apps/admin/app/subject/[kind]/[id]/page.tsx` (one link per provider row) ·
`apps/admin/app/console.module.css` (only if a class is genuinely missing)

**`apps/api/src/app.module.ts` is NOT edited.** The new controller joins
`AdminModule`, which is already registered — the known additive conflict surface
this round is avoided entirely rather than negotiated.

**Not touched:** `packages/mcp` · `packages/app-mcp` (a sibling holds it) ·
`design/DESIGN.md` · `ORCHESTRATOR.md` · `docs/features-to-triage/LEDGER.md` ·
`docs/decisions/DR-0001` · anything under `apps/macos`, `apps/ios`, `apps/web`.

## 4. Design

`design/mocks/html/INDEX.md` records that **admin is out of scope for these
mocks**, so there is no frame to build against and none is invented — the same
position `spec-DOS-admin` §11 and `DeliveryHealthController` both took, and the
owner's "a mock precedes the build" instruction is satisfied by the mock that
already says this surface has none. The page reuses the console's existing
chrome vocabulary (`console.module.css`) and adds no new component type.

| Rule | Here |
|---|---|
| One proof-red **filled** moment per viewport | **Zero.** This page has no primary action; it is a read. A refused release is a chip — wash, border, label — exactly as a breached budget is. |
| A breach is never a filled red bar | Nothing here is a bar. |
| No fake progress percentages | Every number is an exact count. Nothing is derived into a rate. |
| Costs are estimate **bands** | No cost appears on this page. |
| Dark terminal block only where a run executes | No run executes in the console. |
| Unreachable machine dimmed, never hidden | No device is rendered here. |
| `--info` marks provenance only | Used once, in the footer line stating which service the rows were read from and when. |
| Reading serif, chrome grotesk, numbers mono | Entirely chrome; timestamps and counts are mono. |

The empty state is a sentence, not a blank: a key with no releases has never been
read, and saying so is the answer to the question the page exists to ask — which
is why it must not render as "no data".

## 5. Acceptance

| # | Criterion |
|---|---|
| A1 | Every `release` call appends exactly one row — on success and on each of `absent`, `revoked`, `unopenable`. |
| A2 | The row carries the executor identity and the run, and the caller cannot omit either. |
| A3 | Append-only is structural: no port, store or schema in this feature exposes an update, delete or TTL path. |
| A4 | A release log that throws does not fail the release — the key is still returned — and a NEGATIVE CONTROL proves a working log does record, so A4 cannot pass against a service that never writes. |
| A5 | The admin response contains no key material, no `fleetId` and no `runId` — asserted by seeding distinctive values and grepping the **serialised** response, and not vacuously: the response demonstrably contains rows. |
| A6 | Reading the history writes an audit row naming the acting admin, the subject and `vault.history`; an audit-store failure does not fail the read. |
| A7 | The API boots with the new providers registered — asserted by instantiating the real container, since no other gate does. |
| A8 | Retention is stated in `DR-0004` and the store implements it: nothing deletes a row. |

## 6. Assumptions

1. The fleet is the vault's scope, so the log's key is `{ fleetId, provider }` —
   matching `VaultDoc` and every other authorisation boundary in `apps/api`.
2. The admin console reaches this through the existing HMAC-signed POST hop and
   `AdminSignatureGuard`; no new credential type and no new secret.
3. `executor` is supplied by the caller of `release`. There is no caller yet, so
   nothing supplies it in production today — which is the same knowingly-taken
   lesser fault `DOS-key-vault` §8 recorded about `release` itself.

## 7. Deferred, and why

| Child | Reason |
|---|---|
| An audited escalation path from a log row to its run | The correlation an admin would want during a live compromise. It needs its own review because it deliberately crosses the redaction line D5 draws, and there is no admin run-lookup surface for it to land on yet. |
| A deployment-wide "what is reading keys" view | This view is per key, which is what answers the brief's question. A cross-tenant feed is a different surface with a different redaction argument, closer to `/deliveries` than to this. |
| Alerting on a refusal burst | The log now makes a probe visible to somebody who looks. Nothing watches it, which is the `DOS-notice-durability` §8.1 shape — recorded is not told — and it needs a threshold nobody has chosen. |
| Extracting the audit fire shared with `AdminService` | Two ~12-line `void`-fire-and-catch blocks now exist. Left duplicated deliberately: sharing it means editing `admin.service.ts`, and this fleet's worst defects have lived at the merge. A candidate extraction once the round is merged. |
| A production caller | Still no cloud executor in this repo. Unchanged by this item, and now the thing it is waiting for is instrumented before it arrives. |

## 8. Progress

**Status: In review.** Eight commits, each green before the next.

### What each acceptance criterion is actually backed by

| # | Verified by |
|---|---|
| A1 | `vault.service.spec.ts` "the release log" — one row per release attributed to executor and run, plus a case per refusal: `absent`, `revoked` and `unopenable` each assert their own row. |
| A2 | `executor` is a required fourth parameter; the typecheck found the last two callers that had not been updated. `vault-history.test.ts` bounds it and refuses an empty one. |
| A3 | Two layers, because one was not enough. `vault-release-log.store.contract.ts` walks the real object's prototype chain for a mutating verb, run against **both** adapters — so a delete added for a sweeper or a migration fails there rather than in review, and it is non-vacuous because the same walk finds `append` and `forKey`. That cannot see a **TTL index**, which deletes rows with no method at all, so `vault-release-log.schemas.spec.ts` asserts the schema installs none — nor a unique index, which would drop the second of two releases in the same millisecond. |
| A4 | `vault.service.spec.ts` "when the log is unavailable" — a `ThrowingLog` still returns the key and still moves `releaseCount`, with a **NEGATIVE CONTROL** proving a working log records. Without it the block would pass against a service that never wrote anything. |
| A5 | `vault-history.controller.spec.ts` "carries no key material, no fleet id and no run id" — seeds distinctive values, serialises the whole response, greps the bytes. Copied from `delivery-health.controller.spec.ts`'s A12 rather than restated. Non-vacuous: the response demonstrably holds a release, its executor travelled, and the log's own id is present. Backed at two more layers — `.strict()` on the wire schema refuses a `fleetId` or `runId` field, and `apps/admin`'s client parses the response against `.strict()` so a version skew that started sending one is rejected rather than rendered. |
| A6 | `vault-history.controller.spec.ts` — the row names actor, subject and `vault.history`, with null before/after; a failing audit store still answers, with its own negative control. |
| A7 | `app.module.spec.ts` builds the real container: `VAULT_RELEASE_LOG` resolves in the branch the tests run in, `VaultHistoryService` and `VaultHistoryController` instantiate, and a read against an untouched key returns `[]` rather than throwing. The route maps at `POST /v1/admin/vault-history`. |
| A8 | `DR-0004`. Nothing deletes a row, and A3's two layers are what keep that true. |

### Four things found by building it

1. **The A5 test earned its keep before it ever ran against product code.** The
   first version of its *fixture* built the log id as `vrl_<at>_<runId>` — so
   the run id travelled to the admin **inside the id that exists to replace
   it**, and the grep caught it on the first run. Every field-level check would
   have passed. That is why the id is `randomUUID()` and never a composite, and
   why the test greps bytes rather than field names.
2. **Two more callers of `release` existed than the sweep found.**
   `credits.service.spec.ts` and `runs.service.spec.ts` also construct a
   `VaultService`; only the typecheck named them. The brief's claim that
   `release` has no *production* caller is still true — all nine call sites and
   all six constructions are tests — but "I grepped for it" was not the same as
   "the compiler agrees".
3. **`truncated` had to become a required field.** The first draft returned
   `firstAt` with no way to say the window was full, which on a security log
   makes "this started on Tuesday" and "this was already happening before my
   window opens" render identically. The read now takes `limit + 1` so a page
   that exactly fills the window is not reported as truncated.
4. **A refusal never reaches `recordRelease`.** So before this log, a caller
   could hammer `release` against a provider nobody had deposited and leave no
   trace at all — the counter does not move on a refusal. Asserted directly:
   two probe attempts, two rows in the log, `releaseCount` still `0`.

### Gate evidence

Forced, uncached, at `b4f5482` — and with **Mongo reachable**, so the durable
adapters actually executed rather than skipping:

```
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
api:test: Test Suites: 63 passed, 63 total
api:test: Tests:       1201 passed, 1201 total
admin:test:       Tests  51 passed (51)
@dossier/contract:test:  Tests  663 passed (663)
web:test:       Tests  422 passed | 7 skipped (429)
dossier-app-mcp:test:       Tests  241 passed | 1 skipped (242)
[mongo] reachable at mongodb://127.0.0.1:27017 — the Mongo store and restart suites will run.
```

`apps/admin` e2e: **13 passed**, twice, on two different ports.

`packages/mcp`: **0 diff lines**.

**A measurement worth keeping.** An earlier forced run read 15/24 with **202
failed, 999 passed**. Every one of the 404 reported failure lines was the same
string — `Exceeded timeout of 5000 ms for a hook` — and **not one was an
assertion**. The same suite run alone at `-w 2` was 1201/1201. That is the
contention `ORCHESTRATOR.md` documents, measured from both ends rather than
labelled: the machine was at load average 167–187 from work that is not this
fleet, and roughly thirty Mongo suites were opening connections at once. No
timeout was raised.

`codex: opted out (ORCHESTRATOR.md) -> claude` at all three out-of-family
points. The one genuinely open call — whether `runId` may reach the admin wire
— went to `claude-fable-5` at high effort instead, which reached the same
conclusion independently and named the cost it accepts (D5).
