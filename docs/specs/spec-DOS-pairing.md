# spec-DOS-pairing — device pairing and the fleet

**Status:** In Review
**Id:** DOS-pairing (pre-allocated by `ORCHESTRATOR.md`; not taken from the ledger)
**Wave:** 1 — gates every other client feature
**Brief:** `docs/features-to-triage/DOS-pairing.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § Surfaces
**Design contract:** `design/DESIGN.md` (pixels) · `design/mocks/html/dossier-pairing-mock.html`
(behaviour, and authoritative for every constant below) · the Fleet frames of
`dossier-macos-mock.html`, `dossier-ios-mock.html`, `dossier-web-mock.html`
**Integration branch:** `ai/monorepo-and-design-contract` — not `main`

---

## 1. What is being built

A phone, iPad or web session pairs to one or more Macs by scanning a QR code or
typing a short code read aloud. Once paired, every client sees every machine by
name, whether it is reachable and whether it is keyed, and can dispatch a run to
a named one.

This is the **free tier and the product's whole shape**: your machines do the
work, nothing is charged, no account is required. If pairing is not trivially
easy the free path fails and the product reads as a subscription with a local
mode bolted on.

## 2. The five acceptance criteria, restated as testable statements

| # | From the brief | Test |
|---|---|---|
| A1 | A pairing code expires, and an expired code is refused **with a reason** | Redeeming after TTL returns a typed refusal carrying `issuedAt`, `expiresAt` and a human sentence. The reason is the criterion, not the refusal. |
| A2 | A renamed Mac shows its new name on every paired client **without a re-pair** | Rename writes the registry once; every client's next fleet read returns the new name. No pairing state is touched. |
| A3 | An unreachable machine is **listed and dimmed, never dropped** | Fleet listing includes unreachable devices with `reachable:false` and a `lastSeenAt`; nothing filters them out. |
| A4 | Dispatching to a machine that went offline between listing and dispatch fails **with a stated reason and offers the reachable alternatives** | The dispatch guard re-checks reachability at dispatch time and returns `refused` + reason + `alternatives[]` (each with its own reachability and, for cloud, a cost **band**). |
| A5 | Pairing works with **no account and no network round trip to our servers** when both devices are on the same LAN | The pairing protocol is transport-agnostic; the LAN transport runs the identical redemption logic locally on the Mac. |

## 3. Decisions taken in triage

### 3.1 One protocol, two transports (answers APPS-00 open question 2)

The brief asks whether the free tier can pair peer-to-peer on the LAN with our
servers only as a fallback relay. **Yes, and the way to make that true without
forking behaviour is to make the transport the only thing that differs.**

- **Protocol** — issue code → redeem code → device record → heartbeat → fleet
  read → dispatch guard. Defined once, in `packages/contract`, as Zod schemas
  plus the pure rules (code format, TTL, attempt caps, reachability window).
- **LAN transport (free, no account, no server round trip).** The Mac that will
  *accept* the work issues the code and redeems it itself. The phone finds the
  Mac by Bonjour (`_dossier._tcp`) and redeems directly against it. Nothing
  leaves the LAN and no account exists.
- **Cloud transport (fallback and cross-network, and the only web path).** The
  same requests against `apps/api`. Used when the devices are not co-located,
  and by the web app.

Both run the same domain rules. The free path is not a lesser path with
different behaviour — that is the point of the decision.

### 3.2 The pairing code

`design/mocks/html/dossier-pairing-mock.html` settles every constant; none is
invented here.

| Property | Value | Where the mock says so |
|---|---|---|
| Length | 9 characters, displayed grouped in threes | `K7M · 4QP · 92X` |
| Typography | mono, 25–32px, tracked +0.12em | DESIGN.md §3 |
| TTL | **5 minutes** | "Issued 14:21, expired 14:26"; "Codes last five minutes" |
| Attempts | **5** per redeeming device, then a **15-minute** pause | "4 of 5 attempts left · then this device waits 15 minutes" |
| Use | single-use; redemption is atomic | a code that paired once cannot pair twice |

**Alphabet** (answers the brief's second open question). A code read aloud
across a room must survive both mishearing and misreading, so the alphabet
excludes `0 O`, `1 I L`, `5 S`, `U` (aurally `V`) and `Z` (visually `2`):

```
23456789ABCDEFGHJKMNPQRTVWXY      28 symbols
```

Every character in the mock's codes (`K7M4QP92X`, `R4T8HN61B`) is in the set.

**Entropy:** 28⁹ ≈ 1.1 × 10¹³ ≈ **43.3 bits**. Unbounded guessing would still be
weak against a determined attacker over a long window, which is exactly why the
brief flags it — so entropy is *not* the control. The controls are: a 5-minute
TTL, 5 attempts per redeeming device followed by a 15-minute lockout, and a
per-issuer ceiling on live codes. Under those, an attacker gets ~5 guesses
inside a 5-minute window against 1.1 × 10¹³ possibilities.

Generation uses `crypto.randomInt` / `SystemRandomNumberGenerator` with rejection
sampling — never `Math.random()`, and never a modulo bias over the 28-symbol
alphabet (CP §4 A02).

**Codes are normalised before comparison**: upper-cased, separators and
whitespace stripped. `k7m 4qp-92x` is the same code a user read aloud. The
comparison itself is constant-time over the stored HMAC (CP §4 A02).

### 3.3 The device name belongs to the registry, not the machine

The mock's caption is explicit: *"the name is ours, not the machine's, so it does
not need the machine to be awake."* Two consequences that are easy to get wrong:

- An **unreachable** Mac is still renameable. The rename row stays enabled on a
  dimmed device.
- A rename is **one write to the registry**, so it reaches every client on its
  next read. No push is required for correctness (push only makes it faster —
  that is `DOS-cloud-sync`/`DOS-run-lifecycle` territory, not this item's).

### 3.4 Reachability is a heartbeat, not a ping

- Devices that can accept work heartbeat every **15 s**.
- A device is `reachable` while its last heartbeat is within **45 s** (three
  missed beats). Beyond that it is unreachable, and it is **kept and dimmed**.
- The UI states the evidence in mono: `answered 3s ago`, `last seen 3 days ago`.
- There is **no progress percentage and no bar** anywhere on these surfaces —
  nothing here can honestly compute one (DESIGN.md §5).

### 3.5 The dispatch guard re-checks at dispatch time

CP §6.14: *re-check entity state at process time, not enqueue time.* The fleet
list is a snapshot; between the user reading it and the job being accepted the
machine may have slept. So dispatch is guarded:

- Re-read the target's heartbeat **at dispatch**.
- If it is no longer reachable, return a typed refusal carrying: the target, its
  `lastHeartbeatAt`, the `attemptedAt`, `charged: false`, and `alternatives[]`.
- The alternatives list includes **unreachable machines too**, marked as unable
  to take work — dropping them "would leave a user wondering whether the Mac
  mini had been forgotten or was simply not offered" (mock caption).
- The cloud alternative carries a **cost band** (`~$1–3`), never a quote
  (DESIGN.md §7).
- Nothing is charged and nothing is started. The refusal says so.

### 3.6 Device kinds are asymmetric, and the row says so

A phone is not a lesser Mac. The web mock lists it as
`paired 2 Aug · dispatches only · no keys held`. So the device record carries
**capabilities**, and the fleet row renders them:

- `mac` — holds keys, runs CLIs, accepts work.
- `ios` / `ipados` — dispatches only, holds no keys.
- `web` — a browser session.
- `cloud` — a synthetic row, always reachable for a subscriber, carries a band.

Cloud is a fleet *entry* rather than a device record: it is derived from the
account's entitlement, never paired, never unpaired.

### 3.7 Trust model

- A redeemed code yields a **device credential** — 32 random bytes, stored only
  as an HMAC (a registry leak must not yield usable credentials, mirroring
  `apps/web/lib/auth-server.ts`).
- Pairing creates a **fleet**, keyed by an anonymous fleet id. No account is
  required, matching APPS-00 ("Accounts are an upgrade, not a precondition").
  `DOS-cloud-sync` owns claiming a fleet into an account later.
- Every device-scoped request authenticates with its credential and is
  authorised against **its own fleet** — the fleet id is part of the query
  filter, never a post-fetch check (CP §4 A01).
- Unpair revokes the credential; the device disappears from the fleet.

## 4. Scope

### In scope

| Area | What |
|---|---|
| `packages/contract` **(new)** | The wire contract and the pure domain rules, shared by every TS consumer. The artifact CP §6.10 / BP §17 require for a cross-app shape, and Wave 1 is when it is cheapest to create. |
| `packages/dossier-kit` **(new, Swift)** | The same rules in Swift for macOS + iOS: code format, TTL/attempt policy, reachability, dispatch guard, and the LAN redemption handler. `swift test`, no Xcode needed. |
| `apps/api` | `pairing` and `devices` Nest modules: issue, redeem, heartbeat, fleet read, rename, unpair, dispatch guard. Mongoose + Redis. |
| `apps/web` | `/devices` and `/devices/pair` built to the mock, plus the BFF route handlers behind them. |
| `packages/design-tokens` | Filled from DESIGN.md so the web surfaces can be built to the contract instead of inventing hexes. Currently a placeholder that says to replace it when DESIGN.md lands. |

### Out of scope, and why

- **The macOS SwiftUI Fleet and Pairing views.** `DOS-macos-shell` owns
  `apps/macos/Sources/AppMain` and is in flight on its own branch. This item
  delivers the domain those views bind to and does not touch the shell.
- **Bonjour network plumbing** (`NWListener`/`NWBrowser` advertise and browse).
  The LAN *protocol* is implemented and tested; the socket layer is a thin
  adapter with no unit-testable surface. Named as a deferred child.
- **QR image generation.** The contract defines the payload a QR encodes; the
  rendering is per-surface and trivial once the payload is fixed.
- **Push-driven rename propagation.** Correctness does not need it (§3.3);
  latency does, and push fan-out belongs to `DOS-run-lifecycle`.
- **Accounts, subscriptions, entitlement.** `DOS-auth-billing`. The cloud fleet
  entry reads an entitlement this item does not create.
- **`packages/mcp`.** Off limits to this fleet.

## 5. UI, per the mock — nothing invented

`/devices` (web):

- Header `Your machines` + a mono count (`4 paired · 2 can take work`).
- One hairline-ruled row per device: state dot, name, mono detail line, and
  `Rename` / `Unpair` text buttons. A running Mac takes the **pulsing** dot.
- An unreachable row is `opacity:.5` with an off dot — listed, never hidden.
- A phone row states `dispatches only · no keys held` and offers only `Unpair`.
- A right-hand `Pair a device` panel: hairline-framed QR, the mono code grouped
  in threes, `Expires in 4:51` counting down in mono, and a `New code` button
  which is the viewport's **one red fill**.
- Empty state: `No machines paired yet`, the free path stated first, one red
  `Pair a device` button.

`/devices/pair` (web): the pairing panel alone, including the spent state — QR
faded to `opacity:.14`, code struck through, an `Expired` chip (wash + border,
which the accent budget exempts), the issued/expired times in mono, and
`New code` as the one red fill.

Design rules this surface is gated on: one proof-red **filled** moment per
viewport; no fake progress; costs are bands; the dark terminal block does **not**
appear here (nothing on these screens is a run executing); an unreachable
machine is dimmed, never hidden; chrome grotesk, every number mono; `--info` is
provenance only and therefore appears nowhere on these screens.

Contrast: `--ink-muted` is `#63676D`; text on a semantic wash uses the matching
`*-ink` token (`--error-ink` on `--error-wash`, `--warn-ink` on `--warn-wash`).

