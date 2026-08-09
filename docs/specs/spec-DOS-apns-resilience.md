# spec-DOS-apns-resilience — a push that survives a bad minute

**Surface:** api · **Priority:** P2 · **Status:** Delivered
**Brief:** `docs/features-to-triage/DOS-apns-resilience.md`
**Parents:** `spec-DOS-push-transport` (§9.3 retry with backoff, §9.4 collapse-id
tuning), composing with `spec-DOS-notice-durability` (which built the other half)

## 1. The problem, stated as it actually is

The brief names two pieces and the first one is half-built. Saying which half is
this item's first job, because the ledger makes it the job: *"`DOS-apns-resilience`
composes with `DOS-notice-durability` — whichever runs second owns saying which
half it does not."* This ran second.

**What `DOS-notice-durability` built.** A durable outbox for run notices, drained
on a timer, with a stated death policy: `NOTICE_MAX_ATTEMPTS = 5`, backoff of
1m/2m/4m/8m, an hour-long age horizon derived from the `apns-expiration` header,
and four death reasons. That is a real retry loop with a real bound, and this
item does not build a second one.

**What it left, and could not have done otherwise.** Its D3 records the two
failures it treats as terminal: `unaddressable` and `unconfigured`. Everything
else falls through to `retry`. That is correct given what it can see — and what
it can see is a `PushDelivery`, which counts `sent`, `dead`, `failed`,
`unconfigured`. **`failed` is one bucket holding two opposite things.** A 503 from
APNs and a `PayloadTooLarge` are both `failed: 1`, and the policy has no way to
tell the notice that will arrive next minute from the one that will never arrive.
So it retries both, five times, over fifteen minutes. The brief states the defect
in one line: *a `BadDeviceToken` retried with backoff is a bug that looks like
resilience*.

The outbox cannot fix this, because whether a failure can improve with time is a
fact about the wire, and the wire is `ApnsClient`. **That is the half this item
owns: the transport's verdict on whether a failure is worth another attempt.**
The outbox keeps owning how long to keep trying.

**Three of the four send paths have no outbox at all.** Only run notices go
through `DurableRunNotifier`. A budget breach (`PushAndEmailBudgetNotifier`) and
every Live Activity update (`ApnsRunNotifier.update`) call `PushService`
directly, once. A GOAWAY on the kept HTTP/2 session — which APNs sends routinely,
and which the `openSession` check only catches *between* requests, never during
one — loses those outright.

**And a fourth failure is manufactured here rather than met.** `apns-collapse-id`
is capped at 64 bytes; over it, APNs answers `400 BadCollapseId` and drops the
push. `ApnsRunNotifier` builds `` `${runId}:${kind}` `` and a run id is
`z.string().max(64)`, so a 64-character run id produces a 73-byte header on the
`question` notice — the single path a person is actually blocked on. Today that
is a permanent rejection classified as `failed`, retried five times over fifteen
minutes, then buried. The two halves of this item are the same bug seen twice.

## 2. The load-bearing decision: one retry policy, two time scales

The transport learns whether a failure *can* improve; the outbox decides how long
to *keep* trying. Neither is a queue the other duplicates.

| | Transport (`ApnsClient`, this item) | Outbox (`decideNoticeOutcome`, DOS-notice-durability) |
|---|---|---|
| Question | can this attempt ever succeed? | is this notice still worth an attempt? |
| Scale | milliseconds — 3 attempts inside one `send()` | minutes — 5 attempts over an hour |
| Bound | attempt count **and** a wall-clock deadline | attempt count **and** an age horizon |
| Covers | a GOAWAY, a reset, one 503 | an APNs outage, a phone in a tunnel, a restart |
| Reaches | every send path | run notices only |

The transport retry is deliberately short. It exists to survive a blip on a kept
session, not an outage: an outage is minutes long and the outbox has minutes. A
transport that retried for a minute would hold a Nest request open for a minute
and would still not be an outbox, because it dies with the process.

**The new information crosses the seam as a fifth outcome, not as a flag.**
`PushOutcome` gains `rejected` — APNs refused the request itself and will refuse
it identically — disjoint from `failed`, which now means exactly "transient".
`PushDelivery` gains the matching counter, so the five buckets partition the
registrations and `sent + dead + rejected + failed + unconfigured` equals how many
tokens were tried. A boolean flag beside `failed` would have left two readings of
one number, which is the shape of the defect being fixed.

