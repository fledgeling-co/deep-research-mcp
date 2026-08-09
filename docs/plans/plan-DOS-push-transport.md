# plan-DOS-push-transport

Spec: `../specs/spec-DOS-push-transport.md`. Eight slices, bottom-up: the
vocabulary and its cross-language pin first, then the transport, then the
registry, then the fan-out, then the two call sites, then the phone.

Each slice is committed as it goes green.

---

## Slice 1 — `@dossier/contract`: the push vocabulary and the fixture

`packages/contract/src/push.ts`, `push.fixtures.json`, `push.test.ts`, exported
from `index.ts` (append-only — a sibling owns that file too).

- `PUSH_TOKEN_KINDS = ['alert', 'liveActivityStart', 'liveActivityUpdate']`.
- `pushTokenSchema` — lowercase hex, 64–256 chars. Hex because the token is
  interpolated into an APNs URL path; a `.min()`-only string there is a
  request-splitting surface (spec §7).
- `registerPushTokenSchema` / `revokePushTokenSchema`.
- `apnsPushTypeFor(kind)` → `'alert' | 'liveactivity'`.
- `apnsTopicFor(bundleId, kind)` → `bundleId`, or `${bundleId}.push-type.liveactivity`.
- `apnsPriorityFor(kind, event)` — 10 for an alert and for an ending, 5 for a
  progress update, so a phone is not woken at full priority sixty times a run.
- `APPLE_REFERENCE_EPOCH_SECONDS = 978_307_200`, `toAppleReferenceSeconds()`.
- `liveActivityContentState(input)` → the exact object ActivityKit decodes into
  `DossierActivityState`: every field of that struct, `startedAt` in
  Apple-reference seconds, `costLine`/`terminalNote` nullable.
- `liveActivityPayload({ state, event, dismissalAt })` → the full `aps` body,
  including `event: 'update' | 'end'`, `timestamp` (Unix seconds — APNs' own
  staleness field, which is NOT the Apple-reference one, and getting those two
  the same way round is the point of having them both in one function),
  `stale-date`, and `dismissal-date` on an end.
- `pushDeliverySchema` — `{ sent, dead, failed, unconfigured }` counts plus
  `unaddressable: boolean`.
- `alertPayload({ title, body, data })`.

**Fixture** pins one content state, one full update payload and one end payload
byte-for-byte. Asserted here; decoded in Swift in slice 2.

Gate: `pnpm --filter @dossier/contract test`.

## Slice 2 — `packages/dossier-kit`: the decode pin

`Tests/DossierKitTests/LiveActivityWireTests.swift`, following
`BudgetTests.swift`'s repo-root fixture walk.

Decodes `push.fixtures.json`'s `contentState` with a **plain `JSONDecoder()`** —
the decoder ActivityKit uses — into `DossierActivityState`, and asserts every
field including that `startedAt` round-trips to the intended instant. Also
asserts the reverse: `JSONEncoder()` on that struct produces the same keys, so a
field added on the Swift side without a server counterpart fails here rather than
on a phone.

Gate: `pnpm kit:test`, grepping `Executed [0-9]+ tests`.

## Slice 3 — `apps/api`: the APNs client

`src/push/apns.client.ts`, `apns.client.spec.ts`.

- Config from env: `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_B64`,
  `APNS_BUNDLE_ID`, `APNS_ENVIRONMENT`, plus `APNS_HOST` for the test stub.
  Missing any → `unconfigured`, stated and logged once at warn.
- **ES256 with `node:crypto`, no new dependency.** `crypto.sign('sha256', data,
  { key, dsaEncoding: 'ieee-p1363' })` produces the raw R‖S a JOSE ES256
  signature requires; the DER form Node returns by default is what a hand-rolled
  signer gets wrong, and APNs answers it with `InvalidProviderToken`. Avoiding
  `jose` also avoids touching `pnpm-lock.yaml`, which ORCHESTRATOR.md names as
  the fleet's conflict surface.
- JWT cached 50 minutes (APNs rejects >1 mint/minute with
  `TooManyProviderTokenUpdates`, and rejects a token older than an hour).
- One HTTP/2 session, kept and re-established when it closes. A session per push
  is a TLS handshake per notification.