## 6. Assumptions carried

1. **Fleet id is the anonymous account.** Reports are already specified as
   stored "against a unique id the apps pair against" (APPS-00 § Storage); this
   item makes that id the fleet id, so `DOS-reports` and `DOS-cloud-sync` have
   one identity to build on rather than two.
2. **The registry is the authority for names and reachability**, even for the
   LAN transport, where the issuing Mac *is* the registry for its own fleet.
3. **Cloud is a derived fleet entry**, not a row in the device collection.
4. **A device may belong to exactly one fleet.** Multi-fleet phones are a real
   later ask; nothing here forecloses it, but nothing implements it.
5. **`packages/design-tokens` is fair game.** It is a placeholder that names
   DESIGN.md as its trigger, and every web surface needs it. Flagged as a
   possible merge point with `DOS-reports`.

## 7. Deferred children discovered

Recorded here for the orchestrator to allocate ids serially; this item does not
take the ledger.

| Child | Why |
|---|---|
| Bonjour advertise/browse plumbing on macOS + iOS | Completes the LAN transport's socket layer. |
| SwiftUI Fleet + Pairing views | Belongs with `DOS-macos-shell` / the iOS shell. |
| QR rendering per surface | Payload is fixed here; rendering is per-platform. |
| Push-driven fleet invalidation | Latency, not correctness. Needs `DOS-run-lifecycle`'s push fan-out. |
| Fleet claiming into an account | `DOS-cloud-sync`. |

