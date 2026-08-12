# LEDGER

One row per feature brief for the **Dossier client apps**. Ids are allocated here
and nowhere else.

`APPS-00-product-brief.md` is the master product brief, not a feature — the
record of what was asked for, and the thing to re-read when a decision below
looks arbitrary.

The engine's own fleet is separate: `packages/mcp/docs/features-to-triage/` with
its own `LEDGER.md`. Do not mix them.

**Status here is derived from merge commits, never from a runner's report.** This
file drifted through the first fleet — conflict resolutions kept taking whichever
side of a row a branch happened to carry, so merged items still read "To triage"
and half the rows disagreed with `git log --merges`. It is rebuilt from the merge
history rather than patched, most recently on 9 August 2026. If it drifts again,
rebuild it the same way.

## Shipped — every item, merged into `ai/monorepo-and-design-contract`

| ID | Feature | Brief | Merge |
|---|---|---|---|
| DOS-macos-shell | Menu bar and window, co-equal | [brief](DOS-macos-shell.md) | `880bb3c` |
| DOS-pairing | Device pairing and the fleet | [brief](DOS-pairing.md) | `d66163d` |
| DOS-reports | Storage, published URLs, downloads | [brief](DOS-reports.md) | `c91016b` |
| DOS-keys-budgets | Provider keys and per-key budgets | [brief](DOS-keys-budgets.md) | `a4f5527` |
| DOS-runners | Runner abstraction and skill install | [brief](DOS-runners.md) | `33c9ae4` |
| DOS-run-lifecycle | Dispatch, progress, recovery | [brief](DOS-run-lifecycle.md) | `21c63ca` |
| DOS-app-mcp | The `dossier-app-mcp` package | [brief](DOS-app-mcp.md) | `69c785b` |
| DOS-ledger | Balances, usage, legible transactions | [brief](DOS-ledger.md) | `98a27cb` |
| DOS-widgets | Live Activities and widgets | [brief](DOS-widgets.md) | `e1ada1a` |
| DOS-auth-billing | OTP, Stripe, StoreKit, one entitlement | [brief](DOS-auth-billing.md) | `d175905` |
| DOS-cloud-sync | Settings sync and account claiming | [brief](DOS-cloud-sync.md) | `87538a5` |
| DOS-credits | Prepaid AI credits | [brief](DOS-credits.md) | `951ef06` |
| DOS-exports | Files, downloads, zip by email | [brief](DOS-exports.md) | `c1f131c` |
| DOS-admin | Support and abuse console | [brief](DOS-admin.md) | `8a82a07` |
| DOS-a11y-verification | The checks a machine could not make | [brief](DOS-a11y-verification.md) | `8b3641d` |
| DOS-icon-fidelity | Material pass on the mark | [brief](DOS-icon-fidelity.md) | `e755a1b` |
| DOS-brand-assets | Retire the wax seal everywhere | [brief](DOS-brand-assets.md) | `726c839` |
| DOS-launch-prep | Fill the scaffolded launch docs | [brief](DOS-launch-prep.md) | `5a261d5` |
| DOS-typefaces | The three faces, bundled and self-hosted | [brief](DOS-typefaces.md) | `f3ebeac` |
| DOS-cli-spawn | Actually run the CLI | [brief](DOS-cli-spawn.md) | `c8c7950` |
| DOS-ios-shell | The iOS app: tabs, tokens, networking | [brief](DOS-ios-shell.md) | `a0a6d9b` |
| DOS-macos-reports | The Mac's Reports section | [brief](DOS-macos-reports.md) | `94f1b8e` |
| DOS-run-host | The last thing between the UI and a run | [brief](DOS-run-host.md) | `7e19283` |
| DOS-run-persistence | Cloud runs that survive a restart | [brief](DOS-run-persistence.md) | `5498403` |
| DOS-key-vault | The producer `held-in-cloud` never had | [brief](DOS-key-vault.md) | `b60e0ee` |
| DOS-app-mcp-publish | Ship the app server, close its wire | [brief](DOS-app-mcp-publish.md) | `5b1b8ed` |
| DOS-push-transport | The wire under every notification | [brief](DOS-push-transport.md) | `348c382` |
| DOS-e2e-hardening | Paths typechecked but never run | [brief](DOS-e2e-hardening.md) | `5e77e03` |
| DOS-fleet-account-link | The screen that calls the endpoint | [brief](DOS-fleet-account-link.md) | `c993a83` |
| DOS-env-hygiene | Small, real, each found in passing | [brief](DOS-env-hygiene.md) | `1a190f4` |
| DOS-web-landing | The one unclaimed surface | [brief](DOS-web-landing.md) | `25e795a` |

