# spec-DOS-spend-commit — charge for what we dispatch

**Status:** In progress · **Brief:** `docs/features-to-triage/DOS-spend-commit.md`
**Surface:** macOS · native, no new screen · **Priority:** P0
**Branch:** `feature/DOS-spend-commit` · **Base:** `ai/monorepo-and-design-contract`
**Deferred by:** `DOS-run-host` §9.6 · named again by `DOS-keys-budgets` §12.4

---

## 1. What this is

`RunEngine.commitSpend(runId:memberId:cents:)` exists at
`apps/macos/Sources/DossierRunLifecycle/RunEngine.swift:226`, its doc comment says
to call it before the dispatch it authorises, and **nothing in the product calls
it**. This feature gives it its caller, and builds the two things a caller needs
that do not exist: a pre-spend authority that can refuse, and a settlement that
reconciles the reservation when the run ends.

It is free today for one reason: of the six runners in `RunnerCatalogue`, the only
`.metered` one (`vercelAISDK`) is `kind: .hostedSDK`, which both
`StartRequestFactory` and `RunDispatcher` refuse before anything spawns. So every
*dispatchable* runner today is a CLI. That is narrower than "everything is free" —
`codex` and `eve` are `.unconfirmed`, and `ResearchEstimate` gives an unconfirmed
runner **the tier band, not `$0`**, deliberately, because `$0` would be a promise
nobody verified. A `codex` run therefore already reserves 300 cents the moment
this feature ships. The metered path is not hypothetical either; it is one
`kind` away.

## 2. What the mocks already draw (authoritative on behaviour)

No new surface. Every frame this feature touches exists, and the copy is theirs:

| Frame | File · line | What it fixes |
|---|---|---|
| The reservation line in the run's terminal block | `dossier-macos-mock.html:472` — `panel reserved — 5 members, worst case $7.00` | A reservation is **worst case**, stated in the block, before the run reports anything. |
| Budget refused, before spend | `dossier-macos-mock.html:889–896` (`#blocked`) | Chip + wash + three ghost buttons. *"Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged."* No red fill. |
| Cancelled keeps its cost | `dossier-macos-mock.html:710` | *"Cancelled after 4 minutes — the estimate already committed is not refunded."* |
| Failed keeps its cost | `dossier-macos-mock.html:929–931` | *"$0.90 already committed is not refunded."* |
| Committed ≠ settled | `dossier-web-mock.html:639, 642` | *"Dossier's own committed and settled figures."* The in-flight row is a hairline **Committed** chip — *"no terminal block, because those depict a run executing and this is a list of money."* |

The last row is the one that shapes the design: **committed and settled are two
figures, not one**, and the product has to be able to say which a given cent is.

## 3. Decisions

### 3.1 The commit happens between the runner guard and the spawn

`RunDispatcher.dispatch` already runs `RunnerGuard.decide` and only
`.accepted` yields an execution. The commit goes **after** the guard (so the
runner that is actually about to run is the one being charged for) and **before**
`spawner.spawn` (so no child can exist without a durable record of what it is
allowed to cost). That is CP §6.14 applied to money, and it is what
`RunJournal`'s own doc comment already says the ordering must be.

The asymmetry that ordering buys is stated in the code and holds here: a crash in
the gap leaves a reservation against a run that did nothing — reconcilable — where
the other order leaves a spawned child doing paid work nobody recorded.

### 3.2 `RunDispatcher` still forms no opinion about money

Its own doc says *"It forms no opinion about money. `BudgetGuard` belongs to
`DOS-keys-budgets`"*, and that stays true. The dispatcher **asks**; it does not
decide. A `SpendAuthorising` seam is injected exactly as `ProcessSpawning`,
`RunPlanning` and the runner `probe` already are, so every dispatcher test still
runs with no budget, no keys and no money.

```
authorise(SpendRequest) -> .allowed(cents:) | .refused(SpendRefusal)
```

`SpendRefusal` is `DossierKit`'s, unchanged — it already carries provider,
estimate low **and** high, remaining, limit and reset label, and its `message` is
the sentence the mock's card renders. Nothing here reconstructs a sentence from a
code, and nothing throws: **a refusal is a value**, which is the brief's own
requirement and the reason `SpendDecision` has no `charged` field.

