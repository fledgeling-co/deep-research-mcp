# plan-DOS-pairing — implementation plan

**Spec:** `docs/specs/spec-DOS-pairing.md` · **Tier:** Large · **Branch:**
`feature/DOS-pairing` off `ai/monorepo-and-design-contract`

Built bottom-up so each slice is independently green and independently
committable: contract → api → web → swift. An outage costs the current slice,
never the run.

---

## Slice 1 — `packages/contract` (new pnpm workspace package)

The one place the wire shape and the domain rules live. CP §6.10 prefers a
shared package over twin parity tests; Wave 1 is when it is cheapest.

```
packages/contract/
  package.json          @dossier/contract, type:module, vitest
  tsconfig.json         extends ../../tsconfig.base.json
  src/pairing-code.ts   alphabet, generate, normalise, format, validate
  src/policy.ts         TTL / attempts / lockout / heartbeat constants + pure predicates
  src/device.ts         DeviceKind, capabilities, DeviceRecord + FleetEntry DTOs (Zod)
  src/dispatch.ts       DispatchDecision union + the pure guard
  src/index.ts          barrel
  src/*.test.ts         vitest, co-located (BP §15: tests are part of the feature)
```

Rules that must be pure and shared, because both the API and the Mac enforce
them and a divergence is a security hole:

- `PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRTVWXY'` (28 symbols), length 9.
- `generatePairingCode(rand)` — rejection-sampled, no modulo bias; the RNG is
  injected so tests are deterministic and production passes `crypto.randomInt`.
- `normalisePairingCode` — upper-case, strip everything outside the alphabet.
  `k7m 4qp-92x` → `K7M4QP92X`.
- `formatPairingCode` — groups in threes with ` · ` for display (DESIGN.md §3).
- Policy: `CODE_TTL_MS = 5 * 60_000`, `MAX_REDEEM_ATTEMPTS = 5`,
  `LOCKOUT_MS = 15 * 60_000`, `HEARTBEAT_INTERVAL_MS = 15_000`,
  `REACHABLE_WINDOW_MS = 45_000`.
- `isReachable(lastSeenAt, now)`, `codeState(issuedAt, now, consumed)` →
  `'live' | 'expired' | 'spent'`.
- `decideDispatch({ target, fleet, now })` → discriminated union
  `{ ok: true, target } | { ok: false, reason, target, lastHeartbeatAt, attemptedAt, charged: false, alternatives }`.
  Every consumer switches with an exhaustiveness `default` (CP §1).
- Every string field carries an explicit `.max()` (CP §1); device names cap at
  60 characters and are trimmed.

Wire the package into `pnpm-workspace.yaml`? Not needed — `packages/*` already
globs it. `apps/api` and `apps/web` add `"@dossier/contract": "workspace:*"`.

**Gate:** `pnpm --filter @dossier/contract test` + the root `pnpm gate`.

## Slice 2 — `apps/api` pairing + devices

Two Nest feature modules, each in its own directory, each exported properly
(CP §2). `app.module.ts` gains two imports — the only shared-file edit.

```
apps/api/src/pairing/
  pairing.module.ts  pairing.service.ts  pairing.controller.ts
  dto/*.dto.ts       class-validator DTOs (the global ValidationPipe only
                     enforces class-based DTOs — CP §2)
apps/api/src/devices/
  devices.module.ts  devices.service.ts  devices.controller.ts  dto/
apps/api/src/persistence/
  schemas.ts         Mongoose schemas mirroring the contract types
  mongo.module.ts    MongooseModule.forRootAsync from ConfigService
  redis.module.ts    ioredis provider + OnModuleDestroy quit
apps/api/src/auth/
  device-credential.guard.ts   resolves a device from its bearer credential
```

Endpoints:

| Method | Path | Notes |
|---|---|---|
| `POST` | `/v1/pairing/codes` | Issue. Requires an existing device credential **or** bootstraps a new fleet (the first Mac). Caps live codes per issuer. |
| `GET` | `/v1/pairing/codes/:id` | The issuer polls its own code's state (live / expired / spent) for the countdown and the spent frame. |
| `POST` | `/v1/pairing/redeem` | Redeem. Per-redeemer attempt counter + lockout in Redis, incremented **unconditionally** before the branch so timing and status do not leak whether a code exists (CP §6.1). |
| `GET` | `/v1/fleet` | Devices + the derived cloud entry. Unreachable devices included. |
| `PATCH` | `/v1/devices/:id` | Rename. `.strict()` body; ownership scoped into the query filter. |
| `DELETE` | `/v1/devices/:id` | Unpair; revokes the credential. |
| `POST` | `/v1/devices/:id/heartbeat` | Bumps `lastSeenAt` and `runningCount`. |
| `POST` | `/v1/dispatch/preflight` | The §3.5 guard. Returns the decision, never a bare boolean. |

Correctness rules this slice must honour, each from a named source:

- Redemption is **atomic**: `findOneAndUpdate({ _id, consumedAt: null }, { $set: { consumedAt } })`
  — never `findOne` then `update` (CP §6.3). Two phones racing one code: one
  wins, one gets `spent`.
