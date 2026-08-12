# spec-DOS-retention-sweepers — reclaiming two stores that only ever grow

**Status:** Triaged · **Brief:** `docs/features-to-triage/DOS-retention-sweepers.md`
**Surface:** `apps/api` (notice outbox) + `apps/web` (report blobs). No UI, no mock, no Swift. · **Priority:** P1
**Branch:** `feature/DOS-retention-sweepers` · **Base:** `ai/monorepo-and-design-contract`
**Deferred by:** `DOS-delivery-observability` §11.4 · `DOS-reports` deferred 4

---

## 1. What this is

Two stores in this product have a write path and no reclaim path. This adds the
reclaim path to each. They are one item because they are one discipline — a
sweeper is a **cost** mechanism and never a correctness one — and they share no
code, which is stated here so a later reader does not go looking for the
abstraction that unifies them.

**The load-bearing sentence, for both halves:** if deleting a sweeper would
change what a reader can read, the design is wrong. Everything below is arranged
to make that checkable rather than asserted.

## 2. The premise, verified rather than assumed

Round 7 has found five stale brief claims. Both of this brief's were checked
against the tree at `b087fe2` and both are **open**:

| Claim | Verdict | Evidence |
|---|---|---|
| The notice outbox has no retention policy at all | **Open** | No `purge`, `prune`, `deleteMany`-by-age or TTL index over `RunNoticeStore`. The only `deleteMany` is `append`'s activity supersede, and every `prune` in `push/` is a dead *device token*, not an outbox row. |
| Expired report blobs are never reclaimed | **Open** | `del` from `@vercel/blob` is imported in exactly one place, `apps/web/lib/reports/blob-roundtrip.test.ts`, to clean up after itself. No production code deletes a blob. |

Two further facts the design depends on, also verified rather than assumed:

- **`DELIVERY_HEALTH_WINDOW_MS` is 24 hours** (`packages/contract/src/push.ts:708`),
  and `DeliveryHealthService.view` queries `now - DELIVERY_HEALTH_WINDOW_MS`.
  The admin view therefore cannot see a row older than a day, and pruning rows
  older than that changes nothing it displays. This is the floor, and §4.2 makes
  it impossible to set retention below it.
- **`DOS-reports` A14 already exists**: a report that is published, not withdrawn
  and not expired, whose stored text cannot be fetched, renders an honest 502
  card. That is precisely the state a swept report re-enters if the retention
  window is later *lengthened*, and it is already built and tested. §4.5 leans on
  it rather than inventing a state.

## 3. What is deliberately NOT built

**No run record is deleted, anywhere in this feature.**

`DOS-stranded-reservations` (merged this round, `6130677`) releases money on the
evidence "the run record is absent, therefore the run never existed", and named
this item in its §3.3:

> a retention sweep must not delete a run record while any reservation still
> names it, or it manufactures exactly the evidence this feature releases money
> on.

The coupling is honoured by making it **moot**. Neither store in this brief is
the run store: one is the notice outbox, the other is Blob storage plus the
`artifacts` sub-document of a report. Run retention is not in this brief and is
not smuggled in — so "record absent" keeps meaning "never existed", and
`DOS-stranded-reservations` needs no second test. A7 asserts this by counting
run records across a sweep rather than by argument. If run retention is ever
wanted, it is a new brief and it inherits that spec's §3.3 in full.

**No report record is deleted either** — see §4.4. Only bytes are reclaimed.

**No new UI.** The feature exposes one machine endpoint that returns counts. The
existing admin delivery view needs no change (§2). `design/DESIGN.md` is
therefore not engaged, and there is nothing for a mock to carry.

## 4. Decisions

### 4.1 Two sweepers, two mechanisms, because the two apps are different runtimes

BP §16 is explicit: a **persistent process** schedules its jobs in-process and
serverless work gets an HTTP cron with a `CRON_SECRET` — *"don't add a
`CRON_SECRET` HTTP endpoint for work the persistent process can run directly."*

- `apps/api` is a long-lived Nest process with `ScheduleModule.forRoot()` already
  registered. Its sweeper is an `@Interval`, exactly as `NoticeDrain` is.
- `apps/web` is serverless on Vercel and already runs a `crons` array in
  `apps/web/vercel.json`. Its sweeper is a route behind `CRON_SECRET`.

That is not two answers to one question; it is one rule applied to two runtimes.