All 31 have a spec in `../specs/` and a plan in `../plans/`.

## Round 5 — the register, promoted to briefs and shipped

The deferred children were living as prose in this file, which is the same
failure that put the round-3 items here: work that exists only in a runner's
report is work nobody schedules. The actionable ones were given briefs and ids,
and all seven merged on 10 August 2026.

| ID | Feature | Brief | Merge |
|---|---|---|---|
| DOS-spend-commit | Charge for what we dispatch | [brief](DOS-spend-commit.md) | `1948143` |
| DOS-notice-durability | A notice that survives the process | [brief](DOS-notice-durability.md) | `d3f7824` |
| DOS-fleet-unlink | A route out of `owned-elsewhere` | [brief](DOS-fleet-unlink.md) | `f494539` |
| DOS-env-completeness | Catch the secret nobody wrote down | [brief](DOS-env-completeness.md) | `4d97b26` |
| DOS-apns-resilience | A push that survives a bad minute | [brief](DOS-apns-resilience.md) | `716d790` |
| DOS-macos-settings-wires | Three built surfaces with no way in | [brief](DOS-macos-settings-wires.md) | `7c6d51c` |
| DOS-macos-progress | Close the loop from the Mac to the phone | [brief](DOS-macos-progress.md) | `afaf48b` |

**Zero merge conflicts across both waves** — the first round of this fleet where
that happened, and not luck: `DOS-macos-progress` deliberately left
`ShellStore.swift` alone so `DOS-macos-settings-wires` could not collide with it,
and the two macOS branches ended up sharing no file at all.

**What `DOS-spend-commit` found is worth more than what it built.** Committing
`$0` would have deleted the retry budget for every runner in the product:
`RecoveryGuard`'s money rule reads a bare `spendCommitted` flag, and since every
currently-spawnable runner commits `$0`, the brief's literal instruction would
have made the next transient crash of a *free* run fail instead of retrying. It
also caught a recovered run refusing itself against its own reservation, and a
substring match in `budgetRemaining` where `"vercel ai sdk"` and
`"vercel ai gateway"` contain each other in neither direction — so the budget row
was silently absent for the only metered runner, while every fixture said
`"Vercel"`, which the broken test did match. The suite agreed with the bug.

It also corrected the brief: **"free right now" was too generous.** `codex` and
`eve` are `.unconfirmed` and draw the tier band, so a `codex` run reserves 300
cents the day this ships.

## Round 6 — what round 5 deferred

Same rule as round 5: work named in a runner's report is work nobody schedules
until it has a brief and an id. Every claim below was checked against the tree
before it was written down — one reported item (`apps/api/dist` checked in) turned
out to be false and is recorded as out of scope inside `DOS-source-hygiene` so
nobody re-files it.

All six merged on 10 August 2026, zero conflicts across both waves.

| ID | Feature | Brief | Merge |
|---|---|---|---|
| DOS-macos-credential | The Mac has no device credential | [brief](DOS-macos-credential.md) | `50d5b3f` |
| DOS-delivery-observability | Nobody is told when a notification dies | [brief](DOS-delivery-observability.md) | `c60dc09` |
| DOS-ios-url-encoding | A path separator survives encoding on the phone | [brief](DOS-ios-url-encoding.md) | `4a9abac` |
| DOS-source-hygiene | Three small things, each found in passing | [brief](DOS-source-hygiene.md) | `edb062e` |
| DOS-admin-fleet-detach | The detach a user cannot do for themselves | [brief](DOS-admin-fleet-detach.md) | `25a6ae5` |
| DOS-mac-unrendered-states | Three producers with no renderer, and a refusal that cannot happen | [brief](DOS-mac-unrendered-states.md) | `374db3e` |

### What round 6 found

**`DOS-mac-unrendered-states` closed the loop and then found a second lock on the
same door.** It built the missing budget-limit producer, so a ceiling can now be
set and stored — and then established that *still* no run gets refused for money,
for an unrelated reason: the only provider-funded runner (`vercelAISDK`) is
`kind: .hostedSDK` and is refused before a run exists, while every spawnable
runner has no provider at all. The ceiling is real and refuses when asked; nothing
spawnable asks it yet. Pinned by a test that fails the day that changes, and
deferred to `DOS-cli-spawn`.

