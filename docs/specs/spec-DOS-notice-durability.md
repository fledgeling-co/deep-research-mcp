# spec-DOS-notice-durability — a notice that survives the process

**Surface:** api · **Priority:** P1 · **Status:** Delivered
**Brief:** `docs/features-to-triage/DOS-notice-durability.md`
**Parents:** `spec-DOS-run-persistence` (D3, §9 "the notice outbox has no drain"),
`spec-DOS-push-transport` (§9.3 "retry with backoff for transient APNs failures")

## 1. The problem, stated as it actually is

Two merged features built the two halves of one thing.

`DOS-run-persistence` wrote `MongoRunNotifier` — it **records** a notice durably
so a drain can find one that was owed after a restart. `DOS-push-transport` then
wrote `ApnsRunNotifier` — it **sends** and does not record — and moved
`RUN_NOTIFIER` to `PushModule`. One token cannot have two providers, so the
transport won, and today a notice is best-effort: a delivery that fails while
the process dies is simply gone.

Three things were found while reading, and each changes the shape of the fix:

1. **`RUN_NOTICE_MODEL` was never registered.** `persistence.module.ts` passes
   fourteen models to `MongooseModule.forFeature` and `RunNotice` is not among
   them. `MongoRunNotifier` was therefore not merely unbound — it was
   **unconstructable**, and binding it as it stood would have thrown
   `MongooseModule` at boot. The outbox has existed as a schema and a test since
   `DOS-run-persistence` and has never been reachable from the container.
2. **The index it carries is not the query a drain runs.**
   `{ fleetId, sentAt, createdAt }` was written for "the drain query the
   transport will run", but a drain sweeps every fleet — it is a process-wide
   sweeper, not a request. The index a drain uses cannot lead with `fleetId`.
3. **The port has no way to mark anything.** `RunNotifier.notify` returns
   `Promise<void>` and the notice row has no id. "Record, then send, then mark"
   needs a store with an identity, which is the port `DOS-run-persistence`
   deliberately did not invent ("that is its brief to write"). This is that
   brief.

## 2. The load-bearing decision: compose, do not widen

`RUN_NOTIFIER` gets **one** provider, `DurableRunNotifier`, which holds a notice
store and a delegate `RunNotifier` and does record → send → mark. `ApnsRunNotifier`
is the delegate and is unchanged.

The alternative — teaching `ApnsRunNotifier` to write rows — was rejected for the
reason its own comment already gives: it "decides nothing about who should hear
or what should be said", it receives and sends. Durability is a second concern
with its own policy (what retries, how often, what is dead), and a transport that
also owns a retry policy is two things.

The composition also preserves the property `PushModule`'s warning exists for.
`RUN_NOTIFIER` and `RUN_ACTIVITY_NOTIFIER` still resolve to **one**
`ApnsRunNotifier`, therefore one `PushService`, therefore one HTTP/2 session:
`RUN_ACTIVITY_NOTIFIER` stays `useExisting: ApnsRunNotifier`, and
`DurableRunNotifier` is constructed with that same instance injected. Two
`useClass` bindings never appear.

`MongoRunNotifier` is **deleted**, not left beside the new store. It was the
second `RunNotifier` implementation, and a second implementation of the token
this feature exists to give one provider is the defect in dormant form.

## 3. The death policy, stated

"A notice retried forever is a different bug." So a notice has exactly five
terminal outcomes, and only one of them retries.