- Attempt counter sets its TTL in the **same** operation, or re-asserts EXPIRE
  when `ttl < 0` — an `INCR` then `EXPIRE` pair strands a TTL-less key and
  locks a device out for ever (CP §6.11).
- The code is stored as an **HMAC**, looked up by a separate opaque code id, and
  compared with `timingSafeEqual` (CP §4 A02).
- Device credentials are `randomBytes(32)`, stored hashed, compared
  constant-time.
- Every device query filters on `fleetId` (CP §4 A01) through **one** loader,
  not re-queried inline per handler.
- Rate-limit every mutating route by device id, not only auth (CP §6.11).
- No raw Mongo doc leaves a controller; each returns a contract DTO with an
  explicit return type (CP §1).

**Tests** (`@swc/jest`, already configured): the pure policy edges through the
service — expiry, spent, wrong code, attempt exhaustion, lockout window, the
rename-propagation read, the unreachable-kept listing, and the dispatch guard's
refusal shape. Mongoose and Redis are injected, so the service tests use
in-memory fakes rather than mocking the module.

**Gate:** `pnpm --filter api test typecheck lint build`.

## Slice 3 — `apps/web` `/devices` and `/devices/pair`

Built to `dossier-pairing-mock.html` frame by frame.

```
apps/web/app/devices/page.tsx          server component, reads the fleet
apps/web/app/devices/devices-client.tsx 'use client' — rename, unpair, countdown
apps/web/app/devices/pair/page.tsx     the pairing panel alone
apps/web/app/devices/devices.module.css tokens only, no literal hexes
apps/web/app/api/devices/route.ts      BFF: GET fleet
apps/web/app/api/devices/[id]/route.ts BFF: PATCH rename, DELETE unpair
apps/web/app/api/pairing/codes/route.ts BFF: POST issue, GET state
apps/web/lib/fleet.ts                  server-only client for apps/api
```

The browser never calls `apps/api` directly — every call goes through a route
handler that attaches the credential server-side (BP §24, the BFF rule). Each
handler: session first, Zod second, `Promise<NextResponse>` with an explicit
return type, `.strict()` bodies (BP §10).

`packages/design-tokens` is filled from DESIGN.md §2–§4 first, because these
pages cannot be built to the contract without it: `src/tokens.mjs` becomes the
light + dark palettes and `build.mjs` emits flat custom properties plus a
`[data-theme="dark"]` block. `tokens.css` stays generated and the existing
`--check` drift gate keeps a hand-edit from surviving (BP §22).

States the pages must carry, all mocked: populated fleet, unreachable row,
phone row, running row (pulsing dot), empty fleet, live code with countdown,
spent code, loading, and an error boundary.

**Gate:** `pnpm --filter web typecheck lint build`, then the acceptance suite.

## Slice 4 — `packages/dossier-kit` (Swift)

A platform-neutral SPM library, macOS 14 + iOS 17, holding the identical rules
so the Mac enforces what the API enforces.

```
packages/dossier-kit/
  Package.swift
  Sources/DossierKit/PairingCode.swift     alphabet, generate, normalise, format
  Sources/DossierKit/PairingPolicy.swift   the same constants + predicates
  Sources/DossierKit/Fleet.swift           Device, DeviceKind, FleetEntry, Codable
  Sources/DossierKit/DispatchGuard.swift   the same decision union
  Sources/DossierKit/LanPairingHost.swift  the LAN redemption handler — pure
                                           request→response, no sockets
  Tests/DossierKitTests/*.swift            XCTest
```

`LanPairingHost` is the answer to A5 that is actually testable: it takes a
decoded redeem request and the host's own state and returns the same decision
the API would, so the free path and the cloud path cannot drift. The
`NWListener`/`NWBrowser` adapter that carries bytes to it is a deferred child.

Placed at `packages/` rather than inside `apps/macos` deliberately: both the Mac
and the phone need it, `apps/macos/Package.swift` is `DOS-macos-shell`'s file,
and a Swift directory with no `package.json` is invisible to pnpm.

**Gate:** `swift test --package-path packages/dossier-kit`.

## Slice 5 — acceptance

- **Web:** Playwright specs in the existing `apps/web/e2e` harness, one per
  acceptance criterion that has a web surface (A1 expiry-with-reason, A2 rename
  read-back, A3 unreachable kept and dimmed, plus the empty state and the
  design rules — one red fill, no progress bar, cost shown as a band).
- **Native:** XCTest, per the fleet's substitution for Playwright on native.
- Both gates run for real and their output goes in the report.

## Order, and what each commit contains

1. contract + its tests
2. design tokens from DESIGN.md
3. api persistence + pairing service + tests
4. api devices + dispatch guard + tests
5. web BFF + pages
6. dossier-kit + XCTest
7. acceptance specs
8. gate evidence, spec status

## Risks

- **`packages/design-tokens` and `apps/web/app/globals.css` may collide with
  `DOS-reports`**, which is in flight and also needs the palette. The merge is
  mechanical (both derive from the same DESIGN.md block) but it is a real merge
  point and the report will name it.
- **`apps/api/src/app.module.ts`** gains two imports; `DOS-reports` may add its
  own. One-line conflict.
- Nothing else this item touches is shared. `apps/macos/Sources/AppMain`,
  `Package.swift` and `project.yml` are untouched by design.