## 3. The classification, from Apple's own table

Read from *Handling notification responses from APNs*, not from memory. The axis
is the **status**, with the reason as a refinement — a reason allowlist goes stale
the day Apple adds a code, and the failure mode of a stale allowlist here is
treating a new permanent error as transient forever.

| Status | Class | Why |
|---|---|---|
| none (transport threw, timed out, reset, GOAWAY) | **transient** | no answer was received; nothing was learned about the request |
| `5xx` — `InternalServerError`, `ServiceUnavailable`, `Shutdown` | **transient** | APNs says it, not the request |
| `429` — `TooManyRequests`, `TooManyProviderTokenUpdates` | **throttled** | retryable, but *not* faster. See below |
| `4xx` — `BadCollapseId`, `BadTopic`, `PayloadTooLarge`, `InvalidProviderToken`, `MethodNotAllowed`, … | **permanent** | the request is wrong; an identical one is wrong identically |

`410`/`BadDeviceToken`/`Unregistered`/`ExpiredToken`/`DeviceTokenNotForTopic` are
not in this table: they are already `dead`, which prunes the registration, and
that classification is `DOS-push-transport`'s A1 and is untouched.

**`throttled` is its own class and the reason is the whole point.** `429` is APNs
saying "you are sending to this token too fast". Retrying it 200 ms later is
answering that by sending faster. So it is reported as `failed` — the outbox may
try it in a minute, which is the right scale for a throttle — and the transport's
fast loop does not touch it. Two classes would have forced a choice between
retrying a throttle immediately and treating it as permanent, and both are wrong.

**`ExpiredProviderToken` keeps its existing special case.** `DOS-push-transport`
already re-mints the JWT and goes once more; that retry is not a retry of the
delivery and does not consume the transient budget. It is checked before the
outcome, because 403 now classifies as permanent and would otherwise return
before the re-mint it deserves.

### The bound, arithmetically

`TRANSIENT_MAX_ATTEMPTS = 3`, backoff `200 ms` then `400 ms` with **full jitter**
(uniform in `[0, delay)`, so a fleet of Macs that all failed at the same instant
does not retry at the same instant), and `TRANSIENT_RETRY_DEADLINE_MS = 15_000`
measured from the first attempt — no further attempt *starts* past it. Since one
attempt's own timeout is `REQUEST_TIMEOUT_MS = 10_000`, a timeout may be retried
once and never twice, and the worst case for one token is bounded at roughly 25 s
rather than at 3 × 10 s + backoff. `fanOut` is serial over registrations, so
without the deadline a four-device fleet against a black-holing APNs would hold
one request for two minutes.

The policy is a **pure exported function** — `nextTransientRetry` — for the same
reason `classify` and `decideNoticeOutcome` are: a bound asserted through a socket
is a bound tested at one remove from itself. The client is the loop around it.

## 4. What a collapse id is for, decided

`DOS-push-transport` §9.4 left this as a product judgement: *"whether progress
should collapse per-run or per-phase"*. The judgement, and the rule it follows
from:

**A Live Activity collapses per RUN.** The Activity is one surface showing one
run's current state, and every update replaces that surface wholesale. Any two
updates for one run are redundant by construction, so per-phase would deliver
several pushes where only the last is visible. The `end` sharing the id is
correct and is not two events collapsing into one: APNs keeps the newest, the end
is last, and the intermediate progress it replaces is worthless — which is the
same argument `ACTIVITY_UPDATE_EXPIRY_SECONDS` already makes.

**An alert collapses per RUN and KIND.** `question`, `landed`, `failed` and
`stalled` are four distinct things a person is told, and a person told their run
landed has not been told the question it asked first. A budget notice collapses
per provider and kind for the same reason.

Both were already true in code. What was not true is the bound, and the bound is
what turns the rule into a wire fact: **every collapse id is built by one function
that guarantees ≤ 64 bytes.** Over the limit it keeps the leading 55 bytes and
appends a hash of the whole, so a shortened id is still distinct from every other
shortened id — truncation alone would collapse two runs whose ids share a prefix
into one notification, which is the exact failure the rule forbids, arrived at
from the other direction.

`ApnsClient` also refuses an over-long id locally rather than sending a request
APNs will refuse. That mirrors the token guard already there and its stated
reason: *a guard written only at the edge is a guard one new call site away from
being absent.*

## 5. Scope