### 3.3 The band is recomputed at dispatch, from this member's own runner

`ResearchEstimate.cents(tier:billing:)` — the same pure function
`ComposerModel.estimate` calls to draw the "Before you spend" card, over
`DossierKit.Credits.tierEstimates`. Not read from the intent payload
(`DOS-run-host` §3.2 forbids it: an intent file is JSON in a directory anyone can
write to), and not read back off the run record either, because the record's band
is the **run's** and a commitment is a **member's**. They coincide only while
`StartRequestFactory` makes exactly one member, which is true and is not a
property to depend on silently.

Recomputing needs the tier, and the record does not carry it — only
`runnerLine: "claude-cli · fast"`, which would have to be parsed. So `RunMeta`
gains `tier: String?`. Optional, therefore `decodeIfPresent` under Swift's
synthesised decoder, therefore **every journal written before this still
replays**; a run with no recorded tier falls back to the record's own band, which
is exactly what it committed under the old shape.

### 3.4 Which budget a runner draws on is a total switch, not a substring match

There is no runner → provider mapping anywhere in the repo. `ComposerModel`
guesses one by substring-matching the runner's label against the budget's
provider name — and for the only `.metered` runner that guess **fails**:
`"vercel ai sdk"` and `"vercel ai gateway"` do not contain each other in either
direction, so the composer's "budget left" row is silently omitted for the one
runner it exists to serve. Found while reading, fixed here rather than left as a
second implementation.

`RunnerFunding.provider(for:)` is a `switch` over `RunnerID` returning
`ProviderId?`, living in `DossierRunLifecycle` (the only module that imports both
`DossierRunners` and `DossierKit` — `DossierRunners` imports neither, and adding
the dependency to put a provider on `RunnerDescriptor` would be a bigger change
than the problem). Total, so a runner added later stops it compiling rather than
silently drawing on no budget — the same guard `IntentRouter` uses.

Only `vercelAISDK` → `.vercel`. Every CLI returns `nil`: a signed-in CLI spends a
subscription, not a provider key, and an `.unconfirmed` CLI spends *something we
cannot name*. **A member with no provider cannot be refused by a per-key budget**
— there is no key to have a ceiling — but it still commits its band, so the
figure reaches the ledger.

### 3.5 A `$0` reservation must not disarm recovery

This is the sharpest edge in the feature and it is a one-line fix in a place
nobody would look.

`RecoveryGuard.decide(spendCommitted:)` implements the money rule: a
`.dispatching` failure with spend committed **hard-fails and never retries**,
because re-dispatching would buy a second report. Today no member ever has
`spendCommitted == true`, so a crashed CLI retries under the 30-attempt budget
lifeline's numbers justify.

Call `commitSpend` for a subscription CLI at `$0` and `RunRecord.replay` sets
`spendCommitted = true` unconditionally — and the next transient crash of a
**free** CLI hard-fails with *"the estimate committed to the ledger stands"*,
destroying the retry resilience for runs where nothing was ever at stake. That
would be this feature causing the exact class of failure the fleet exists to
prevent.

So the flag latches on a **non-zero** reservation:

```swift
record.members[i].spendCommitted = record.members[i].spendCommitted || (event.cents ?? 0) > 0
```

It feeds exactly one decision, and that decision's question is *"would recovery
hand the job over a second time at a cost"*. A zero reservation answers no. The
brief's requirement — *"a `$0` subscription runner still takes the path; it
commits zero rather than skipping the call"* — is what makes this branch reachable
and tested rather than a metered-only surprise.

### 3.6 Settlement: release what never ran, keep what did

The discriminator is **did a child ever exist for this member**, which the
journal already answers (`memberDispatched` sets `.running`).

| Case | Reservation | Why |
|---|---|---|
| `spawner.spawn` throws | **released**, immediately | `posix_spawn` failed; no process, no tokens, nothing to reconcile. |
| Crash between commit and dispatch | **released at settle** | The member never reached `running`. Recovery would otherwise re-dispatch and reserve again. |
| Ran, then failed | **kept** | `spec-DOS-keys-budgets` §6: *"never refunds a committed estimate on failure"*. The mock says it twice. |
| Cancelled while running | **kept** | `dossier-macos-mock.html:710`, verbatim. |
| Dispatched, outcome unknown | **kept** | We cannot prove nothing was spent; erring against the wallet is the direction this repo takes everywhere else. |

