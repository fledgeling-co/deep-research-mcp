# spec-DOS-ios-shell — the phone, built around rules that already exist

**Status:** In review
**Surface:** ios · ipados
**Brief:** [DOS-ios-shell](../features-to-triage/DOS-ios-shell.md)
**Plan:** [plan-DOS-ios-shell](../plans/plan-DOS-ios-shell.md)
**Branch:** `feature/DOS-ios-shell`

---

## 1. What this is

`apps/ios` is one `App.swift` whose `ContentView` reads "Scaffolded and ready.",
plus a widget extension and a Live Activity that `DOS-widgets` built. Six shipped
items deferred their phone surface to a host that does not exist: the Spend tab
(`DOS-ledger`), the Credits screen (`DOS-credits`), the paywall
(`DOS-auth-billing`), the reports list and reader (`DOS-exports`), synced
settings (`DOS-cloud-sync`), and the app that owns the Live Activity
(`DOS-widgets`).

This builds the app around them. **It re-derives nothing.** Every rule those six
need is already written and tested in `packages/dossier-kit`, which declares
`.iOS(.v17)`; `packages/typefaces` already bundles the three faces and
`apps/ios/project.yml` already links both. What is missing is a shell: tokens
turned into drawn things, four tabs, a networking layer with a credential, and
the iPad layout the mocks treat as its own surface.

The phone **executes nothing**. It dispatches to a Mac or to cloud, reads state,
and answers questions. That is `APPS-00`'s design and it is also why this item is
cheaper than it looks.

## 2. What the mocks say (authoritative on behaviour)

### 2.1 `dossier-ios-mock.html` — twelve frames

| Frame | What it fixes |
|---|---|
| Fleet | Device rows with a state dot, mono detail, a chip. An asleep machine is **dimmed at `opacity:.5`, never hidden**. Cloud is a row like any other, chipped `Default`. `Start research` is the viewport's one red fill. |
| New research | Question `textarea`, `Run on` picker, `Depth` picker, then a shaded card carrying `Estimated ~$1–3` and `Credits left`, then the red `Start research`. The band is **above** the button, never after it. `A band, not a quote.` is on the screen. |
| Push notifications | Three: a clarifying question, a budget warning **on approach** (`87%`), a finished report carrying its own summary. Rendered on a Lock Screen, in iOS's own light material — the card's three inks are literals in both schemes. |
| Clarifying question | `Question 2 of 4` eyebrow, an info chip reading `Free · nothing has spent`, the prompt at 16pt semibold, help text, a textarea, `Next` (ink) and `Skip the rest and run` (ghost). No red on this viewport. |
| Run in flight | Title + `panel · 1 paid + 4 free`, `12:04` elapsed in mono, **the dark terminal block**, member chips (`2 running` with a live dot, `2 done`, `1 retrying`), a Live Activity preview, and the sentence `No percentage. A 4–60 minute job cannot honestly compute one.` |
| Reports | Title + one-line summary + an `--info` domains chip + a mono date. Three rows, hairline-separated. |
| Report reader | The **serif reading register** on the phone. Citation numerals in `--info` as superscripts. One highlighted quote on `--hilite` with a `--hilite-edge` underline. An `Export` card of chips: Save to Files, Markdown, Distilled, HTML, Zip by email. |
| Spend | `Balances` label, three per-key meters (`$41.20 / $60` normal, `$17.40 / $20` warn-coloured, `$25 / $25` breached and **hatched**), then `Transactions` — title, summary, mono amount. |
| Pairing | QR on paper with a hairline frame, mono code grouped in threes at 23px tracked `.12em`, `Expires in 4:51`, an input whose **accessible name is on the control** (`aria-label="Pairing code"`), `Pair`, and the free-for-ever sentence. |
| Paywall | Three plan cards (monthly highlighted with an ink border), the App Store price with `$12 on the web. The difference is Apple's cut.`, a red `Subscribe`, a ghost `Use my own endpoint instead`, and the one-entitlement sentence. |
| Empty | A dashed block that says what will appear and why it is worth starting. Carries the red `Start research`. |
| Offline | A warn-washed card: `Offline`, `1 run paused`, `It resumes on its own when you're back. Nothing is lost and nothing is re-charged.` Then `Available offline` rows — saved reports and spend history `Readable`, starting a run dimmed and chipped `Needs a connection`. **The whole app is not greyed.** |

