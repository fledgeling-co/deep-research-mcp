# plan-DOS-mac-networking — the Mac performs what it records

**Spec:** `docs/specs/spec-DOS-mac-networking.md` · **Plan size:** Standard, lower end — six slices, Swift + one mock file
**Branch:** `feature/DOS-mac-networking` · **Worktree:** `.worktrees/DOS-mac-networking`
**Base:** `ai/monorepo-and-design-contract` @ `b087fe2`

---

## 1. Mechanical path check

Every path this plan names, verified before the status moved.

| Path | Expected | Actual |
|---|---|---|
| `…/Host/VaultTransport.swift` | absent | absent ✓ |
| `…/Host/VaultCoordinator.swift` | absent | absent ✓ |
| `…/Host/IntentRouter.swift` | present | present ✓ |
| `…/Host/RunHost.swift` | present | present ✓ |
| `…/Host/HostAssembly.swift` | present | present ✓ |
| `…/StatusProjection.swift` | present | present ✓ |
| `…/RunEngine.swift` | present | present ✓ |
| `…/AppCore/State/ProviderKeyStore.swift` | present | present ✓ |

APIs this plan builds on, read rather than assumed:

- `ProviderKeyStore.secret(for: ProviderDescriptorLite) throws -> String?` — *"The plaintext, for the code that actually makes the paid call."* `ProviderDescriptorLite.all` resolves an id to a descriptor; an id not in it is refused, mirroring the server's own `knownProvider` narrowing.
- `DeviceCredential`: `.current` (String?), `.isRejected`, `.reject()`, `.rejectedMessage`, `.hasStoredCredential`.
- `ProgressEndpoint.resolve(String) -> URL?` — reused, not copied.
- `RoutePath.segment(_:)` — one path segment, correctly encoded.
- `RunEngine.publish(machine:budgets:fleet:spendThisMonth:runners:notices:)` → `StatusProjection.compose(...)`. Both gain one `vault:` parameter, defaulted.
- `StatusSnapshot.Attention(id:kind:message:)`, `Kind.refusal`.
- `RunHost.tick()` already funnels `notices.rows(refusals:deliveryErrors:suppressed:)` into `publish`.

## 2. The slices

Each is committed as it goes green. Order is dependency order; every slice compiles.

### Slice 1 — `VaultTransport.swift`

`ProgressTransport.swift`'s shape, one file, three types plus an outcome.

```swift
public enum VaultOutcome: Equatable, Sendable {
    case ok(StatusSnapshot.VaultStatus)   // 2xx, board decoded
    case refused(String)                  // 409 — the deployment holds no KEK
    case notFound(String)                 // 404 — unknown provider, or no key to revoke
    case unauthorised                     // 401/403 — the one latch
    case failed(String)                   // transport, 5xx, malformed
}

public protocol VaultTransport: Sendable {
    func status(endpoint: URL, credential: String, completion: @escaping @Sendable (VaultOutcome) -> Void)
    func deposit(provider: String, key: String, disclosureVersion: Int, endpoint: URL, credential: String,
                 completion: @escaping @Sendable (VaultOutcome) -> Void)
    func revoke(provider: String, reason: String?, endpoint: URL, credential: String,
                completion: @escaping @Sendable (VaultOutcome) -> Void)
}
```

Non-throwing, `Void`-returning **by signature** — spec D1. `RecordingVaultTransport`
records provider, endpoint, credential and **key** (so "the key that went is the one from
the Keychain" is assertable) and carries `stalls`. `CloudVaultTransport` resumes a task
and returns: `GET /v1/vault`, `PUT /v1/vault/{segment}`, `DELETE /v1/vault/{segment}`,
paths appended to the endpoint's own path exactly as `CloudProgressTransport` does (a
self-hosted `/api` prefix survives), `Authorization` set in **one** place.

The 200 body decodes to `StatusSnapshot.VaultStatus` — the shell's own type, which
structurally cannot hold a plaintext. Its wire field names match
`vaultStatusResponseSchema`; `VaultEntry.detail` is composed here from
`state`/`depositedAt`/`revokedAt`/`lastReleasedAt` because the wire has no `detail`.

