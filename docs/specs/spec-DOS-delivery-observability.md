# spec-DOS-delivery-observability — one outbox, and somebody told

**Surface:** api · **Priority:** P1 · **Status:** Delivered
**Brief:** `docs/features-to-triage/DOS-delivery-observability.md`
**Parents:** `spec-DOS-notice-durability` (§8.1, §8.2),
`spec-DOS-apns-resilience` (§8.1, §8.2)

## 1. The problem, stated as it actually is

Two merged features made delivery durable and resilient, and each recorded the
same hole in its own deferred list: **the thing they built is invisible, and it
only covers one of three producers.**

Three facts, each checked against the tree rather than inferred:

1. **`deadAt`/`deadReason` are written and nothing reads them.** The only reader
   is `Logger.warn` in `DurableRunNotifier.settle`. `RunNoticeStore` has no
   aggregate and no route; `listByFleet` exists and has no caller. A notice that
   exhausted its retries and a notice that was never owed are operationally the
   same silence.
2. **Every burial logs at `warn`, including the expected one.** `unaddressable`
   is the *revoke rule* — a device called `DELETE /v1/devices/me/push-token` and
   the next attempt correctly finds nobody. It is the most common burial there
   is, and it shares a log level with `unconfigured`, which means the deployment
   has no APNs credentials at all. A warn stream in which the routine case is the
   loudest case is a stream nobody reads, which is why "recorded" has not turned
   into "told".
3. **Two of the three producers never touch the outbox.**
   `ApnsRunNotifier.update` (Live Activity) and
   `PushAndEmailBudgetNotifier.pushNotice` (budget) call `PushService` directly.
   They inherited `DOS-apns-resilience`'s in-request retry — three attempts over
   seconds — and none of `DOS-notice-durability`'s store-and-forward, so a
   process that dies mid-send still loses them outright.

## 2. The load-bearing decision: one outbox, three channels, three thin adapters

The brief's first requirement is structural: *one outbox, not three*. The row
already exists, the drain already exists, the policy already exists as a pure
function. What is missing is that a stored notice can only describe **one** kind
of send — two strings to a device list — so the other two producers had nothing
to be stored as.

So `RunNotice` gains a **channel** and a channel-shaped **payload**, and the
mechanism is lifted out of the run notifier into `NoticeOutbox`:

| Piece | Before | After |
|---|---|---|
| The row | run alerts only | `channel: 'run' \| 'budget' \| 'activity'` + payload |
| The mechanism | `DurableRunNotifier` (record → send → mark) | `NoticeOutbox` (`enqueue`, `settle`) |
| `RUN_NOTIFIER` | `DurableRunNotifier` | `DurableRunNotifier`, now a thin adapter |
| `RUN_ACTIVITY_NOTIFIER` | `ApnsRunNotifier` directly | `DurableActivityNotifier` → outbox |
| budget push leg | `PushService.alertDevices` | outbox |
| the send | `RunNoticeSender.deliver` | `NoticeSender.deliver`, dispatching on channel |
| the drain | unchanged | unchanged — it never held policy and still does not |

**Three adapters, one mechanism.** The alternative — teaching each producer to
record its own rows — is the second and third mechanism the brief forbids, and
it would give `decideNoticeOutcome` three callers that each decide separately
what counts as dead.

**`RUN_NOTIFIER` still resolves to `DurableRunNotifier` and that binding is not
touched.** `test/app.module.spec.ts` pins it, and that assertion is the guard
`DOS-push-transport` added and `DOS-notice-durability` strengthened. This feature
adds a fourth name to the one `ApnsRunNotifier` instance rather than disturbing
the three that exist: one class, one `PushService`, one HTTP/2 session, still
proved by object identity.

## 3. The row, widened without a migration

Every change to the schema is additive or a relaxation, so no existing document
has to be rewritten and no backfill runs.