---

## 8. Progress — delivered

Branch `feature/DOS-pairing`, six slices, each committed as it went green.

| Slice | What |
|---|---|
| `packages/contract` | The wire shape and the pure rules both transports enforce. 70 vitest. |
| `packages/design-tokens` | Filled from DESIGN.md; both schemes; the generator refuses a set where light and dark define different tokens. |
| `apps/api` | `pairing` + `devices` over storage ports, Mongo/Redis adapters, in-memory adapters for hermetic tests. 47 jest. |
| `apps/web` | `/devices` and `/devices/pair` built to the mock, behind BFF route handlers. Real QR from the contract's own payload. |
| acceptance | 16 Playwright specs traced to A1–A5, plus the design rules as permanent guards. |
| `packages/dossier-kit` | The same rules in Swift, with `LanPairingHost` as A5's testable core. 50 XCTest. |

### The five criteria, and where each is proved

| # | Proof |
|---|---|
| A1 | `pairing.service.spec.ts` (typed refusal carrying `issuedAt`/`expiresAt`/attempts) · `devices.spec.ts` "shown as expired, struck, with its times" · `PairingTests.swift`. |
| A2 | `devices.service.spec.ts` asserts what rename does NOT touch · `devices.spec.ts` reads the new name back through a *different* device's credential. |
| A3 | `listByFleet` has no reachability filter · the row is dimmed to `opacity: .5` and states its evidence, asserted in the browser. |
| A4 | `preflight` re-reads at dispatch time; refusal carries the reason, `charged:false` and the alternatives including the unreachable one · mirrored in `DispatchGuardTests.swift`. |
| A5 | `LanPairingHost` decides identically to `apps/api` over the same pure rules, pinned by `PairingParityTests`. |