**In.** `packages/contract/src/push.ts` — the `rejected` outcome and its counter,
the `rejected` death reason and the `decideNoticeOutcome` rule, `apnsCollapseId`
and its byte bound. `apps/api/src/push/` — the retry class, the bounded transient
loop, the collapse-id call sites, and the log lines that name the new bucket.

**Out.** A durable outbox for budget notices and Live Activity updates (§8.1) —
that is a second copy of `DOS-notice-durability` and belongs to it. Leader
election for the drain (its §8.2). Anything under `packages/mcp`. Any UI: this
feature draws no surface, so there is no mock to build against and none is
invented.

## 6. Acceptance criteria

- **A1** A permanent APNs rejection is reported as `rejected`, never as `failed`,
  and is not retried by the transport.
- **A2** A transient failure is retried, at most twice more, with growing jittered
  backoff, and stops at the attempt bound or the wall-clock deadline, whichever
  comes first.
- **A3** A `429` is not retried by the transport and is still retryable by the
  outbox.
- **A4** A notice whose every failure is permanent or dead is buried immediately
  with reason `rejected`, rather than retried five times over fifteen minutes.
- **A5** A notice with any transient failure left still retries exactly as
  `DOS-notice-durability` specified — its four death reasons and its backoff are
  unchanged.
- **A6** A dead token is still pruned and never retried (`DOS-push-transport` A1,
  preserved).
- **A7** Every collapse id sent to APNs is at most 64 bytes, and two distinct
  events never produce the same id — including when both were shortened.
- **A8** Nothing on any of these paths can fail a run (`DOS-push-transport` A8,
  preserved).

## 7. Slices

| Slice | What lands |
|---|---|
| 1 | `rejected` as a fifth outcome and a fifth counter, in the contract |
| 2 | `apnsCollapseId`, bounded at 64 bytes, in the contract |
| 3 | `decideNoticeOutcome` buries a notice nothing can save |
| 4 | `apnsRetryClass` + `nextTransientRetry` + the loop in `ApnsClient` |
| 5 | The call sites: collapse ids built once, `rejected` read everywhere |

## 8. Deferred children

1. **Budget notices and Live Activity updates still have no outbox.** They get the
   transport's three attempts and no more, so an APNs outage lasting minutes loses
   them. Extending `DOS-notice-durability`'s outbox to a second notice shape is
   that item's work, not a second queue built here; the transport retry is what
   makes the gap a minute wide instead of instant.
2. **`rejected` is logged, and nobody is told.** Same shape as
   `DOS-notice-durability` §8.1 — a notice that will never arrive is recorded with
   its reason and no product surface reads it. Whether an app launch should
   surface what was missed is one product judgement covering both.
3. **A shortened collapse id is not reversible.** Nothing reads a collapse id back
   today, so the hash is write-only; if a future feature needs to map an id to its
   run, it needs a real key rather than a shortening.

## 9. Decisions log

- **D1** — the transport owns "can this improve", the outbox owns "how long"; one
  policy, two scales, no second queue. §2.
- **D2** — `rejected` is a fifth outcome disjoint from `failed`, not a flag beside
  it, so the buckets partition. §2.
- **D3** — classify on status, refine by reason; unknown 4xx is permanent and an
  answer never received is transient. §3.
- **D4** — `429` is `throttled`: reported as `failed` for the outbox, excluded
  from the fast loop. §3.
- **D5** — the transient loop is bounded by attempts **and** a wall-clock deadline,
  because `fanOut` is serial and one timeout is already 10 s. §3.
- **D6** — a Live Activity collapses per run; an alert per run and kind. §4.
- **D7** — an over-long collapse id is truncated **and hashed**, never truncated
  alone. §4.

---

## 10. Delivered

Six commits, each committed as it went green, on `feature/DOS-apns-resilience`.

| Slice | What landed |
|---|---|
| 1 | `rejected` as a fifth `PushOutcome` and a fifth `PushDelivery` counter |
| 2 | `apnsCollapseId`, bounded at 64 bytes by truncate-and-hash |
| 3 | `decideNoticeOutcome` buries a notice nothing can save |
| 4 | `apnsRetryClass`, `nextTransientRetry`, and the bounded loop in `ApnsClient` |
| 5 | The call sites: collapse ids built once, `rejected` read and never pruned |
| 6 | A4 asserted across the seam, in `DurableRunNotifier.settle` |

### What the build found that the spec did not predict