Structural facts the mock fixes: a `.tabs` bar of four (`Fleet`, `Reports`,
`Spend`, `Settings`), a `.live` slim row above it carrying a pulsing dot, a
truncating title and a mono elapsed clock, a `.nav` block of a mono uppercase
eyebrow over a 20pt title, `.btn` at `min-height:44px`, and a `.island` 24pt tall
at `top:8px` — nothing load-bearing in the top 59pt.

### 2.2 `dossier-ipados-mock.html` — four frames

Landscape is primary: `250px | 1fr | 300px`. Glass (`--glass`, `backdrop-filter`)
on the status bar, source list, toolbar and inspector; **content stays paper**.
The source list is grouped `Library` / `Devices` / `Recent`. The inspector carries
sources-and-panel for a report and run-metadata-plus-budget for a run, and on a
**list surface it is absent entirely** (`.cols.noinspect` drops the column — not
an empty shell). Portrait is `1fr`: the source list collapses behind a `☰ Library`
overlay button, the inspector drops, its content folds beneath the prose, and the
reading column keeps its 68ch measure rather than stretching to 834pt.

## 3. Decisions

**D1 — The palette comes from `DossierKit`, and the missing tokens are added
there rather than re-typed here.** `WidgetPalette` already carries paper, ink,
proof, the four semantics, their washes, the `*-ink` pair and the hairlines in
both schemes, at DESIGN.md §2's post-repair values (`--ink-faint` dark `#8A8E94`,
`--proof` dark `#C8433C` = `oklch(57% 0.17 27)`). It lacks `--on-proof`,
`--proof-deep`, `--proof-wash`, `--info`, `--info-wash`, `--info-ink`, the
highlighter pair and the terminal ramp — all of which the phone's reader, spend
and run surfaces need. Those are **added to `WidgetPalette`** (purely additive; no
existing member changes) and a `DossierPalette` typealias is introduced so app
code does not read as if it were drawing a widget. A fidelity test pins every
token to the hex DESIGN.md states and re-derives the contrast ratios DESIGN.md
quotes, so the kit's copy cannot drift the way `design-tokens/src/tokens.mjs` did.

A fourth palette in `apps/ios` was the alternative and is the failure mode this
repo has already had twice.

**D2 — Spacing, radius, motion and the type scale live in `apps/ios`.**
`AppCore`'s `Metrics.swift` carries them, but `apps/macos/Package.swift` declares
`platforms: [.macOS(.v14)]` and a phone cannot link it; and moving them into
`DossierKit` under the same names would make `Spacing` ambiguous in every macOS
file that imports both modules, which breaks a merged app to save nine integers.
They are re-stated from DESIGN.md §3–§5 and pinned by a test against the stated
scale. Colour is what drifted historically and colour is what D1 centralises.

**D3 — iPad ships with this item.** The brief leaves it open. The mock exists,
DESIGN.md §10 names a stretched phone build as the failure the section exists to
prevent, and the split is a size-class branch over the same view bodies rather
than a second app. `TARGETED_DEVICE_FAMILY` becomes `1,2` and the orientation
mask opens; compact width renders the `TabView`, regular width renders
`NavigationSplitView`. The inspector is modelled so that a list surface **cannot**
show one (§4).

**D4 — Push has not landed, so the seam is defined and the delivery is polled.**
`DOS-push-transport` is unbuilt (`docs/features-to-triage/DOS-push-transport.md`).
Clarifying questions and budget notices therefore arrive by foreground/refresh
poll of `GET /v1/runs`, through a `QuestionInbox` whose source is a protocol.
`PushRegistrar` is declared with one conformance, `UnregisteredPush`, which
returns a stated reason rather than silently doing nothing — so the missing
transport is visible in the app rather than looking like an app that works. No
`UNUserNotificationCenter` registration, no APNs entitlement, no device token.
This is stated in the report, not implied.