It also found three defects nobody was looking for: `KeysBudgetsModel.build` had
**no caller** so that whole section always fell through to its empty state;
`Decimal(string:)` truncates silently, so `"1.2.3"` would have become a ceiling of
`1.2`; and an unknown `Attention.Kind` would have thrown inside an array decode and
degraded the **entire** snapshot to `.empty`.

**`DOS-admin-fleet-detach` made the constraint a shape rather than a rule.**
`FleetTenancy.releasedAt` is non-nullable, so no open row exists for a query to
mistake for "who holds this now". It rejected both backfill options with an
argument — to a timestamp re-creates the takeover route by marking Apple-acquired
records as adopted; to null destroys the evidence a row was ever undecided — and
reports the unstamped count instead.

**One gate defect was ours, not the code's.** The readiness check reported every
branch with commits as ready to merge. A heartbeat acting on it would have merged
both of these mid-slice, one with a file that did not compile. Fixed: ahead, plus
a clean worktree, plus no recent writes.

**`DOS-macos-credential` is the one that unblocks others.** Three shipped
features are dormant at the same missing part: progress reporting, agent mode and
the vault deposit each have a seam cut and waiting for a credential `DOS-pairing`
never landed a Mac-side reader for.

**`DOS-mac-unrendered-states` carries the sharpest finding of round 5:**
`budgetLimits` defaults to `{ [] }`, so nothing on the Mac produces a limit and
**no run can be refused for money in the product at all**. The whole
refuse-before-spend path is unreachable, which is why `DOS-spend-commit` could
only prove it at unit level.

**Ordering.** `DOS-macos-credential` first — three items become testable once it
lands. `DOS-mac-unrendered-states` and `DOS-macos-credential` both touch the Mac
but different layers (Settings and the host); keep them apart anyway, since the
last two macOS items only avoided collision by explicit file discipline. The rest
are mutually independent.

### Blocked on something a machine here cannot supply

These have **no brief and no id, deliberately**. Each is blocked on an operator
action, a credential, or a decision that is not ours; writing a brief would put
work in the queue that no runner can finish.

| What | Blocked on |
|---|---|
| On-device push, Live Activity delivery, push-to-start, the App Group container | A Team ID. The App Group is unprovisioned. |
| `npx dossier-app-mcp` from a genuinely clean machine | A human cutting the release tag. The artifact, the workflow and a pack test that installs the tarball outside the workspace all exist. |
| The Blob and Resend e2e legs | Credentials. The suites are written, wired into CI behind repository secrets, and skip with a printed reason. |
| The Stripe billing portal against real Stripe | A live account. Request shapes, ordering and the return-URL allowlist are asserted; the round trip is not. |
| The retention period in `docs/decisions/DR-0001` | The owner. It stays **Provisional** — 180 days was not ours to choose. |

### Ordinary follow-ups

Superseded by round 7 below, which promoted the buildable ones to briefs. Each
remaining entry is recorded in §9 (or the equivalent) of the spec that deferred
it, which carries the reasoning a list does not.

## Round 7 — every buildable follow-up, promoted

Same rule as rounds 5 and 6: work named in a runner's report is work nobody
schedules until it has a brief and an id. This round is the whole remaining
register rather than a slice of it.

**Four entries were dropped because the tree disagreed with the register.** The
follow-up list above went stale the way `LEDGER.md` itself once did — later rounds
closed items and nothing removed the row. Verified against the tree on 12 August
2026 and *not* briefed:

| Register said | The tree says |
|---|---|
| `LiveActivityDriver` has no caller | `apps/ios/Sources/App/LiveActivityTicker.swift` is it, and its docblock names `DOS-push-transport` §9.1 as what it closed |
| APNs retry with backoff | `DOS-apns-resilience` shipped it in round 5 |
| The macOS Fastfile omits `DEVELOPMENT_TEAM` | Both Fastfiles carry it |
| `APNS_*` stranded in `apps/web/.env.example` | Zero `APNS_` keys in that file |
| Wire the macOS app-MCP supervisor to a Settings toggle | `ShellStore` holds `AppMCPHostController`; `SettingsView` takes `agentMode`, `onAgentModeChange` and `onCopyAgentConfig` |