### 4.2 Outbox retention has a floor derived from the view's window, not typed twice

The brief's constraint — *"a retention window that erases yesterday makes
`DOS-delivery-observability`'s view answer a narrower question than it does
today"* — is enforced by **derivation**, not by choosing a number larger than 24
hours and hoping the two stay in step.

`packages/contract/src/push.ts` gains `NOTICE_RETENTION_FLOOR_MS`, defined *as*
`DELIVERY_HEALTH_WINDOW_MS`, and `clampNoticeRetentionMs(requested)` which
returns the larger of the two. The operator's number is an input to a clamp, so
a deployment that sets one hour gets a day and the view stays whole. If someone
later widens the view's window, the floor moves with it in the same edit.

The number itself — `NOTICE_RETENTION_DAYS`, default **30** — is provisional and
recorded in `DR-0003`, for the reason `DR-0001` exists: a stand-in that lives
only in a comment quietly becomes the product.

### 4.3 Only a settled notice is ever pruned

The purge filter is `sentAt != null OR deadAt != null`, and the age oracle is the
**terminal** timestamp, not `createdAt`. An unsent, unburied row is never
deleted, at any age, by any operator setting.

This is what makes the sweeper structurally unable to lose a notice: the rows it
can see are the rows that are already finished with. It is also why no
interaction with `NoticeDrain` needs a lock — a claimed row is unsent and
unburied, so it is invisible to the purge no matter when the two timers coincide.
Every row does eventually reach terminal, because `decideNoticeOutcome` buries on
a deadline; nothing accumulates in the un-prunable set for ever.

### 4.4 The report sweep reclaims bytes and keeps the record

The record is metadata measured in bytes; the blobs are the cost. Deleting the
record would also throw away the one thing `DOS-reports` A5 fought for — an
expired report answering **410 with its own sentence** rather than a 404 that
pretends it never existed. So:

**Blobs are deleted. The record is kept for ever, with `artifactsPurgedAt` set.**

Three things follow. Read-time expiry is untouched, because `expiresAt` is
untouched. The reservations coupling is moot (§3). And a swept report is still
enumerable, which is what makes the crash below recoverable.

### 4.5 Blob first, then the record. The survivable orphan is the dangling URL

A sweep that dies between the two writes leaves one of two orphans, and they are
not symmetric:

| Order | Orphan after a crash | Survivable? |
|---|---|---|
| Record's URL cleared first, then the blob | Bytes in Blob storage that **nothing points at** | **No.** Unreachable and unenumerable — the exact cost this feature exists to remove, made permanent and now invisible. |
| **Blob deleted first, then the record** (chosen) | A record whose `artifacts.<kind>.url` names bytes that are gone | **Yes.** |

The dangling URL is survivable for three independent reasons, and it needs only
one of them:

1. The report is **expired**, so `availabilityOf` returns 410 and every read path
   returns before it ever reaches the URL. `loadArtifact`, `loadReportForPage`
   and `loadReportForBundle` each null the URL when `readable` is false.
2. The record is still enumerable by the same query that found it, so **the next
   sweep finishes the job**. `del` on an absent blob does not throw, so the retry
   is safe.
3. If the window is later lengthened and the report becomes readable again,
   `DOS-reports` A14 already renders that state honestly — a 502 card saying the
   report is published and not withdrawn — rather than an empty reading column.

The record write is a **tombstone**, `artifactsPurgedAt`, written once after all
three blobs are gone — not three URL clears. The `artifacts` URLs are left in
place deliberately: clearing them would buy nothing (every read path nulls the
URL before reaching it) and would fight `artifacts.*.required`. The tombstone is
also the "already swept" marker, which is what makes a half-finished sweep
recoverable: null means unfinished, so the next sweep finds the report again and
re-runs deletes that are idempotent.

### 4.6 A grace period past expiry, because `DR-0001` is reversible in both directions

`DR-0001` records that the retention number is one env var and that **changing it
moves already-published reports in both directions** — lengthening brings expired
reports back. Bytes deleted the instant a report expires would make that
reversal cosmetic on the day it is most likely to be exercised.

So the sweep waits `REPORT_BLOB_GRACE_DAYS` (default **30**) *past* `expiresAt`.
Inside the grace window the reversal is total; outside it, A14. This is a new
provisional number and it is recorded in `DR-0003` alongside the notice one.

### 4.7 The sweeper reads the same expiry function the reader does