### Slice 2 — `VaultCoordinator.swift`

Holds the guards and the plaintext's whole lifetime.

- `deposit(provider:)`: refuse if `isRejected`; refuse if no `endpoint()`; refuse if no
  `credential.current`; resolve the descriptor from `ProviderDescriptorLite.all` or
  refuse; `try store.secret(for:)` or refuse "no key on this Mac"; call. The plaintext is
  a `let` inside this function — never a property, never returned, never in an outcome.
- `revoke(provider:)`: the same guards minus the Keychain read.
- `refresh()`: the tick's `GET`, best-effort.
- `latest` — the last `VaultStatus` seen, `.unreported` until one arrives (**D6**: never
  synthesised from `absent`).
- `drainNotices()` — `[StatusSnapshot.Attention]`, drained like `RunProgressReporter`'s
  `pendingErrors`.
- `401 → credential.reject()` taken **outside** this type's lock, the deadlock
  `RunProgressReporter` documents.

### Slice 3 — `IntentRouter`

`.depositKey` / `.revokeKey` stop being `unowned`. Two outcomes, carrying a **provider
id** and nothing else:

```swift
case vaultRequested(kind: VaultRequest, provider: String)
case refusedVault(String)
```

`.attachFleet` is untouched (spec D5). With no coordinator injected both kinds still fall
to `unowned` — the intent is consumed either way, because an unconsumed one is re-read
twelve times a minute for ever.

### Slice 4 — the projection

`vault:` added to `StatusProjection.compose` and `RunEngine.publish`, defaulted to
`.unreported` so every existing call site compiles unchanged. `RunHost` gains a
`vault: VaultCoordinator?`; `tick()` calls `refresh()` and folds `drainNotices()` into
the `notices` it already assembles. `HostAssembly` constructs the live one.

### Slice 5 — the sweep

`VaultCredentialLeakTests.swift`, after `PairingCredentialLeakTests.swift`, carrying
**two** sentinels — a device credential and a provider plaintext — through every failure
path, each probe with a negative control that requires it to fire. Plus
`VaultSourceScanTests`: `Authorization` appears in `CloudVaultTransport` and
`CloudProgressTransport` and nowhere else under `apps/macos/Sources`, with a control
requiring the probe to find both.

### Slice 6 — the two mock frames

`#vault` gains one window group: **in flight** (working state, no percentage, no bar) and
**the call did not land** (last-known board dimmed, the sentence in the attention list).
Accent budget unchanged — the deposit sheet keeps the viewport's one filled proof-red.
Verified by `scripts/contrast-sweep.mjs` in light and dark against the unmodified file's
own count.

## 3. Every triage assumption maps to a slice

| Assumption | Slice |
|---|---|
| Failed deposit keeps last-known board | 2 (`latest` is not cleared on failure), 6 |
| "Never asked" ≠ "no key deposited" | 2 (`latest` starts `.unreported`), 4 |
| `attachFleet` untouched | 3 (explicitly not edited) |
| Plaintext read at send time, never stored | 1, 2, 5 |
| Best-effort; no tick waits | 1 (signature), 4, and A9's stalling test |
| 401 through the same latch | 2, 5 |
| Two sentinels with negative controls | 5 |

## 4. Risks

1. **`VaultStatus` decoding the wire.** The shell type omits fields the wire carries
   (`maskedKey`, `releaseCount`, `now`) and adds one it does not (`detail`). Decoding is
   therefore a deliberate mapping, not a `Codable` pass-through — the wire keys get their
   own private DTO in slice 1 so `StatusSnapshot`'s own `Codable` (which reads
   `status.json`) is untouched.
2. **A defaulted parameter added to `compose`.** Swift mangles defaults into the full
   signature, so a stale object file fails in a file nobody edited. `rm -rf .build` before
   diagnosing any such failure.
3. **Gate contention.** The machine is loaded; Swift and JS gates never run concurrently,
   and a red gate is re-run alone before it is diagnosed.