**The collapse-id bug and the retry bug are the same bug.** The spec argued them
as two pieces because the brief names two. They meet: a 64-character run id
produces a 73-byte `apns-collapse-id`, APNs answers `400 BadCollapseId`, and
before slice 1 that permanent rejection was a plain `failed` — so the outbox
spent five attempts across fifteen minutes rediscovering it. Neither half fixes
it alone. The bound stops it being sent; the classification stops it being
retried.

**A fourth way the gates lie, beyond the three ORCHESTRATOR.md records.**
`pnpm gate` is `turbo run lint typecheck build` — **it runs no tests at all.**
`--force` and a `Cached: 0 cached` line prove only that lint, typecheck and build
were genuinely executed. The test-inclusive form is `pnpm gate:all`'s inner
command, `pnpm exec turbo run lint typecheck build test --force`, which is what
`DOS-push-transport` reported against and what this item verified with.

**And a fifth, which is a flake rather than a design.** On one forced run
`api:test` reported `211 skipped, 675 passed` and the gate still exited 0: the
suite probes Mongo with a 2-second server-selection timeout, and under five
parallel turbo test tasks that probe timed out against a Mongo that was in fact
running. A green gate can therefore mean the durable adapter was never exercised.
The suite says so in its own output — `[mongo] NOT reachable … SKIPPING` — so the
line to grep is that one, not the task count.

**`NOTICE_DEATH_REASONS` had one honest reader and one copy.** `run.schemas.ts`
enumerates the Mongoose field from the contract's tuple, so the new reason needed
no migration. `run-notice.store.contract.ts` had hand-written the same four
strings, so its "never claims a buried notice" sweep would have silently stopped
covering the fifth. It now derives from the tuple.

## 11. Verified, and how

- `pnpm exec turbo run lint typecheck build test --force` — **24/24 successful,
  `Cached: 0 cached, 24 total`, exit 0**, no `FULL TURBO` line. Re-run with the
  real exit code captured directly rather than after a pipe, because in zsh the
  array is `pipestatus` and `$?` after a pipeline is `tail`'s.
- `api` — **886 passed, 886 total, 0 skipped**, with
  `[mongo] reachable … the Mongo store and restart suites will run`, so the
  amended store-contract sweep ran against **both** adapters rather than the
  memory one alone.
- `@dossier/contract` — 16 files, 615 tests.
- `apns.client.spec.ts` — 67 tests, driven against a real `node:http2` server:
  `[503, 200]` sends twice and reports `sent`; six 503s send exactly
  `TRANSIENT_MAX_ATTEMPTS`; `429`, `410` and each permanent rejection send once;
  the re-mint plus two 503s still reaches a 200 in four requests.
- `packages/mcp` — **0 diff lines**, verified with `git diff --numstat`.
- `pnpm-lock.yaml` — untouched; `pnpm install --frozen-lockfile` in the fresh
  worktree left it unmodified.
- No file under `apps/ios`, `apps/macos`, `packages/dossier-kit` or `design/` is
  touched, so the Swift and iOS gates cover nothing this branch changed. This is
  a claim about the diff, checked with `--name-only`, not an assumption.
- `external-model-clis: off` — codex: opted out. Every review pass ran in-family.

## 12. Not verified, and stated

- **That a real APNs behaves as its documentation says.** Every status in
  `apnsRetryClass` is read from Apple's *Handling notification responses from
  APNs* table and exercised against a local stub that returns those statuses on
  demand. Whether Apple's servers actually answer a 73-byte collapse id with
  `BadCollapseId`, or a real outage with 503 rather than a reset, needs the Team
  ID and provisioned App ID `DOS-push-transport` §8 already recorded as missing.
- **`TRANSIENT_RETRY_DEADLINE_MS` end-to-end.** The deadline is asserted as
  arithmetic in `nextTransientRetry`, which is where the decision lives, but no
  test holds a socket open for fifteen seconds to watch the client honour it. The
  loop reads the same function the tests do; what is unproven is the wiring, not
  the bound.
- **The shortened-id hash at scale.** FNV-1a over 32 bits is checked for
  determinism and for keeping specific colliding-prefix cases distinct. It is not
  a cryptographic hash and no collision search was run; nothing reads a collapse
  id back, so a collision would merge two notifications rather than leak
  anything (§8.3).
- **Whether one retry is enough for the paths with no outbox.** A budget notice
  and a Live Activity update now survive a blip and still lose an outage, which
  is §8.1 and is deliberately not fixed here.