| Field | Change | Why a legacy row still reads |
|---|---|---|
| `channel` | new, `default: 'run'` | A row written before this feature *is* a run notice, and Mongoose applies the default on read for a missing path. |
| `payload` | new, `default: null` | A run notice has no payload; the two existing fields carry it. |
| `runId` | `required` → `default: null` | Relaxing validation affects new writes only. A budget notice has no run, and inventing one would be a lie the collapse id would then have to keep. |
| `deviceIds` | `[String], default: []` → `default: null` | **The distinction is load-bearing.** `PushService.alertDevices` documents that omitting `deviceIds` addresses the whole fleet while `[]` addresses nobody, "and the two must never collapse into each other". A budget notice is fleet-wide, so it stores `null`; a run notice always stores its real list. Legacy rows hold arrays and are unaffected. |
| `title` / `body` | `required` → `default: ''` | An activity carries a content state, not two strings. |

`deadAt` gains an index (`{ deadAt: -1 }`) because the admin view sorts and
counts on it. It is the only new index.

**The names `RunNotice`, `RUN_NOTICE_STORE` and the `run_notices` collection do
not change.** A rename of the collection is a data migration bought for a
cosmetic gain, and CLAUDE.md's rule is the minimum change that solves the
problem. The type comment states plainly that "run" is the outbox's historical
name rather than a claim about every row.

## 4. An activity notice supersedes; an alert stacks

A durable queue for Live Activity updates is wrong if it is only durable. An
activity payload is a **state snapshot**, so a retry four minutes later would
push stale progress at a widget — and if the run has since finished, it would
paint a live frame over an ended one. Durability making the product worse.

The rule that fixes it is already on the wire. `PushService.updateLiveActivity`
sends `collapseId: apnsCollapseId(runId)` — one id per run, the `end` included,
because "any two updates for one run are redundant by construction". **The outbox
collapses on the same key APNs collapses on:** enqueuing an activity notice
supersedes any unsent, unburied activity notice for the same run.

So a retry always carries the newest state, an `end` replaces a stale `update`,
and the property that actually matters — a Live Activity that never receives its
`end` sits on the lock screen until iOS's own stale timer — is the one the outbox
now guarantees.

Alerts stack, and are unchanged. A run notice and a budget notice are **events**
("your report is ready", "openai breached"), not snapshots; two of them are two
things that happened. Existing run-notice behaviour is therefore bit-for-bit what
`DOS-notice-durability` shipped.

## 5. The email leg stays inline, and is not stored

`PushAndEmailBudgetNotifier` sends over two channels. Only the **push** leg
enters the outbox.

- `decideNoticeOutcome` is a pure function of a `PushDelivery` whose vocabulary
  is APNs': `dead` is a revoked token, `rejected` is a refused request,
  `unconfigured` is a missing key. An email outcome merged into it would make
  "APNs refused" and "SMTP refused" one reason.
- The outbox retries a whole notice. A retried budget notice would re-send an
  email that already arrived, and a **duplicate** budget email is a worse defect
  than a missed one — the person has already been told, and the second copy reads
  as a second breach.
- `mergeDelivery`'s `unaddressable` keeps meaning what it says: the log line
  still fires only when *both* channels reached nobody.

Filed as a deferred child (§8.1) rather than silently true.

## 6. Surfacing: an admin view, and why not the other two

The brief offers three and asks for a decision: *a count, an admin view, or a log
a human actually reads.*

**It is an admin view, and the log levels are corrected on the way past.**

- **Not a metric or a health counter.** Nothing scrapes this deployment. A
  counter on `/health` that no collector reads is "recorded and announced to
  nobody" one layer up — the exact defect being fixed.
- **Not a log alone.** The brief rules it out directly: "recorded is what we
  already have". It is fixed anyway (§7) because a view is read when somebody
  goes looking and a log is what is there when they do.
- **An admin view, because the console already exists, is merged, and is where an
  operator already looks.** `design/mocks/html/INDEX.md` records that *admin is
  out of scope for these mocks*, and `DOS-admin` built the whole console under
  that exemption — so this surface needs no mock drawn first, unlike every other
  surface in the product.

### The view carries no tenant identifier, and that falls out of §7

Every **actionable** death reason is a deployment-level fact: `unconfigured` is a
missing credential, `rejected` is a request this code builds wrongly, `expired`
and `attempts` are APNs being unreachable. None of them is diagnosed by knowing
*whose* notice died. The one reason that is tenant-level — `unaddressable`, a
particular phone that logged out — is the expected one nobody chases.