### Defects found and fixed during the build

1. `PairingSecrets` was per-module, so in development the credential store and
   the credential check used different ephemeral keys and every request after a
   pair returned 401. Now a `@Global()` module.
2. The per-address attempt counter shared the per-device cap, so five wrong
   codes from one phone paused every other device behind that address.
3. Rate limits counted authenticated callers by IP, so one Mac consumed a whole
   household's allowance.
4. `New code` could fail without saying why.
5. The pairing panel created two fleets on a first visit under StrictMode.
6. `isPrivateLanHost` mangled the bare IPv6 loopback `::1`, classifying a pair
   to the local machine as an attempt to reach a public host. Fixed in the
   contract and in Swift, which is the divergence the parity tests exist for.

### Assumption added during the build

The browser is a fleet member of kind `web`, joining the same way a phone does.
That is what keeps "free, no account" true with no sign-in in front of
`/devices/pair`, and it introduces no new endpoint, screen or row type.
`Your machines` filters the browser out of its own list, so a fleet holding
only the browser reads as the empty state rather than a list of one.
`DOS-cloud-sync` later claims an existing fleet rather than replacing this.

### Deferred children (unchanged from §7, plus one)

`Bonjour advertise/browse plumbing` now has a named seam: `LanPairingHost` is
the decision half and the socket adapter is all that remains.