`settle`'s cloud counterpart has a *"found no open commitment"* branch that logs
and releases nothing (`apps/api/src/budgets/budgets.service.ts:374`). The brief
asks what it should do here: **nothing, loudly**. Releasing a reservation that
was never made is how a ledger goes negative, so `releaseSpend` on a member with
no open reservation appends no event and returns `0` — and returns it rather than
being void, so a test can assert the no-op happened instead of inferring it.

Re-dispatch must not double-reserve either: `commitSpend` is idempotent per
member while a reservation is open, and returns the member's open reservation
after the call.

### 3.7 The debit is a projection over the journals, not a second store

A budget that is never debited refuses nothing. The debit needs per-provider
committed and settled figures, and the honest place to derive them is the run
journals — which the engine already owns, already fsyncs, and already treats as
the only truth. A separate usage file would be a second source of truth for
money, and `RunRecord` is explicitly *"a CACHE of the journal, never a second
source"*.

`SpendLedger.standings(records:limits:now:zone:)` folds every run in the period
window into `[ProviderStanding]`: a member's open reservation counts as
**committed** while its run is live and as **settled** once the run has finished.
There is no actual to settle against — a CLI reports no token cost — so the
settled figure is the estimate, which is what the web mock's disclaimer already
warns about: *"Your provider's console is the billing record and may differ."*

Limits are **supplied**, never invented, matching `RunHost`'s existing rule that
budgets are passed through from their owning feature. This feature says what was
spent; `DOS-keys-budgets` says what the ceiling is.

## 4. Out of scope

- **Cloud-side spend.** `apps/api` has its own commit path and deliberately does
  not commit in `start`; adding one there would charge every Mac run twice. The
  brief says so and nothing here touches `apps/api`.
- **A budget-refusal screen.** The `#blocked` frame is drawn and the refusal is
  journalled and published; wiring a dedicated view is `DOS-run-host` §9.7's
  deferred "surface for a refused intent".
- **Where budget limits come from on the Mac.** Nothing produces them yet
  (`RunHost.budgets` defaults to `[]`). This feature consumes limits and reports
  spend against them; it does not build the settings path that sets one.
- **`packages/mcp`.** Untouched, 0 diff lines.

## 5. Acceptance criteria

- **A1** Every spawn is preceded, in the journal, by a `spendCommitted` event for
  that member. Asserted on event order, not on a mock's call log.
- **A2** The committed cents equal `ResearchEstimate.cents(tier:billing:).high`
  for the member's own runner — the composer's function, at dispatch time.
- **A3** A subscription runner commits `0` and still spawns; its transient
  recovery is unchanged at 30 attempts.
- **A4** A run over its ceiling is refused as a **value**: nothing spawns, the
  refusal's own sentence is journalled, and the run settles.
- **A5** A spawn that throws releases the reservation; the member's open
  reservation returns to `0`.
- **A6** A member that ran and then failed keeps its reservation.
- **A7** A second dispatch of a member holding an open reservation does not
  reserve twice.
- **A8** `releaseSpend` on a member with no open reservation appends no event and
  returns `0`.
- **A9** Committed and settled figures are separate, and a live run's reservation
  counts against the remaining budget — two runs cannot both fit in one run's
  remainder (`DOS-keys-budgets` A6, now with a producer).

## 6. Test plan

`Tests/DossierRunLifecycleTests/SpendCommitTests.swift` — the ordering, the
idempotence, the release, the `$0` path and the recovery interaction, against the
real journal in a temp directory and a fake spawner.
`SpendAuthorityTests.swift` — the band, the provider switch, allow/refuse.
`SpendLedgerTests.swift` — the projection, committed vs settled, the window.
Existing suites must stay green unchanged; a change in `RunStoreTests` or
`RunDispatcherTests` would mean this feature altered recovery behaviour.
