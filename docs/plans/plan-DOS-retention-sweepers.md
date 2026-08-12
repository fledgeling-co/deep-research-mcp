# plan-DOS-retention-sweepers — seven slices, two apps, no shared code

**Spec:** `docs/specs/spec-DOS-retention-sweepers.md` · **Branch:** `feature/DOS-retention-sweepers`
**Tier:** Standard. Two independent mechanisms, each small; the cost is in the
consistency proofs, not the code.

Each slice is committed as it goes green. Slices 1–3 are `apps/api` + contract;
4–6 are `apps/web`; they do not touch each other's files.

---

## Slice 1 — the floor, in the contract

`packages/contract/src/push.ts`, appended beside `DELIVERY_HEALTH_WINDOW_MS`:

```ts
export const NOTICE_RETENTION_FLOOR_MS = DELIVERY_HEALTH_WINDOW_MS;
export function clampNoticeRetentionMs(requestedMs: number): number;
```

Non-finite or non-positive input returns the floor — a typo cannot delete
yesterday. Tests in `src/push.test.ts`. **A4.**

## Slice 2 — `purgeSettled`, one port, two adapters

- `apps/api/src/runs/ports.ts`: `purgeSettled(before, limit): Promise<number>`
  appended to `RunNoticeStore`, documented with §4.3's rule — the filter is
  "settled", the oracle is the terminal timestamp, and an owed notice is
  invisible to it at any age.
- `MemoryRunNoticeStore.purgeSettled` (appended to that class only).
- `MongoRunNoticeStore.purgeSettled` — one `deleteMany` over
  `$or: [{ sentAt: { $ne: null, $lte: before } }, { deadAt: { $ne: null, $lte: before } }]`,
  bounded by an `_id`-projected `find(...).limit(limit)` first so the delete is
  bounded per CP §6.14.
- A `purgeSettled` section appended to `run-notice.store.contract.ts`, so both
  adapters run it. **A1, A2.**

## Slice 3 — `NoticeRetention`

`apps/api/src/push/notice.retention.ts`, in `NoticeDrain`'s shape: `@Interval`,
a `sweepOnce(nowMillis)` a test drives directly, a catch that logs. Window from
`NOTICE_RETENTION_DAYS` through `clampNoticeRetentionMs`. Registered in
`push.module.ts` (one provider entry). `app.module.ts` untouched.

Tests: `notice.retention.spec.ts` for behaviour + the swallow; a **container
boot** case that resolves `NoticeRetention` from a real Nest module — Nest DI has
bitten this repo twice and no other gate instantiates a module. **A3, A5, A14.**

## Slice 4 — the report model gains a tombstone

`artifactsPurgedAt: { type: Date, default: null }` on `reportSchema` in
`apps/web/lib/models.ts`. Nullable, absent on every existing row, read by
nothing on the read path — so it cannot change what a reader sees.

## Slice 5 — `sweepExpiredArtifacts`

`apps/web/lib/reports/retention.ts`. Signature takes its collaborators so the
policy is testable without Blob or a real clock:

```ts
sweepExpiredArtifacts({ now, limit, graceMs, deleteBlob, find, clearArtifact, markSwept })
```

Order, per §4.5, per artifact: `deleteBlob(url)` → `clearArtifact(slug, kind)`.
Only after all three succeed does `markSwept` set `artifactsPurgedAt`.

Eligibility is `availabilityOf({status, expiresAt}, now).state === 'expired'`
**and** `expiresAt + graceMs <= now` — imported, never re-derived. A report with
`expiresAt: null` (claimed) and a `revoked` report are both ineligible, the
first because it is not expired and the second because `availabilityOf` ranks
revocation first.

Tests: `retention.test.ts` — **A6** (the read rule with no sweep in the picture),
**A7** (record counts unchanged), **A8**, **A9** (env moved both directions),
**A10** (a `deleteBlob` that throws *after* deleting; store still consistent, the
next sweep completes it), **A13** (grace).

## Slice 6 — the cron route

`apps/web/app/api/internal/reports/retention/route.ts`. `CRON_SECRET` compared
with `timingSafeEqual` over SHA-256 digests, per the repo's other internal
secret. Response is four numbers. `vercel.json` gains one `crons` entry;
`.env.example` gains `CRON_SECRET` and `REPORT_BLOB_GRACE_DAYS`.

Tests: **A11** (the A12-copied tenant grep), **A12** (401 on a wrong secret, and
nothing swept).

## Slice 7 — `DR-0003`, then the gate

`docs/decisions/DR-0003-sweeper-retention-windows.md`: the two provisional
numbers, the owner, and the `DR-0001` interaction §4.6 creates. `DR-0001` is not
edited.

Then `pnpm exec turbo run lint typecheck build test --force`, asserting
`Cached:  0 cached` and a clean `packages/mcp` diff. **A15.**

## Risks

- **`purgeSettled` in files a sibling is editing.** Additive-only, appended to
  the end of the `*RunNoticeStore` classes the sibling does not touch (spec §6).
- **A Mongo `*.mongo.spec.ts` red under load.** The machine is at load ~150 and
  these suites time out on *connect*, not on assertion. Re-run alone before
  diagnosing; never raise the timeout.