| ID | Feature | Pri | Brief | Depends on | Merge |
|---|---|---|---|---|---|
| DOS-mac-pairing-redeem | The Mac redeems its own code | **P0** | [brief](DOS-mac-pairing-redeem.md) | — | `4036b15` |
| DOS-api-report-body | No route serves a report's text | **P0** | [brief](DOS-api-report-body.md) | — | `b087fe2` |
| DOS-run-attention | Four producers, no renderer | P1 | [brief](DOS-run-attention.md) | — | `4f2c794` |
| DOS-stranded-reservations | Money held against runs that never ran | P1 | [brief](DOS-stranded-reservations.md) | — | `6130677` |
| DOS-mac-networking | The Mac has intents nothing performs | **P0** | [brief](DOS-mac-networking.md) | `DOS-mac-pairing-redeem` ✓ | `1a9bdfc` |
| DOS-run-store-concurrency | A lost-update window durability made wider | P1 | [brief](DOS-run-store-concurrency.md) | — | `e2c2e03` |
| DOS-retention-sweepers | Two stores that only ever grow | P1 | [brief](DOS-retention-sweepers.md) | — | `39415b1` |
| DOS-run-in-flight | Two built screens nobody can reach | P1 | [brief](DOS-run-in-flight.md) | — | `c38f85c` |
| DOS-run-title-summary | The AI title and one-line summary the owner asked for | P1 | [brief](DOS-run-title-summary.md) | — | `f2f2f4c` |
| DOS-mac-unpair | The Mac can pair and cannot leave | P1 | [brief](DOS-mac-unpair.md) | `DOS-mac-pairing-redeem` ✓ | `8bea730` |
| DOS-app-mcp-tools | Stop a run, and read a credit balance | P2 | [brief](DOS-app-mcp-tools.md) | — | `5a39653` |
| DOS-storekit-completion | The paywall button that takes no money | P2 | [brief](DOS-storekit-completion.md) | — | `9b09fe5` |
| DOS-budget-period-picker | One period, and two on the wire that throw | P2 | [brief](DOS-budget-period-picker.md) | — | `2a81a86` |
| DOS-vault-history | A key was released, and nothing says to whom | P2 | [brief](DOS-vault-history.md) | — | `f387f84` |
| DOS-fleet-link-surface | Who holds this fleet, and who held it before | P2 | [brief](DOS-fleet-link-surface.md) | — | `b17b406` |
| DOS-icon-proof-value | The icon generator's red is not the brand's red | P2 | [brief](DOS-icon-proof-value.md) | — | `2225ab2` |
| DOS-standalone-builds | A package that only builds inside turbo | P2 | [brief](DOS-standalone-builds.md) | — | `ed651b1` |
| DOS-admin-build-error | A build that prints an error and succeeds | P2 | [brief](DOS-admin-build-error.md) | — | `ca032b3` |
| DOS-journal-refusal | A refusal that does not survive a restart | P1 | [brief](DOS-journal-refusal.md) | — | `bb68476` |
| DOS-api-build-typecheck | A build that emits a broken artifact and exits 0 | P1 | [brief](DOS-api-build-typecheck.md) | — | `4b17b9b` |
| DOS-e2e-worktree-env | No runner can verify a browser flow | P2 | [brief](DOS-e2e-worktree-env.md) | — | `a4e6659` |
| DOS-ios-gate-simulator | The iOS gate cannot be run twice at once | P2 | [brief](DOS-ios-gate-simulator.md) | — | queued |
| DOS-budget-rolling-window | Sliding or anchored, and the spend key that blocks both | P3 | — | `DOS-budget-period-picker` ✓ | queued |

**Five items were added mid-round, by the runners of other items.** That is the
round working, not slipping: `DOS-mac-unpair` (from `DOS-mac-pairing-redeem` —
giving the Mac a way *into* a fleet created a state the UI cannot leave; `clear()`
was already built and tested, only the control was missing), `DOS-admin-build-error`
(from `DOS-mac-networking`), `DOS-journal-refusal` (from `DOS-run-title-summary`),
and from `DOS-standalone-builds` and `DOS-fleet-link-surface` the two below.

**`DOS-api-build-typecheck` is the most serious thing round 7 found**, and it was
found while checking something else. `apps/api`'s build exits **0** on source that
does not typecheck, because SWC strips types without checking them — so the build
emits a broken artifact and reports success. Every other gate defect this fleet has
recorded under-reports work and wastes time; this one produces a wrong artifact and
calls it good. Its blast radius is every deploy path that runs `build` without
`typecheck`.

### What wave 3 found