**D5 — The paired-device credential lives in the Keychain and nowhere else.**
`kSecClassGenericPassword`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` —
after-first-unlock because a widget or a background refresh reads it with the
device locked, `ThisDeviceOnly` because a credential that syncs to iCloud is a
credential on a machine that never paired. Never `UserDefaults`, never a file in
the App Group. The credential is passed as `Authorization: Bearer <credential>`,
which is what `DeviceCredentialGuard` reads.

**D6 — The terminal block is unforgeable.** `DossierUI` on the Mac protects it
with `RunSurfaceToken`, whose initialiser is private to the module that has an
executing run. The phone does the same: `TerminalBlock` takes a
`LiveRunEvidence`, which can only be produced from a `Run` whose state
`isLive`. A settled run, a ledger row and a report cannot construct one, so the
block cannot metastasise onto them.

**D7 — Each surface declares its filled-red moment and a test counts them.**
`AccentBudget` on the Mac is a runtime counter; here it is a per-screen
declaration (`IOSScreen.accentBudget`) asserted at exactly one for every screen
that has any. Red **text**, rules and washes are exempt, per DESIGN.md §2.

**D8 — Reports read from the runs list; the body has no `/v1` route and that is
named.** `Run` already carries `title`, `summary` and `reportSlug`, which is
exactly the mock's row. There is no report-body endpoint on `apps/api` — reports
are published by `apps/web` (`DOS-reports`) — so the reader renders a
`ReadableReport` supplied by a `ReportBodySource`; the shipped conformance is the
locally-cached bundle, which is what makes the offline frame's "14 saved reports ·
Readable" true, and `Open on the web` uses the published URL. Fetching a body
over the API is the named gap, not a silent one.

## 4. Scope boundaries, stated

**In:** the design layer; four tabs and the persistent live row; the networking
client and the Keychain credential; the twelve iPhone frames; the iPad
three-column layout with its portrait collapse and inspector-absent state; the
iOS gate growing to cover all of it.

**Out, and why:**

- **Executing a run on the phone.** `APPS-00`: the Mac is the executor. The phone
  starts runs through `POST /v1/runs`.
- **APNs.** D4. `DOS-push-transport`.
- **Camera QR capture.** The pairing frame draws a QR *being displayed* with its
  own countdown plus a code-entry field, and both map to real endpoints
  (`POST /v1/pairing/codes`, `POST /v1/pairing/redeem`). Adding
  `NSCameraUsageDescription` and an `AVCaptureSession` would ship a privacy
  string and a capture path that no simulator gate can exercise.
- **Completing a StoreKit purchase.** `StoreKitSubscriptions` exists in the kit
  and the paywall calls it; receipt verification and the entitlement webhook are
  `DOS-auth-billing`, merged and server-side.
- **`apps/macos`.** Not this branch. One defect found in passing is reported, not
  fixed (§8).

## 5. Acceptance criteria

- **AC1** `apps/ios` renders Bricolage Grotesque, Space Mono and Newsreader, and
  every colour it draws comes from `DossierKit`. No view holds a colour literal.
- **AC2** Four tabs — Fleet, Reports, Spend, Settings — in the mock's order, each
  with a 44pt-minimum target.
- **AC3** A run in flight surfaces a slim status row on **every** tab, carrying a
  pulsing dot, the run's title and a mono elapsed clock, and no percentage.
- **AC4** Spend renders balances above transactions; the rows are
  `DossierKit.LedgerRow`'s own strings, so the phone, the Mac and the web read
  identically; a breached meter is hatched and never a filled red bar.
- **AC5** Every surface has an empty, a loading and an offline state, and offline
  names what still works rather than greying the app.
- **AC6** On a regular-width device the app is a three-column split view, the
  inspector is absent on list surfaces, and portrait collapses per the mock.
- **AC7** The credential is in the Keychain, `ThisDeviceOnly`, and every API call
  carries it as a bearer token. An unpaired app says so rather than 401-looping.
- **AC8** `pnpm ios:gate` builds the app, proves the widget extension is embedded,
  and runs the tests, with the count read from `Executed N tests`.
- **AC9** Each screen declares at most one filled proof-red moment, asserted.
- **AC10** Nothing load-bearing sits in the top 59pt.

## 6. Test plan

`apps/ios/Tests/AppTests` (XCTest, on a simulator) and
`packages/dossier-kit/Tests` for the palette additions.

- **Palette fidelity** — every added token equals DESIGN.md §2's hex; the ratios
  DESIGN.md quotes are re-derived (`--on-proof` on light `--proof`, `--paper` on
  dark `--proof` = 4.69, `--ink-muted` ≥ 4.5 on paper/shade/deep and all four
  washes, `--term-dim` on the terminal ground = 5.47); and a **negative control**
  asserts the same measurement rejects a pair known to fail, so a probe that
  cannot fail is not mistaken for a clean sweep. The examined-token count is
  asserted so a test pointed at nothing reports zero rather than green.
- **Design rules** — a settled run cannot construct `LiveRunEvidence`; every
  screen's accent budget is ≤ 1 and every screen with a primary action is exactly
  1; the meter has no red case to select; the cost band renders `~$1–3` and never
  a single figure.
- **Layout** — the tab order and count; every declared target ≥ 44pt; the top
  inset ≥ 59pt on the Dynamic Island reference frame; the inspector is `nil` for
  every list surface and non-`nil` for report and run.
- **Networking** — the client is driven against a stubbed transport: the bearer
  header is present on every request, a 401 produces a stated unpaired state, a
  malformed body is a decode error rather than a crash, a non-2xx is not parsed
  as success, and every request carries a timeout.
- **Credential** — round-trips through an injected keychain; the accessibility
  attribute is asserted; deletion is idempotent.
- **Ledger/spend parity** — the phone's rows equal `LedgerRow.metaLine`,
  `.amount` and `.amountStyle` for the same fixtures the Mac and the web use.

## 7. Design rules this feature is gated on

One filled proof-red per viewport · a breached budget is never a filled red bar ·
no fake progress percentages · costs are estimate bands · the dark terminal block
only where a run executes · an unavailable option stays visible and disabled with
its reason · an unreachable machine is dimmed, never hidden · reading register
serif, chrome grotesk, numbers mono · `--info` is provenance only · 44pt targets ·
nothing load-bearing in the top 59pt · the iPad is not a stretched phone.

## 8. Found in passing, not fixed

`apps/macos/Sources/AppCore/Design/Palette.swift` sets dark `inkFaint` to
`#7C8085`. That is the pre-repair value DESIGN.md §2 retired for measuring 4.29 on
dark `--paper-shade` and 3.95 on `--paper-deep`; the repaired value is `#8A8E94`.
`WidgetPalette` and `design-tokens` both carry the repaired value, so the Mac's
own palette is the last copy still holding the failing one. It is a one-value
change plus whatever `PaletteFidelityTests` asserts about it, on a surface this
branch does not own. Reported rather than fixed, per the diff-scope rule.

