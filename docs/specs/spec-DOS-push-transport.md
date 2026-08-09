# spec-DOS-push-transport — the wire under every notification

**Id:** DOS-push-transport · **Surface:** api · ios · macos · **Pri:** P1
**Status:** In Review · **Brief:** `../features-to-triage/DOS-push-transport.md`
**Deferred by:** DOS-widgets, DOS-run-lifecycle, DOS-keys-budgets

---

## 1. The problem, stated as it actually is

Three merged items each stopped at the same line and named the same missing
thing. Read together they describe one gap precisely:

- `DOS-widgets` built `ActivityLifecycle` — a pure decision about when a Live
  Activity starts, updates and ends — and then started it with `pushType: nil`,
  with a comment saying remote updates are a deferred child. Its reason is the
  whole feature: **the common case is a phone dispatching to a Mac, so the phone
  is not the writer.** A Live Activity is updated by someone sending it an
  update; if the phone is not the one doing the work, nothing local can send one.
- `DOS-run-lifecycle` built `RunNotifier` — a port with exactly the right shape,
  `notify({ fleetId, deviceIds, title, body, runId, kind })` — and bound it to
  `RecordingRunNotifier`, which appends to an array.
- `DOS-keys-budgets` decided a notice is owed and posted it to `apps/web`, which
  resolves recipients through claimed reports and returns `unaddressable: true`
  when there are none. That honesty is correct and it is also a feature that
  does not work.

So the decisions all exist and none of them reach a device. This feature is the
transport, and only the transport.

## 2. The load-bearing decision: the registry is keyed on the DEVICE

`apps/web` already has an APNs sender (`lib/push.ts`) and a token registry
(`UserModel.pushTokens`, filled by `POST /api/me/push-token`). The obvious move
is to reuse them. That is the wrong move, for two independent reasons, and the
second one is fatal.

**The registry is keyed on an account, and accounts are an upgrade.** APPS-00 is
explicit — "the DB holds every generated report against a unique id that the apps
pair against, with no account required. Accounts are an upgrade, not a
precondition." The free tier is a phone paired to a Mac with no account at all.
An account-keyed token registry structurally cannot address the product's most
common user, and that is exactly why `deliverBudgetNotice` reports
`unaddressable` — not a missing link but the wrong key.

**`POST /api/me/push-token` has no caller.** Grepped across `apps/` and
`packages/`: nothing posts to it. iOS talks to `apps/api` with a device
credential (`DossierAPI`, `DeviceCredentialStore`) and has no web session to
present. The web push arm has always delivered to an empty set.

**And a serverless function is the wrong host for an APNs provider.** APNs limits
provider-token updates to one per minute per key and answers a faster mint with
`TooManyProviderTokenUpdates`. `apps/web/lib/push.ts` caches its JWT in a module
variable, which is correct in a persistent process and close to meaningless in a
Next.js route handler: every cold invocation mints a fresh JWT and opens a fresh
HTTP/2 connection. `apps/api` is a long-lived Nest process that already holds a
Redis connection and a Mongo pool.

**Decision D1.** The device push-token registry and the APNs client live in
`apps/api`, and the token is a field on the device record the fleet already has.
`apps/web`'s duplicate sender and its uncalled registration route are deleted,
and `deliverBudgetNotice` becomes what it is actually good at: email to accounts.
Push follows devices, email follows accounts, and there is one sender for each.