**A leak through an identifier's structure, which every field-level check would
have passed.** `DOS-vault-history`'s row id was built as `vrl_<at>_<runId>` — so
the run id travelled to the admin *inside the id that exists to replace it*. Now
`randomUUID()`, in production at `vault.service.ts:286` and not only in the
fixture. Its A12-shaped test greps the **serialised bytes**, which is why it sees
structure and not just fields.

**A test count that was inflated rather than skipped.** `render.test.ts` imported
its fixture from `./runs.test.js` — a *test* module — and vitest registers the
tests of anything a spec imports, so `runs.test.ts` ran twice and
`packages/app-mcp` reported **241** where the truth was **219**. The fourth lying
gate in this repo, and the odd one out: turbo's replay and swift-testing's green
zero both *under*-report; this one *over*-reports.

**`stop_research` is destructive without being expensive.** MCP has two axes and
this package used one: `readOnlyHint: false` is what both writes share,
`destructiveHint` is what separates them. `create_research` is additive and keeps
`SPENDS MONEY`; `stop_research` is subtractive and must not carry it. Its
description states that stopping does **not** refund, because an agent reading
`destructiveHint: true` as "undoes the charge" would stop runs to recover money
already spent.

**Eleven stale brief claims.** `DOS-run-in-flight` found three of four already
built — and that the router's targeted-stop branch had been *reachable since
`DOS-run-host` merged and never once called*, so the item was one routing change
and one caller rather than two screens.

**Why `apps/ios/scripts/gate.sh` can print `** TEST FAILED **` and exit 0.** Each
iOS suite runs **twice**: once piped through `grep` for the counts with its status
discarded by `|| true`, then again bare so the exit status comes from `xcodebuild`
rather than from reading its output. Deliberate and documented in the script — but
printed output and enforced status can disagree, and it doubles the slowest part
of the gate.

### What wave 2 found

**Eight stale brief claims, and the pattern is now established rather than
anecdotal.** `DOS-mac-networking` found **three of its brief's four items already
closed** — progress reporting went live the moment `DOS-mac-pairing-redeem`
merged (`RunProgressReporter.cloud()` is the default in `RunHost.swift:143` and
`HostAssembly.swift:67`, and reads the credential at *send* time); the macOS mock
already drew the deposit surface; and `attachFleet` is not performable at any
endpoint, because the Mac holds a device credential rather than an account
session. All three verified against the tree here. **A brief mined from spec
deferrals decays as the rounds that close those deferrals land.**

**Two contract cases were encoding the defect.** `DOS-run-store-concurrency`
found `upserts on { fleetId, id } — the second write updates rather than inserts`
and its question twin each writing the same unstored fixture twice and asserting
the second silently won. That *is* the lost update, written down as expected
behaviour. Third time this fleet has met a suite that agrees with a bug; first
time it was caught before shipping.

**`.lean()` skips schema defaults**, so a row stored before `revision` existed
would read back `undefined` — and without a filter clause matching the missing
path, **every already-stored run would have become permanently unwritable**. A
migration defect no new-data test could see.

**DR-0001's reversal-cost claim is contradicted by the code.** It says changing
`REPORT_ANON_RETENTION_DAYS` *"changes already-published reports too — in both
directions"* and calls that the single most important thing to know before
changing the value. `anonymousRetentionDays()` has exactly one production caller,
`publishReport` at `store.ts:442`, which stamps `expiresAt` at publish time — so
a change reaches later publications only. Verified independently. **DR-0001 is
the owner's and is left unedited**; the correction is in DR-0003.

**A rebase conflict nearly shipped.** `git rebase … | tail -2 && pnpm turbo …`
returns *`tail`'s* exit status, so the chain marched past a failed rebase and
gated a tree with conflict markers in it. `api#typecheck` caught it (TS1185 ×3).
That is the masked-exit-code trap this repo documents and every round-7 runner
prompt warns about — written by the orchestrator that then made the mistake.
Capture `$?` immediately, or put the gate last.

### What wave 1 found

**Every one of the four corrected something it was told.** That is the round's
pattern, not an accident of one runner.

- `DOS-run-attention` **refused to build its brief.** `DOS-mac-unrendered-states`
  had already shipped the Attention row, the decoder, `HostNotices` and the
  `#blocked` card — three of four producers *and* the renderer — so building it
  literally would have shipped the second renderer the brief forbids. What was
  actually missing: a `.budget` case **renderable with no producer**, sitting in
  `AttentionRow` as dead code. As invisible as a producer with no renderer, and
  this feature had one of each.