So the view is aggregate: counts by reason and channel over a window, the live
depth of the outbox, and the most recent actionable burials named by channel,
kind, reason and last error. No `fleetId`, no `runId`, no email.

Three things follow, and each is a reason rather than a convenience:

1. **No audit row is required.** `DOS-admin` audits reads because its reads
   expose a subject; this one exposes none. It also means no new
   `AdminSubject` kind and no new `AdminAuditAction` — the two contract enums
   `DOS-admin-fleet-detach` is about to extend.
2. **No new secret and no new trust boundary.** The route is `POST` under the
   existing `AdminSignatureGuard`, exactly as every other admin route is, for the
   reason `AdminController` states: one signing scheme, and no identifier in a
   URL.
3. **It is a new controller file, not an edit to `AdminController`.** Same
   guard, same module, one added line in `admin.module.ts`. The fleet's worst
   defects have been merge defects, and a sibling is live on that controller.

## 7. Expected versus actionable, as a function

`noticeDeathSeverity` joins `decideNoticeOutcome` in the contract, beside the
tuple it reads, because a policy asserted through a service is a policy tested at
one remove from itself.

| Reason | Severity | Why |
|---|---|---|
| `unaddressable` | **expected** | The revoke rule fired. Nobody in the fleet holds a token; a fresh registration is the only thing that would change it, and a device that re-registers gets fresh notices. Routine. |
| `unconfigured` | actionable | The deployment has no APNs transport. Every notice is dying and will keep dying. |
| `rejected` | actionable | APNs refused the request permanently — a bad topic, an over-long collapse id, an over-large payload. This code built something APNs will always refuse. |
| `expired` | actionable | An hour passed with no delivery. APNs or the network was unreachable for that hour. |
| `attempts` | actionable | Five attempts over fifteen minutes, all transient failures. |

The log level follows the severity rather than being chosen at the call site:
expected burials drop to `log`, actionable ones stay at `warn`. That is the whole
of "a log a human actually reads" — the warn stream stops reporting a phone that
signed out, so what remains in it is worth reading.

## 8. Scope

**In:**

1. `@dossier/contract` — `NOTICE_CHANNELS`/`NoticeChannel`,
   `NOTICE_DEATH_SEVERITY`/`noticeDeathSeverity`, and the delivery-health view
   types and schema.
2. `apps/api/src/runs/ports.ts` — `RunNotice` gains `channel` and `payload`;
   `runId`/`deviceIds` become nullable; `RunNoticeStore` gains
   `supersedeActivity` and `health`.
3. `apps/api/src/persistence` — schema fields, the `deadAt` index, both adapters,
   and the shared store contract extended so every new case runs on both legs.
4. `apps/api/src/push` — `NoticeOutbox` and `NoticeSender`;
   `DurableRunNotifier` reduced to the `RUN_NOTIFIER` adapter;
   `DurableActivityNotifier` for `RUN_ACTIVITY_NOTIFIER`; the budget notifier's
   push leg routed through the outbox; the module rewired.
5. `apps/api/src/admin` — `DeliveryHealthController` + `DeliveryHealthService`,
   one line in `admin.module.ts`.
6. `apps/admin` — `/deliveries`, its client function, one nav link.

**Out, and why:**

- **Leader election for the drain.** `DOS-notice-durability` §8.2 stays open and
  the brief is explicit that arguing for it is its own item. The claim is atomic,
  so N instances are correct and slightly wasteful; nothing here changes that.
- **A durable email leg.** §5.
- **Per-device delivery rows.** Unchanged from `DOS-notice-durability`'s reasons:
  fan-out is `PushService`'s, and a notice is delivered when it reached somebody.
- **A user-facing "you missed this" surface.** `DOS-notice-durability` §8.1 asks
  whether the *next app launch* should surface what was missed. That is a client
  design change on three platforms and a mock that does not exist. This item
  answers the operator half, which is the half that has no design dependency.
- **Renaming the outbox collection.** §3.
- **`packages/mcp`.** Off limits.

## 9. Acceptance criteria