`isReclaimable` calls `availabilityOf` from `apps/web/lib/reports/availability.ts`
and sweeps only what it calls `expired`. It contains no comparison of its own
against `expiresAt`. That is the mechanical form of "read-time expiry stays
authoritative": the sweeper is strictly **downstream** of the read rule, and A6
asserts the direction by deleting the sweeper from the picture entirely and
showing the read rule unchanged.

**The retention number does not appear in the sweeper at all**, which is stronger
than the brief's "do not harden 180 days into a sweeper". Verified rather than
assumed: `anonymousRetentionDays()` has exactly one production caller,
`publishReport`, which stamps each report's own `expiresAt`. The sweep reads that
stored value. The env var and the sweeper can therefore never disagree, because
the sweeper has never seen it.

**A correction this turned up.** `DR-0001` § Reversal cost says changing the
number *"changes already-published reports too — in both directions"*. It does
not: `expiresAt` is stamped at publication, so a change reaches reports published
afterwards and no others. The claim `DR-0001` actually needs — that the rule
holds with no sweeper, because the *comparison* is evaluated at read time — is
true, and is what this feature rests on. Recorded in `DR-0003` and **not** edited
into `DR-0001`, which is the owner's and whose fix (deriving expiry on read) is a
product decision with a real cost.

**A revoked report is never swept.** Revocation is not expiry, its bytes are not
governed by the retention clock, and `availabilityOf` puts revocation first for a
reason. Asserted in A8.

### 4.8 Both sweepers swallow

`DOS-delivery-observability` A14: nothing may fail a run, a notice or a report
read. Neither sweeper is on any of those paths at all — one is a timer, one is a
cron route — but each still catches its own failures and logs rather than
throwing, because a timer callback that rejects is an unhandled rejection and the
process it protects should not die of protecting it. `NoticeDrain.sweep` already
has that shape and this copies it.

### 4.9 The cron route exposes counts, never a tenant

`DOS-delivery-observability` A12 asserts its view exposes no tenant identifier by
seeding a distinctive `fleetId` and grepping the serialised response for it. The
retention route's response is `{ scanned, reportsSwept, blobsDeleted, failures }`
— four numbers — and A11 copies that test rather than restating the rule: it
seeds a distinctive `deviceId` and slug, sweeps, and greps the serialised body.

## 5. What is built

### 5.1 `packages/contract` — the floor, so it cannot drift

```
NOTICE_RETENTION_FLOOR_MS = DELIVERY_HEALTH_WINDOW_MS
clampNoticeRetentionMs(requestedMs: number): number
```

Adjacent to `DELIVERY_HEALTH_WINDOW_MS` in `src/push.ts`, exported from the
index, unit-tested in `src/push.test.ts`.

### 5.2 `apps/api` — the outbox sweeper

- `RunNoticeStore.purgeSettled(before: number, limit: number): Promise<number>`
  added to `apps/api/src/runs/ports.ts`. Deletes settled rows whose terminal
  timestamp is at or before `before`, bounded per CP §6.14, returns the count.
- `MemoryRunNoticeStore.purgeSettled` and `MongoRunNoticeStore.purgeSettled`,
  each appended to its own class.
- A new section in `apps/api/src/persistence/run-notice.store.contract.ts` so the
  memory twin and the Mongo store are held to one contract — the round-6 lesson.
- `apps/api/src/push/notice.retention.ts` — `NoticeRetention`, an `@Interval`
  service in the shape of `NoticeDrain`, registered in `push.module.ts`.
- `NOTICE_RETENTION_DAYS` in `apps/api/.env.example`.

### 5.3 `apps/web` — the blob sweeper

- `artifactsPurgedAt` on `reportSchema` in `apps/web/lib/models.ts`, nullable.
- `apps/web/lib/reports/retention.ts` — `isReclaimable` and `sweepCandidates`
  (the pure policy) plus `sweepExpiredArtifacts` (the thin Mongo binding). Split
  because this app has **no in-memory Mongo by design** (BP §15,
  `vitest.config.ts`): `lib/` tests are pure and database work is Playwright's.
- `apps/web/app/api/internal/reports/retention/route.ts` — `CRON_SECRET`-guarded.
- A `crons` entry in `apps/web/vercel.json`.
- `CRON_SECRET` and `REPORT_BLOB_GRACE_DAYS` in `apps/web/.env.example`.

### 5.4 `docs/decisions/DR-0003-sweeper-retention-windows.md`