| Delivery result | Verdict | Why |
|---|---|---|
| `sent > 0` | **sent** | It reached somebody. Fan-out is per token; one arrival is a delivery. |
| `unaddressable` | **dead** — `unaddressable` | Nobody in the fleet holds a matching token. Waiting changes nothing: only a fresh registration would, and a device that re-registers gets fresh notices. **This is the revoke rule** — `DELETE /v1/devices/me/push-token` removes the token, the next attempt finds no registration, and the notice is buried rather than retried. |
| `unconfigured > 0`, `sent === 0` | **dead** — `unconfigured` | Not a transient failure: a deployment fact that cannot change while the process lives. A7 of `DOS-push-transport` says an unconfigured transport "says so and never fakes a delivery"; retrying one is a slower way of pretending it might work. |
| older than `NOTICE_MAX_AGE_MS` | **dead** — `expired` | Derived, not invented: it is `ALERT_EXPIRY_SECONDS`, the same hour the alert's own `apns-expiration` header carries. Past it APNs discards the push on arrival, so a retry is retrying something that cannot land. |
| `attempts >= NOTICE_MAX_ATTEMPTS` (5) | **dead** — `attempts` | The bound that makes "forever" impossible independently of the clock. |
| anything else (`failed`, dead tokens pruned) | **retry** at `now + 60s · 2^(attempts-1)` | The one genuinely transient case. Four retries — 1m, 2m, 4m, 8m — all inside the hour. |

The verdict is a pure function in `@dossier/contract` (`decideNoticeOutcome`),
beside `tallyDelivery`, because it is a function *of* a `PushDelivery` and
because a policy that lives in a service is a policy asserted through a service.

**`ALERT_EXPIRY_SECONDS` moves into the contract** rather than being copied. It
was a module-local constant in `push.service.ts` and is now needed in two places;
`DOS-push-transport` recorded "two numbers were about to become four" as the
defect it caught, and this is the same shape one round later.

## 4. Scope

**In:**

1. `@dossier/contract` — `ALERT_EXPIRY_SECONDS`, the notice policy constants,
   `NoticeDeathReason`, `NoticeVerdict`, `decideNoticeOutcome`.
2. `apps/api` — `RUN_NOTICE_STORE` and the `RunNoticeStore` port; the Mongo and
   memory adapters; the outbox schema's new fields and the drain's index;
   `RUN_NOTICE_MODEL` registered in the container.
3. `apps/api` — `DurableRunNotifier` bound to `RUN_NOTIFIER`, and `NoticeDrain`,
   an `@Interval` sweeper.
4. `MongoRunNotifier` deleted.

**Out, and why:**

- **A route that reads notices.** Nothing in the mocks draws one and no client
  asks. A read path for an outbox is an admin surface, and an admin surface is a
  design change first.
- **Per-device delivery rows.** The port carries a `deviceIds` array and
  `PushService` fans out over it; splitting a notice into a row per device would
  be a second opinion about fan-out held by the layer that does not do it. A
  notice is delivered when it reached *somebody*, which is what a run notice
  means.
- **A dead-letter reader or alert.** `deadAt`/`deadReason` are recorded and
  logged. Who is told, and how, is a product decision (§8.1).
- **Redis.** Nothing here is a counter or a lock; the claim is one conditional
  update.
- **`packages/mcp`.** Off limits.

## 5. Acceptance criteria

| # | Criterion | How it is proved |
|---|---|---|
| A1 | `RUN_NOTIFIER` has exactly one provider, and one `ApnsRunNotifier` serves both run ports | `app.module.spec.ts` resolves both tokens from a booted container and asserts `RUN_ACTIVITY_NOTIFIER` is the same object the durable notifier delegates to. |
| A2 | A notice is recorded before it is sent | `durable.run-notifier.spec.ts`: a delegate that throws still leaves a row in the store. |
| A3 | A send that succeeds marks the notice sent | Same suite: `sentAt` is set, and the drain does not pick it up again. |
| A4 | A notice whose send failed stays findable, and a **restart** delivers it | `notice.drain.spec.ts` builds a store, fails the first send, discards the notifier entirely, builds a *new* drain on the same store, and asserts the notice is delivered and marked. |
| A5 | A notice owed to a device that has revoked its token is dead, not retried | Drain suite: register a token, append a notice, `revokePushToken`, drain → `deadReason: 'unaddressable'`, `sentAt: null`, and a second drain claims nothing. |
| A6 | A notice cannot be retried forever | Contract suite over the policy; drain suite asserts the fifth failure buries the row and a sixth pass claims nothing. |
| A7 | Two drains do not send one notice twice | Store contract: two `claimDue` calls interleaved return disjoint sets. |
| A8 | Nothing here can fail a run | `notify` swallows a store failure and a delegate failure, and `RunsService` still voids the call. Asserted in the durable-notifier suite. |
| A9 | The memory configuration keeps `RecordingRunNotifier`'s property | The store contract runs on both adapters; `runs.service.spec.ts` is untouched and still asserts "the question reached the origin device" with no network. |