## 9. Found in passing, and fixed because the phone could not work without it

**`DossierKit.KeyStorageState` had three cases; the contract has had four since
`DOS-cloud-sync`.** `keyStorageStateSchema` in `packages/contract/src/budget.ts`
carries `absent`, `held-locally`, `held-in-cloud` and `synced`; the Swift mirror
stopped at three. Nothing failed on the Mac, which never decodes that field from
the wire. On the phone, **one** synced key failed the whole `GET /v1/budgets`
response — a missing case in a `Decodable` enum does not degrade to a default, it
throws — and took every other provider's budget down with it, emptying the Spend
tab for exactly the users who had turned on the feature that produces the state.

Fixed in the kit (additive; `Funding.source` tests `== .absent` rather than
switching, so no behaviour moved) and guarded by `KeyStorageParityTests`, which
reads `budget.ts`, asserts the member count before comparing, checks every
declared state decodes, and carries a negative control.

**The budget pair was rendering the Mac's string.** `Money.Form`'s own doc
comment settles it: "the macOS card writes `$41.20 / $60.00`, while the popover,
the iOS Spend tab and the medium widget all write `$41.20 / $60`". `.exact` is
the default, so the call site that forgot the argument shipped the wrong one.

## 10. Delivered

| Slice | What landed |
|---|---|
| 1 | `WidgetPalette` completed — `on-proof`, the provenance blue with its wash and ink, the highlighter pair, the terminal ramp — plus `DossierPalette`. The oklch tokens are **re-derived from `tokens.mjs` in the test** rather than compared to a literal typed twice, with real gamut mapping: dark `hilite` falls outside sRGB and per-channel clipping shifts its hue. |
| 2 | `Design/` — `Metrics` (`IOSScreen` declaring each surface's accent budget and inspector), `Theme` (every colour from the kit, the three faces, Reduce Motion), `Primitives` (`Lab`, `Chip`, `PulsingDot`, `ActionButton`, `HairlineRow`, `Card`, `EmptyBlock`, `Notice`, `NavHeader`, `TerminalBlock`, `LiveRunEvidence`). |
| 3 | `Net/` — `DossierAPI` (bearer at one site, status read before body, explicit timeout), `KeychainCredentialStore`, `AppStore` with a five-case `Loadable`. |
| 4 | Nine screens: fleet, new research, clarifying question, run in flight, reports, reader, spend + credits, settings, pairing, paywall — plus the empty and offline states each carries. |
| 5 | `PadRootView` and `PadLayout`; the app becomes family `1,2`, landscape-primary on iPad with portrait supported. |
| 6 | `QuestionSource` / `PushRegistrar`, with `UnregisteredPush` stating its reason. |
| 7 | The iOS gate grows an iPad leg. |

**Gates at the branch head, nothing replayed:** JS workspace 24/24 forced with
0 cached · `packages/dossier-kit` 256 · `packages/typefaces` 21 · `apps/macos`
391 + BUILD SUCCEEDED · `apps/ios` **50** on iPhone *and* on iPad, appex embedded
· engine 2,684 with 360 doc links · `packages/mcp` 0 diff lines.

## 11. Deferred children

1. **`runMemberSchema` carries no per-member event timestamp.** The mock's
   terminal block prints `14:14 codex-cli done 18 findings`; the wire has
   `state`, `attempt`, `resumeAt` and `detail` and no time, and the run's single
   `lastProgressAt` is not one. `TerminalLine.time` is optional and the phone
   passes nil rather than printing its own clock beside each line, which would
   look exactly like the mock and be a fabrication on the one surface whose whole
   claim is that it does not guess. A contract change, in `lifecycle.ts`.
2. **No report-body route on `apps/api`.** §3 D8. The reader renders a cached
   bundle and states plainly when there is none.
3. **Push.** `DOS-push-transport`. Until it lands, a clarifying question arrives
   when somebody next opens the app rather than when the run asks it.
4. **The Mac's dark `--ink-faint`.** §8.
5. **StoreKit purchase completion.** The paywall presents the server's offer;
   `StoreKitSubscriptions` exists in the kit and the button is not yet wired to
   it, because a purchase that cannot be verified end to end on this branch is a
   button that takes money and proves nothing.
6. **The live Keychain round trip is unverified.** An unsigned simulator app has
   no keychain-access group and `SecItemAdd` answers `-34018` whatever the query
   contains. The assertion is over the dictionary handed to `SecItemAdd`, with
   the two accessibility classes it must not be as negative controls; the real
   `SecItem` call has run on no device.