- Reason-code classification, which is the whole of A1:
  | Response | Outcome |
  |---|---|
  | 200 | `sent` |
  | 410, or `Unregistered` / `BadDeviceToken` | `dead` — prune |
  | `ExpiredProviderToken` | re-mint once, retry once, then `failed` |
  | `TooManyProviderTokenUpdates` | `failed`, keep the cached JWT |
  | anything else | `failed` with the reason verbatim |
- Tests run against a **real `node:http2` server** rather than a mocked module:
  the thing under test is header framing and status handling, and a mock asserts
  the call was shaped a certain way rather than that the outcome was right — the
  same reasoning `pairing/ports.ts` gives for its in-memory stores.

## Slice 4 — `apps/api`: the device token registry

- `DeviceDoc` gains `pushTokens: DevicePushToken[]`
  (`{ kind, token, runId, environment, registeredAt }`), capped at
  `MAX_TOKENS_PER_DEVICE`, oldest evicted.
- `DeviceStore` gains `registerPushToken`, `revokePushToken`,
  `pruneDeadToken(token)`, `listPushTokens(fleetId, filter)`.
- `MemoryDeviceStore` and `MongoDeviceStore` both implement them; the Mongo
  schema gains the sub-document.
- `POST /v1/devices/me/push-token` and `DELETE /v1/devices/me/push-token` on
  `DevicesController` — self-only from the credential, never an id from the body,
  throttled, returning a count and never the token.

## Slice 5 — `apps/api`: the fan-out

`src/push/push.service.ts`, `src/push/apns.run-notifier.ts`,
`src/push/push.module.ts`.

- `PushService.alertDevices({ fleetId, deviceIds, ... })` — one alert per `alert`
  token on those devices; dead tokens pruned as they are found.
- `PushService.updateLiveActivity({ fleetId, runId, state, event })` — one
  `liveactivity` push per `liveActivityUpdate` token for that run.
- `ApnsRunNotifier implements RunNotifier`, bound to `RUN_NOTIFIER` in
  `persistence.module.ts` (one line changed; `RecordingRunNotifier` stays and is
  still what the unit suites construct directly).
- Budget notices: `PushBudgetNotifier` wraps the existing `HttpBudgetNotifier` —
  push to the fleet's devices, then the web hop for email — and reports
  `unaddressable` only when both reached nobody. A2.

## Slice 6 — `apps/api`: the progress trigger

`POST /v1/runs/:id/progress` (spec §6), `ProgressDto`, `RunsService.progress()`
deriving state through the contract's `decideRunState` — no new opinion about run
state. On a terminal state it sends `event: end` with the dismissal delay
`ActivityLifecycle` already specifies. A4, A5.

## Slice 7 — `apps/web`: retire the duplicate

Delete `lib/push.ts` and `app/api/me/push-token/route.ts`. `deliverBudgetNotice`
becomes email-only; `DeliveryResult` loses `pushed`; the internal route's
response and the API's reading of it move together. Spec §2, D1.

## Slice 8 — `apps/ios`: registration and push-driven Live Activities

- `ApnsPushRegistrar: PushRegistrar` — `UNUserNotificationCenter` authorization,
  `registerForRemoteNotifications()`, the delegate's token hex-encoded and posted
  to `POST /v1/devices/me/push-token`. `UnregisteredPush` stays as the fallback
  for a phone that denied permission, with its reason rewritten from "not built"
  to what is actually true.
- `LiveActivityDriver` requests `pushType: .token`, observes
  `activity.pushTokenUpdates` and `Activity<…>.pushToStartTokenUpdates`, and
  registers each against the device. The `pushType: nil` comment
  `DOS-widgets` left is replaced by the thing it was waiting for.
- `PushQuestions: QuestionSource` — a `question` remote notification refreshes;
  `PolledQuestions` remains as the floor.
- `Signing/Dossier.entitlements` written with `aps-environment`, referenced
  through one build setting that is **off by default** so the unsigned simulator
  gate stays green (spec §8, D5).

Gate: `pnpm ios:gate`.

## Gate plan

`pnpm exec turbo run lint typecheck build test --force` (never cached),
`pnpm kit:test`, `pnpm ios:gate`, `pnpm macos:gate`, and `git diff --stat` over
`packages/mcp` proving 0 lines.