This is the *opposite* of what `budget.notifier.ts`'s own comment predicted
("re-implementing push here would need a second copy of the token registry —
which is the shape that goes stale"). That comment was right about the hazard and
wrong about which copy was the spare. There is one registry after this change,
where there were two before; the one that is deleted is the one nobody filled.

**Decision D2.** The push token is a field on `DeviceDoc`, not its own
collection. A push token *is* an attribute of a paired device: unpairing must
revoke it, and a separate collection is a second lifecycle to keep in step. Since
`remove()` already deletes the document, revocation on unpair is free rather than
remembered.

## 3. The wire shape that will silently break, and the fixture that pins it

A Live Activity push carries `aps.content-state`, which ActivityKit decodes into
`ContentState` — here `DossierKit.DossierActivityState` — with a plain
`JSONDecoder`. Nothing on either side type-checks the other, and the failure mode
is a push that APNs accepts with a 200 and the phone silently drops.

The trap is `startedAt: Date`. Swift's **default** `JSONDecoder` date strategy is
`.deferredToDate`, which decodes a `Date` from a bare `Double` measured in
seconds since **2001-01-01** — Apple's reference date, not the Unix epoch. A
server that sends Unix seconds is off by 978,307,200 seconds, and the Activity
renders a run that started in 1970 rather than failing.

**Decision D3.** `@dossier/contract` owns the encoder
(`liveActivityContentState`), `APPLE_REFERENCE_EPOCH_SECONDS = 978_307_200` is a
named constant rather than an inline number, and the encoded payload is pinned by
`packages/contract/src/push.fixtures.json` — asserted by the TypeScript suite
that produces it *and decoded by an XCTest in `packages/dossier-kit` using a
plain `JSONDecoder()`*, which is the decoder ActivityKit will use. Both sides
read the same file, following the pattern `budget.fixtures.json` and
`entitlement.fixtures.json` already set. A field renamed on either side fails the
other side's suite.

## 4. Scope

**In:**

1. `@dossier/contract` — the push vocabulary: token kinds, registration and
   revocation schemas, APNs topic/push-type derivation, the content-state
   encoder, the delivery-result shape, and the shared fixture.
2. `apps/api` — the APNs HTTP/2 client (ES256 `.p8`, cached JWT, reason-code
   classification, dead-token detection), the device token registry and its two
   routes, a `PushService` fan-out, `ApnsRunNotifier` bound to `RUN_NOTIFIER`,
   and budget notices delivered to devices.
3. `apps/api` — `POST /v1/runs/:id/progress`, the trigger a Live Activity update
   needs. See §6.
4. `apps/ios` — real `PushRegistrar`, remote-notification handling, ActivityKit
   `pushType: .token` with push-to-start and per-activity update tokens
   registered against the device.
5. `packages/dossier-kit` — the decode test that pins §3.

**Out, and why:**

- **The Mac calling `POST /v1/runs/:id/progress`.** `apps/macos` has no runs
  client at all today — only `SyncEngine`. The loop that would call it is the
  host process `DOS-run-host` was filed for ("something that calls `tick()` on a
  timer"). Building half a host loop inside a transport feature is how two items
  come to own one thing. Deferred child §9.1.
- **On-device verification.** See §8. The App Group is unprovisioned, the project
  builds unsigned, and `aps-environment` needs a Team ID.
- **Web push (VAPID) for browsers.** Nothing in the mocks draws a browser
  notification. Adding one is a design change first.
- **`packages/mcp`.** Off limits.

## 5. Acceptance criteria

| # | Criterion | How it is proved |
|---|---|---|
| A1 | A dead token is detected and pruned rather than retried for ever | APNs 410 / `Unregistered` / `BadDeviceToken` classifies as `dead`; the registry row is removed; a second send finds no token. Asserted against a stub APNs server. |
| A2 | A budget warning reaches the device rather than reporting `unaddressable` | A fleet with a paired phone and no account: the notifier delivers a push and the result is not `unaddressable`. `unaddressable` survives only when push AND email both reach nobody. |
| A3 | A clarifying question reaches the origin device, and answering it continues the run | `askQuestion` routes to `deliveredTo` (already built) and the notifier now sends an alert per device token; `answerQuestion` is unchanged and still continues the run. |
| A4 | A run dispatched from the phone to a Mac updates its Live Activity as the run progresses | `POST /v1/runs/:id/progress` produces a `liveactivity` push to that run's update tokens carrying the new content state. |
| A5 | The Live Activity ends, remotely, when the run settles | Stop and terminal progress send `event: end` with a `dismissal-date`, matching `ActivityLifecycle.dismissal(for:)`. |
| A6 | A payload the server produces decodes on the phone | The fixture in §3, decoded by `JSONDecoder()` in a Swift test. |
| A7 | An unconfigured transport says so and never fakes a delivery | No APNs env → `outcome: 'unconfigured'`, logged at warn, counted as zero. Never `sent`. |
| A8 | Nothing here can fail a run | Every notify path is voided with a logging catch, as `RunsService` already does. |

## 6. `POST /v1/runs/:id/progress` — why a transport feature adds a route

A1–A3 and A5 all have existing triggers: `start`, `askQuestion`, `cancel`. A4
does not. Without a progress trigger the Live Activity path is code with no
caller, which is the shape this whole feature exists to remove — three merged
items each stopped one seam short and the result was a product where nothing
arrived.

The route is the same shape and the same caller as `POST /v1/runs/:id/questions`,
which the executor already posts to: device-authenticated, fleet-scoped, taking
member states the contract already models (`MemberState`) and deriving the run
state through `decideRunState`, which `RunsService.withCurrentState` already
calls. It adds no new opinion about what a run state is.

## 7. Security

- **Both new routes are self-only**, matching `heartbeat`: a device may register
  a token only for itself. A phone registering a token against a Mac's id would
  redirect that Mac's notices.
- **The token is never echoed.** Registration returns a count, never the stored
  value; no read path returns a token, matching how `BudgetDoc` refuses to have a
  field a secret could occupy.
- **`APNS_PRIVATE_KEY_B64` is a signing key.** Read once at first use, never
  logged, never returned. A failure to parse it fails closed with a stated
  reason.
- **Registration is rate-limited** per device; it is a write a compromised client
  could otherwise use to grow a device document without bound. The token array is
  capped (`MAX_TOKENS_PER_DEVICE`), oldest evicted.
- **Every token is validated as lowercase hex** before it reaches a URL path.
  `/3/device/${token}` is path interpolation, and an unvalidated token is a
  request-splitting surface.

## 8. What cannot be verified here, stated plainly

**The App Group is unprovisioned and there is no Team ID.** `apps/ios/project.yml`
sets `CODE_SIGNING_ALLOWED: NO` and carries no entitlements file; the gate builds
and tests unsigned on the simulator. Push requires an `aps-environment`
entitlement, which requires a provisioned App ID, which requires a Team ID.

Therefore, on this branch:

- **Not verifiable:** that a real device receives a real push; that a Live
  Activity started on a phone updates from a real APNs delivery; that
  push-to-start works; that the App Group container is readable by the widget
  extension. All of it needs hardware and a signing team.
- **Verifiable, and verified:** the client's HTTP/2 framing, headers, JWT and
  reason-code handling against a stub APNs server that speaks real HTTP/2; the
  registry and its routes; the fan-out and dead-token pruning; the content-state
  bytes decoded by the same decoder ActivityKit uses; and that every line of the
  iOS code compiles and its tests pass under `pnpm ios:gate`.

The entitlements file is written and referenced through one build setting that is
**off by default**, so the unsigned gate stays green and the flip to a real team
is a single documented change rather than a rediscovery. Recorded as deferred
child §9.2 rather than silently left.

## 9. Deferred children

1. **The Mac calls `POST /v1/runs/:id/progress`.** Belongs to the host loop
   `DOS-run-host` owns. Until it lands, a run executing on a Mac updates the
   phone's Live Activity only at start, question, and stop.
2. **On-device push verification.** Needs a Team ID and provisioned App ID.
   Compilation is not a delivery, in the same way `DOS-widgets` recorded that
   compilation is not a render.
3. **Retry with backoff for transient APNs failures.** A `failed` outcome is
   currently logged and dropped. lifeline's measured finding — nearly every
   agent death was temporary — argues for a queue, but a durable one needs the
   persistence `DOS-run-persistence` owns, and an in-memory retry queue that dies
   with the process is worse than an honest zero.
4. **APNs `apns-collapse-id` tuning for high-frequency progress.** One collapse
   id per run is set; whether progress should collapse per-run or per-phase is a
   product judgement about how much a phone should buzz.

## 10. Decisions log

- **D1** — device-keyed registry in `apps/api`; `apps/web`'s sender and route
  deleted. §2.
- **D2** — token on `DeviceDoc`, not its own collection. §2.
- **D3** — content state encoded in the contract, pinned by a fixture both
  languages read; `Date` is Apple-reference seconds. §3.
- **D4** — `POST /v1/runs/:id/progress` is in scope; the Mac-side caller is not.
  §6.
- **D5** — the entitlements flip is written but off, so the gate stays green. §8.

---

## 11. Delivered

Eight slices, each committed as it went green, on `feature/DOS-push-transport`.

| Slice | What landed |
|---|---|
| 1 | `@dossier/contract` push vocabulary + `push.fixtures.json` |
| 2 | `packages/dossier-kit` decode pin, plain `JSONDecoder()` |
| 3 | `apps/api` APNs client, driven against a real `node:http2` server |
| 4 | Device-keyed token registry and the two self-only routes |
| 5 | `PushService` fan-out; `RUN_NOTIFIER` and `BUDGET_NOTIFIER` on a real wire |
| 6 | `POST /v1/runs/:id/progress`; the Live Activity port and its trigger |
| 7 | `apps/web`'s duplicate sender, route and user-model field deleted |
| 8 | iOS registration, `pushType: .token`, both token streams, the entitlement |

### What the build found that the spec did not predict

**A second port, not a wider one.** `RunNotifier` addresses devices and carries
two strings; a Live Activity is addressed to a RUN and carries a whole content
state. `RUN_ACTIVITY_NOTIFIER` is separate for that reason, filled by the same
class through `useExisting` — two `useClass` bindings would have built two
`PushService`s and therefore two HTTP/2 sessions to APNs.

**Two numbers were about to become four.** `ActivityLifecycle.settledLinger` and
`stallDeadline` were the phone's alone while the phone was the only thing that
ended an Activity. The server ends one now, so both are in the contract and
pinned in the fixture — two numbers for one behaviour is a run that lingers
fifteen minutes on one path and ActivityKit's four-hour default on the other,
which is the stuck-Activity failure with system approval.

**A terminal note is read, not just shown.** `DossierActivityState.dot` branches
on `terminalNote == "Report ready"` to pick the ok dot over the warn one, so the
four ending strings are a wire value. They are pinned against
`ActivityLifecycle.Settlement.headline` from both sides; a rewording on either
now fails the other's suite instead of producing a wrong-coloured dot.

**`revokePushToken` nearly shipped without a caller** — the same defect this
feature exists to fix, one layer down. `ApiActivityTokenSink` remembers which
update tokens it registered per run and hands them back when the Activity ends.

**The web user model's `pushTokens` field went too.** §2 named the sender and
the route; the field they existed to fill had no writer once they were gone, and
leaving it is the stale second copy D1 is about. Existing documents keep it
harmlessly — Mongoose ignores an undeclared field.

### Verified, and how

- `pnpm exec turbo run lint typecheck build test --force` — 20/20, uncached.
- `pnpm kit:test` — 268 XCTest cases (`Executed 268 tests`), grepped rather than
  read off swift-testing's green zero.
- `pnpm ios:gate` — build, widget-extension embedding, then 60 tests on an
  iPhone and 60 on an iPad simulator, exit 0.
- `pnpm mcp:gate` — untouched, 0 diff lines under `packages/mcp`.
- The entitlements flip, both ways, with `xcodebuild -showBuildSettings`: empty
  by default, resolving to `Signing/Dossier.entitlements` under the override.

### Not verified, and stated

Everything §8 said could not be: that a real device receives a real push, that a
Live Activity started on a phone updates from a real APNs delivery, that
push-to-start works, that the App Group container is readable by the widget
extension. All of it needs hardware and a Team ID. Additionally, the ActivityKit
call sites themselves (`Activity.request(pushType: .token)` and the two token
streams) compile and are unreachable from a test — ActivityKit has no simulator
seam. Compilation is not a delivery, in the same way `DOS-widgets` recorded that
compilation is not a render.

`LiveActivityDriver` still has no owner: it reads a `WidgetSnapshot` from an App
Group this phone does not have provisioned, and the loop that would drive it on
a timer belongs to `DOS-run-host` (§9.1). The driver, the token sink and the
server side are complete and wired to each other; what is missing is the thing
that calls `reconcile()`.