| # | Criterion | How it is proved |
|---|---|---|
| A1 | One outbox serves all three producers — no second store, no second drain | `push.module.spec` resolves `RUN_NOTIFIER`, `RUN_ACTIVITY_NOTIFIER` and the budget notifier from a booted container and asserts all three reach the **same** `NoticeOutbox` instance and the same `RUN_NOTICE_STORE`. |
| A2 | A budget push that fails is retried after a restart | Drain suite: fail the first budget send, discard the notifier, build a new drain on the same store, assert it delivers as a budget alert (fleet-wide, right collapse id). |
| A3 | A Live Activity update that fails is retried after a restart | Same shape, asserting `updateLiveActivity` is the call that gets replayed with the stored content state and event. |
| A4 | A second activity update for one run supersedes the first | Store contract, both legs: enqueue two, assert one unsent row remains and it holds the newer state; an `end` supersedes an `update`. |
| A5 | Superseding never touches a sent, buried, or other-run row | Store contract, both legs. |
| A6 | A run notice still stacks, and its behaviour is unchanged | The existing `DOS-notice-durability` suites pass untouched; the contract suite asserts two run notices are two rows. |
| A7 | A budget notice is fleet-wide, never `deviceIds: []` | Contract + drain suite: the replayed send omits `deviceIds`. The row stores `null` and the sender must not turn it into an empty array. |
| A8 | The email leg is sent once and never replayed | Budget notifier suite: a push that fails and is later drained emails exactly once. |
| A9 | `unaddressable` is expected; the other four are actionable | Contract suite over `noticeDeathSeverity`, exhaustive on the tuple. |
| A10 | An expected burial does not log at `warn`; an actionable one does | Outbox suite spying on the logger. |
| A11 | The admin view reports counts by reason and channel, and the outbox's depth | Service suite against a seeded store, both adapters. |
| A12 | The admin view exposes no tenant identifier | The response schema is `.strict()` and has no field for one; asserted by a test that seeds a distinctive `fleetId` and greps the serialised response for it. |
| A13 | The route is unreachable without the admin signature | Controller suite: an unsigned request is rejected by the class-level guard. |
| A14 | Nothing here can fail a run, a budget notice, or an activity update | Every adapter swallows; asserted per adapter. |

## 10. Slices

1. **Contract** — channels, severity, the health view types.
2. **Port + schema** — the widened row, `supersedeActivity`, `health`, the index.
3. **Adapters** — memory + Mongo, one shared contract suite, both legs.
4. **Outbox** — `NoticeOutbox`, `NoticeSender`, the three adapters, the rewiring.
5. **Admin surface** — API route + service, the console page, the nav link.

## 11. Deferred children

1. **A durable email leg for budget notices.** §5. Needs an idempotency key that
   `apps/web`'s notice endpoint would have to honour; that is its side of the
   hop, not this one's.
2. **The client half of "you were not told".** `DOS-notice-durability` §8.1's
   real question — whether the next app launch surfaces what was missed — is
   still open, on three platforms, and needs a mock.
3. **Leader election for the drain.** `DOS-notice-durability` §8.2, untouched.
4. **The view has no time series.** It answers "what is dying now"; "was it worse
   last Tuesday" needs retention and a rollup, and the outbox has no retention
   policy at all — rows are never pruned. Worth an item of its own.

## 12. Decisions log

- **D1** — one outbox, a channel on the row, three thin port adapters. §2.
- **D2** — every schema change additive or a relaxation; no migration, no
  backfill, and the collection keeps its name. §3.
- **D3** — an activity notice supersedes on the same key APNs collapses on;
  alerts stack. §4.
- **D4** — the push leg is stored, the email leg stays inline, because a
  duplicate budget email is worse than a missed one. §5.
- **D5** — the surface is an admin view; the console is out of mock scope, so it
  is the one surface in this product that needs no mock drawn first. §6.
- **D6** — the view carries no tenant identifier, because every actionable reason
  is a deployment fact; which also keeps this item off the two contract enums a
  live sibling is extending. §6.
- **D7** — severity is a function in the contract and the log level follows it;
  the expected burial stops shouting. §7.
- **D8** — the drain stays per-instance. Not argued for, not smuggled. §8.