The two new provisional numbers, their owner, and the `DR-0001` interaction.
`DR-0001` itself is **not edited** — it is the owner's record.

## 6. Shared surfaces, declared

`DOS-run-store-concurrency` runs this wave in `apps/api/src/persistence`. The
files overlap; the **regions do not**.

| File | This item owns | The sibling owns |
|---|---|---|
| `run.mongo.stores.ts` | `MongoRunNoticeStore` only | `MongoRunStore` (`upsert`) |
| `run.memory.stores.ts` | `MemoryRunNoticeStore` only | `MemoryRunStore` (`upsert`) |
| `runs/ports.ts` | one method on `RunNoticeStore` | the `RunStore` interface |
| `run-notice.store.contract.ts` | appended section | — (its suite is `run.stores.contract.ts`) |

Every change here is **additive** — one method appended at the end of a class,
one signature appended to an interface — so a both-sides resolution works, which
is how the two wave-1 collisions on `app.module.ts` resolved.

`apps/api/src/app.module.ts` is **not touched**: `NoticeRetention` registers in
`push.module.ts`, which is already imported.

`apps/api/src/app.module.spec.ts` gains one appended `it`, following that file's
stated convention — `DOS-key-vault` and `DOS-api-report-body` each added the
container-boot case their own providers needed, and this one does the same.

`packages/contract/src/push.ts` gains two adjacent exports at the end of an
existing constants block.

## 7. Acceptance criteria

| # | Criterion |
|---|---|
| **A1** | A settled notice older than the window is pruned; the store shrinks by exactly the rows the sweep reports. Asserted against **both** stores through the contract suite. |
| **A2** | An **unsent** notice is never pruned, at any age, with retention set to its floor. Same for a notice mid-retry with a lapsed lease. |
| **A3** | A notice inside `DELIVERY_HEALTH_WINDOW_MS` is never pruned even when `NOTICE_RETENTION_DAYS` is set below it — the clamp, asserted end to end, and the admin view returns the same body before and after a sweep. |
| **A4** | `clampNoticeRetentionMs` returns the floor for anything at or below it and the request above it. Unit, in the contract. |
| **A5** | The retention sweep cannot fail its process: a store that throws is caught and logged, and the timer callback resolves. |
| **A6** | **Read-time expiry stands without the sweeper.** An expired report is unreadable on the page and on all three download routes with no sweep ever run — the direct test the brief asks for. |
| **A7** | A full sweep deletes **zero** run records and zero report records. Counted before and after, not argued. |
| **A8** | A **revoked** report inside its retention window is never swept; a report claimed to an account (`expiresAt: null`) is never swept. |
| **A9** | The sweeper reads no retention number: two reports published under different windows are judged by their own stored `expiresAt`. No retention constant exists in the sweeper. |
| **A10** | A crash between deleting a blob and clearing its URL leaves a consistent store: the report still 410s, and the **next** sweep completes it. Driven by a deleter that throws after the delete. |
| **A11** | The cron route's response contains no tenant identifier. Seeds a distinctive `deviceId` and slug, greps the serialised body — `DOS-delivery-observability` A12's test, copied. |
| **A12** | The route refuses a missing or wrong `CRON_SECRET` with 401 and sweeps nothing. |
| **A13** | Grace: a report past `expiresAt` but inside `REPORT_BLOB_GRACE_DAYS` is not swept; past both, it is. |
| **A14** | The Nest container **boots** with `NoticeRetention` registered — DI resolved, not merely type-checked. |
| **A15** | `pnpm exec turbo run lint typecheck build test --force` is 24/24 with `Cached: 0 cached`; `packages/mcp` has 0 diff lines. |

## 8. Deferred children

1. **A rollup for the admin view.** §11.4 asked for retention *and* a rollup so
   the view can answer "was it worse last Tuesday". This ships the retention
   half; a time series needs an aggregate written before its rows are pruned,
   which is a store and a surface of its own.
2. **Run-record retention.** Not in this brief, and it inherits
   `spec-DOS-stranded-reservations.md` §3.3 in full if it is ever raised.
3. **Leader election for the sweepers.** Same as `DOS-notice-durability` §8.2:
   N instances each sweep correctly and slightly wastefully. The purge is
   idempotent, so the waste is a duplicate query and never a double delete.
4. **Confirming the two numbers in `DR-0003`.** The owner's, like `DR-0001`'s.