## 6. Security

- **The drain is process-wide and therefore not fleet-scoped**, which is the one
  place this feature departs from CP §4 A01. It is the same departure
  `pruneDeadPushToken` documents: the scope rule stops a *caller* reaching a
  tenant it did not authenticate as, and a sweeper has no caller. Every
  fleet-scoped read on the store (`listByFleet`) takes a `fleetId` in the query.
- **A notice carries no secret.** `title` and `body` are the strings the run
  already shows on its own surfaces, and `deviceIds` are ids, not tokens. No
  token is ever written to the outbox — the token is resolved at send time from
  the device registry, which is what makes revocation take effect between the
  record and the send.
- **The outbox is bounded in time, not only in attempts.** A row can be dead by
  age with the clock alone, so a transport failure that also breaks the attempt
  counter cannot produce unbounded work.

## 7. Slices

1. **Contract** — `ALERT_EXPIRY_SECONDS`, policy constants, `decideNoticeOutcome`
   and its tests.
2. **Port + schema** — `RUN_NOTICE_STORE`, `RunNotice`, `RunNoticeStore`; the
   outbox schema's new fields and the drain index.
3. **Adapters** — `MemoryRunNoticeStore`, `MongoRunNoticeStore`,
   `MongoRunNotifier` deleted, one shared contract suite run against both.
4. **Composition** — `DurableRunNotifier` and its suite.
5. **Drain** — `NoticeDrain`, wiring in `PushModule` and `PersistenceModule`, the
   restart and revoke suites, `app.module.spec.ts`'s single-binding assertion.

## 8. Deferred children

1. **Nobody is told about a dead notice.** `deadAt`/`deadReason` are recorded and
   logged at `warn`. A fleet whose phone has been off for an hour silently loses
   the "your report is ready" banner — correct behaviour (the report is still
   there, and the run list shows it), but whether the *next* app launch should
   surface what was missed is a product judgement and a design change.
2. **The drain is per-instance, not leader-elected.** The claim is atomic so two
   instances cannot send one notice twice, but N instances each sweep on their
   own timer. Correct and slightly wasteful; a lock is a Redis decision.
