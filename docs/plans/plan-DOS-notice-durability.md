# plan-DOS-notice-durability

**Spec:** `docs/specs/spec-DOS-notice-durability.md` · **Tier:** Standard
**Branch:** `feature/DOS-notice-durability` · **Base:** `ai/monorepo-and-design-contract`

Five slices, each committed as it goes green. No UI: this feature changes no
pixel, so no mock frame is drawn (see §"Design" below).

## Design

`design/mocks/html/` draws the user-visible half of this feature already — the
iOS notification banner and the run list. A store-and-forward outbox is invisible
by construction: it changes *whether* a banner that was owed arrives, not what
one looks like. The repo's rule is to draw a mock where the work needs a surface
no mock draws; this work needs no surface, so nothing is drawn and nothing is
appended. An outbox admin frame would be inventing product the brief does not ask
for (spec §4, §8.1).

## Slice 1 — the policy, in the contract

`packages/contract/src/push.ts`

- Move `ALERT_EXPIRY_SECONDS` here from `apps/api/src/push/push.service.ts`
  (spec D4); `push.service.ts` imports it.
- `NOTICE_MAX_ATTEMPTS = 5`, `NOTICE_RETRY_BASE_MS = 60_000`,
  `NOTICE_CLAIM_LEASE_MS = NOTICE_RETRY_BASE_MS`,
  `NOTICE_MAX_AGE_MS = ALERT_EXPIRY_SECONDS * 1000`.
- `NOTICE_DEATH_REASONS = ['unaddressable','unconfigured','expired','attempts']`,
  `NoticeDeathReason`, `NoticeVerdict`.
- `decideNoticeOutcome({ delivery, attempts, createdAt, nowMillis })` — the table
  in spec §3, in that order: sent → unaddressable → unconfigured → expired →
  attempts → retry.

`packages/contract/src/push.test.ts` — one case per row, plus the backoff
progression and the boundary (`attempts === MAX` is dead, `MAX - 1` retries).

**Green:** `pnpm --filter @dossier/contract test`.

## Slice 2 — the port and the schema

`apps/api/src/runs/ports.ts`

```ts
export const RUN_NOTICE_STORE = Symbol('RunNoticeStore');
export type RunNotice = { id; fleetId; runId; kind; title; body; deviceIds;
  createdAt; attempts; nextAttemptAt; sentAt; deadAt; deadReason; lastError };
export type NewRunNotice = Omit<RunNotice, 'id'|'attempts'|'nextAttemptAt'|
  'sentAt'|'deadAt'|'deadReason'|'lastError'>;
export interface RunNoticeStore {
  append(notice: NewRunNotice): Promise<RunNotice>;
  claimDue(nowMillis: number, limit: number): Promise<RunNotice[]>;
  markSent(id: string, sentAt: number): Promise<void>;
  reschedule(id: string, nextAttemptAt: number, lastError: string | null): Promise<void>;
  bury(id: string, deadAt: number, reason: NoticeDeathReason, lastError: string | null): Promise<void>;
  listByFleet(fleetId: string, limit: number): Promise<RunNotice[]>;
}
```

`claimDue` is the atomic lease: filter `sentAt: null, deadAt: null,
nextAttemptAt <= now`, sorted oldest-due-first, and in the same operation
`$inc attempts` and push `nextAttemptAt` out by the lease. Not fleet-scoped, with
the `pruneDeadPushToken` reasoning written down (spec §6). Every other read takes
`fleetId` in the query.

`apps/api/src/persistence/run.schemas.ts` — `runNoticeSchema` gains `id`
(required), `attempts`, `nextAttemptAt`, `deadAt`, `deadReason`, `lastError`;
`{ id: false }` in the options (CP §6.3, as the other two schemas do); index
`{ id: 1 }` unique and `{ sentAt: 1, deadAt: 1, nextAttemptAt: 1 }` replacing
`{ fleetId, sentAt, createdAt }` (spec D5); keep `{ fleetId: 1, createdAt: -1 }`
for `listByFleet`.

**Green:** typecheck.

## Slice 3 — the two adapters, one suite

- `run.memory.stores.ts` — `MemoryRunNoticeStore`, cloning in and out like its
  siblings. `RecordingRunNotifier` untouched (spec A9).
- `run.mongo.stores.ts` — `MongoRunNoticeStore`; `MongoRunNotifier` **deleted**;
  `RunNoticeDoc` becomes the stored shape of `RunNotice`.
- `run-notice.store.contract.ts` — the shared suite: append defaults, claim
  respects `nextAttemptAt`, claim leases (a second immediate claim returns
  nothing — A7), `markSent`/`bury` remove a row from the claim set,
  `listByFleet` is fleet-scoped, and the store does not mutate the caller's
  object (the `$set`-casts-in-place defect `DOS-run-persistence` §8.1 found).
- Memory leg in `run-notice.store.spec.ts`; Mongo leg appended to
  `run.stores.mongo.spec.ts`, replacing the three `MongoRunNotifier` cases whose
  subject no longer exists.

**Green:** `pnpm --filter api test` with `mongod` up.

## Slice 4 — `DurableRunNotifier`

`apps/api/src/push/durable.run-notifier.ts` — record → send → mark, delegating to
the injected `ApnsRunNotifier`. Its own failure modes are swallowed and logged
(A8): a store that cannot append still attempts the send; a send that throws
leaves the row for the drain.

Sending is factored into one `attempt(notice)` method the drain reuses, so the
inline path and the drained path cannot diverge — that divergence is what would
make "record, send, mark" true on one path and not the other. It needs the
`PushDelivery`, so it calls `PushService.alertDevices` directly rather than
`RunNotifier.notify` (which returns void); the delegate's logging behaviour is
preserved by keeping `ApnsRunNotifier` as the thing that sends on the inline
path — see the file's own comment for the resolution.

`durable.run-notifier.spec.ts` — A2, A3, A8.

**Green:** `pnpm --filter api test`.

## Slice 5 — the drain and the wiring

- `apps/api/src/push/notice.drain.ts` — `@Interval(NOTICE_DRAIN_INTERVAL_MS)`
  calling `drainOnce(now)`, which claims a bounded batch, re-attempts each, and
  applies the verdict. Bounded (`NOTICE_DRAIN_BATCH = 50`) per CP §6.14.
- `push.module.ts` — `RUN_NOTIFIER` → `DurableRunNotifier`;
  `RUN_ACTIVITY_NOTIFIER` stays `useExisting: ApnsRunNotifier`; `NoticeDrain`
  added.
- `persistence.module.ts` — register `RUN_NOTICE_MODEL` in `forFeature`
  (currently absent — spec §1.1), bind `RUN_NOTICE_STORE` on both legs, export
  it, and rewrite the comment block that recorded the deferral.
- `notice.drain.spec.ts` — A4 (a *new* drain on the same store delivers what a
  discarded one failed to send), A5 (revoke → dead), A6 (the fifth failure
  buries).
- `app.module.spec.ts` — A1.

**Green:** full `pnpm gate --force`, `Cached: 0 cached` asserted.

## Risks

- **`@Interval` in a booted container.** `app.module.spec.ts` boots the real
  `AppModule`, so the drain's timer registers. The interval is 30s and the suite
  closes the app, which clears it; `drainOnce` is what the drain suite drives
  directly, so no test waits on a timer.
- **Schema change to a collection that has never been written in anger.** The
  outbox has no reachable writer today (spec §1.1), so there is no migration
  question: the first row this collection ever sees will carry the new shape.
- **`pnpm-lock.yaml`** is not touched — no dependency is added.