- `DOS-stranded-reservations` reversed its own plan twice: `settle(0)` is
  documented as *"a settle of zero, not a release"*, and a new `LedgerState` case
  would have thrown in `dossier-kit`'s `String`-raw `Codable` mirror, blanking the
  whole ledger page on every shipped Mac.
- `DOS-api-report-body` **corrected the brief's central claim**: `ownedBy()`
  filters `{ deviceId, fleetId }`, so a report is owned by a *device*, not a
  fleet. Its e2e then caught a false pass in its own first run — `unconfigured`
  and `failed` both answer 503, so asserting the status alone would have passed
  against a stack where the secret was never wired.
- `DOS-mac-pairing-redeem` found its stored-credential guard **empty at the moment
  two attempts start**, and mutation-tested the fix: splitting the atomic claim
  produced three fleets created and abandoned.

**Two files were touched by more than one item** — `apps/api/src/app.module.ts`
(conflicted, resolved by keeping both registrations, gate re-run *after* the
resolution) and `RunHost.swift` (merged clean, but one branch added a `pairing:`
init parameter while the other edited the same file; Swift mangles defaults into
the full signature, so only a **cold** gate proves it). macOS went 869 → 898 →
**976**, and 898 + 78 = 976 exactly.

**Merged-tree gates, forced:** JS **24/24, `Cached: 0 cached`**, api **1109**
tests · Swift cold **0 `error:` lines**, kit 290, typefaces 21, macOS 976,
iOS 75 ×2.


**The pairing decision was taken on 12 August 2026** and it is what makes this
round bigger than the last two. The owner chose: **the first Mac redeems its own
code.** No API change; `POST /v1/pairing/redeem` stays the only route a credential
is ever minted on. The rejected alternative — `POST /v1/pairing/codes` returning a
credential to its unauthenticated issuer — bought one saved step with a weaker
posture. That unblocks `DOS-macos-credential`'s dormant store and, through it, the
Mac's whole networking path.

### Declined with a reason, rather than deferred

Not in round 7, and not oversights. Each was refused by the spec that found it, on
an argument this ledger is repeating rather than re-deciding.

| What | Why not |
|---|---|
| Redis contract suites for `WebhookEventLog` / `RedeemAttemptStore` | Their memory twins are a `Set` and a `Map`; a shared contract would assert a claim about Redis rather than about our code. Both have unit tests. |
| A port and memory twin for `apps/web`'s mongoose access | *"A refactor, not a test"* — `DOS-e2e-hardening`. |
| Publishing `@dossier/contract` | Bundling is cheaper until a second out-of-repo consumer exists. `DOS-app-mcp-publish` D4. |
| Dismissing a notice | Building ahead of evidence for a state the composer already prevents. `DOS-mac-unrendered-states` D6. |
| Leader election for the notice drain | Correct and slightly wasteful today; a lock is a Redis decision. |
| `provider-cycle` budget windows | No provider here exposes a cycle. Inventing one from a signup date is a guess presented as a billing period. |
| `packages/mcp`'s `labelColor=1B1513` README badge | A retired-identity near-black on an **off-limits** package. Belongs to the engine's own fleet. |
| Impersonation / act-on-behalf-of in admin | `DOS-admin` §9: an audit log cannot compensate for actions it records as the user's. |

## Two things a reader should not have to discover

**The merge is where this fleet's worst defects lived.** Four breaks existed on
no branch and passed on every branch: an exhaustive refusal map missing a kind a
sibling had added; a service constructor that gained a parameter from each of two
branches; a `persistence.module.ts` whose bindings referenced imports a sibling
had deleted; and — the sharpest — a contract test asserting `a relink moves it`,
written by the item whose job was testing untested paths, while its sibling was
removing exactly that defect. Only a forced gate over the merged tree sees these.

**`packages/mcp` changed six files during this fleet, all of them assets.**
DOS-brand-assets retired the wax seal, which lived in both trees. No engine code
changed; its 2,684 tests and its release workflow are untouched.

## Known flake

`packages/mcp`'s `concurrency.test.ts` and `local-provider.test.ts` fail under
machine load and pass on re-run — observed on several fleet runs against a tree
whose `packages/mcp` code diff is zero. Not investigated; it belongs to the
engine's own fleet.

The fleet plan and its ledger of record are `../../ORCHESTRATOR.md`.