3. **`deviceSchema` still declares an `id` path without `{ id: false }`**
   (`DOS-run-persistence` §8.3, `DOS-e2e-hardening`'s file). Unchanged here.

## 9. Decisions log

- **D1** — compose, do not widen: one `RUN_NOTIFIER` provider wrapping the
  transport. §2.
- **D2** — `MongoRunNotifier` deleted rather than kept beside the store. §2.
- **D3** — `unaddressable` and `unconfigured` are *dead*, not retried. §3.
- **D4** — the age horizon is `ALERT_EXPIRY_SECONDS`, derived from the header the
  push already carries, and that constant moves into the contract. §3.
- **D5** — the drain index replaces the fleet-led one; a sweeper's query cannot
  lead with `fleetId`. §1.2.

## 10. Delivered

Five slices, each committed as it went green, on `feature/DOS-notice-durability`.

| Slice | What landed |
|---|---|
| 1 | `@dossier/contract`: `ALERT_EXPIRY_SECONDS` moved in, the policy constants, `decideNoticeOutcome` + 8 cases |
| 2-3 | `RUN_NOTICE_STORE` and its port; the outbox schema's new fields and the drain index; `MemoryRunNoticeStore`, `MongoRunNoticeStore`, `MongoRunNotifier` deleted; one contract suite, both legs |
| 4 | `DurableRunNotifier` — record, send, mark — and `RunNoticeSender`, the wider transport method an outbox needs |
| — | `append` made a claim rather than an idle row (see below) |
| 5 | `NoticeDrain`; `RUN_NOTICE_MODEL` registered; both modules rewired; the restart, revoke and attempt-bound suites |

### What the build found that the spec did not predict

**An append had to BE a claim.** The obvious shape — record unsent, unattempted
and due immediately, then send — races its own caller. The only thing that
appends a notice is the notifier about to send it, so a drain sweeping in that
window finds a due row and delivers the same banner twice. A notice is therefore
born leased with its first attempt already counted, which also made the inline
path and the drained path symmetric: both hand `settle` a claimed row, so
`decideNoticeOutcome` never has to guess whose turn it is, and a process that
dies mid-send is recovered by the lease lapsing rather than by anything
releasing it. Found by writing the drain, not by reading the store.

**`test/app.module.spec.ts` asserted the binding this feature changes.** It
pinned `RUN_NOTIFIER` to `ApnsRunNotifier` — correct when written, and exactly
the guard `DOS-push-transport` added so a restored placeholder binding would be
caught. It is updated rather than deleted, and strengthened: the new cases assert
**object identity** across `RUN_NOTICE_SENDER`, `RUN_ACTIVITY_NOTIFIER` and the
class token, because "one instance, one APNs session" is an identity claim and a
`toBeInstanceOf` would pass with two.

**The three cases that drove `MongoRunNotifier` had to go somewhere.** They
asserted real properties (appended unsent, one row per notice, fleet-scoped), and
their subject no longer exists. Folded into the shared contract, so they now run
against both adapters rather than only the durable one.

## 11. Verified, and how

- `pnpm exec turbo run lint typecheck build test --force` — **`Tasks: 24
  successful, 24 total`, `Cached: 0 cached, 24 total`**, exit 0. The cache line
  rather than the task count, per CLAUDE.md.
- `apps/api` — **48 suites, 812 tests, 0 failures**, with a real `mongod`:
  `[mongo] reachable at mongodb://127.0.0.1:27017 — the Mongo store and restart
  suites will run`. Both legs of the outbox contract executed; the Mongo leg is
  not a skip.
- `@dossier/contract` — 16 files, **594 tests**, 0 failures.
- `packages/mcp` — **0 changed lines** (`git diff --numstat -- packages/mcp` is
  empty), so `mcp:gate` is not implicated.
- No Swift file, `apps/macos`, `apps/ios` or `packages/dossier-kit` path is
  touched — 0 files — so `swift:gate` and `ios:gate` are not implicated. No
  fixture changed, so nothing the Swift decode pins can have moved.
- `pnpm-lock.yaml` untouched: no dependency added. `@nestjs/schedule` and
  `ScheduleModule.forRoot()` were already there.
- `external-model-clis: off` for this repo — every review ran in-family.
  **codex: opted out.**

## 12. Not verified, and stated

- **No real APNs delivery.** Everything is proved against a stub `ApnsClient` and
  a real MongoDB. `DOS-push-transport` §8 still holds: the App Group is
  unprovisioned and there is no Team ID, so "a phone received it" is not
  assertable in this repo by any means.
- **Concurrency is proved against one `mongod`, not two API processes.** The
  claim's atomicity is asserted by interleaving two `claimDue` calls against one
  database, which is where the atomicity lives; it is not a two-process test.
- **No Playwright suite.** This feature adds no route, no page and no pixel — the
  user-visible behaviour is that a banner which was owed arrives, and there is no
  browser surface to drive. The acceptance oracle is the drain suite, which runs
  the production `PushService` and `ApnsRunNotifier` over a real device registry
  rather than a stubbed notifier, because A5's cause — the registry no longer
  holds a token — is a fact only the real fan-out can discover.
- **The `@Interval` timer is never allowed to fire in a test.** `drainOnce` is
  driven directly; what is asserted about the timer is only that `sweep()` cannot
  reject. A suite that waited fifteen seconds for a sweep would be a slow test of
  `@nestjs/schedule`.
