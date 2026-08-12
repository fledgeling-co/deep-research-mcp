# spec-DOS-journal-refusal — a refusal that does not survive a restart

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-journal-refusal.md`
**Surfaces:** macos (`DossierRunLifecycle`) — one line of source, plus tests and an audit
**Branch:** `feature/DOS-journal-refusal` off `ai/monorepo-and-design-contract`
**Builds on:** `DOS-run-attention` (the card), `DOS-spend-commit` + the runner
guard (its two producers), `DOS-run-title-summary` (which found and proved this
and correctly left it alone)
**Deferred by:** `DOS-run-host` deferred child 7

---

## 1. What this is

`RunEvent`'s hand-written `init(from decoder:)` in
`apps/macos/Sources/DossierRunLifecycle/RunJournal.swift:206` has no line for
`refusal`. Swift supplies an implicit `nil` for an `Optional` stored property,
so this compiles, passes every existing test, and silently drops the payload.

The fix is one line. **The feature is the audit and the guard**, because the
defect's interest is entirely in its class: an explicitly decoded field is a
line somebody must delete; an implicitly-nil one is a line nobody has to write.

## 2. The defect chain, proved by reading

Producer to lost card, six hops, every one verified in source:

| # | Where | What happens |
|---|---|---|
| 1 | `RunEngine.swift:396,451` | writes `refusal:` onto the terminal `memberFailed` event |
| 2 | `RunJournal.append` | encodes it — `encode(to:)` is **synthesised**, so the JSON carries `headline` |
| 3 | `RunJournal.swift:206` | the hand-written decoder never reads `.refusal` → implicit `nil` |
| 4 | `RunRecord.swift:327` | `if let refusal = event.refusal { … }` never fires |
| 5 | `StatusProjection.swift:80` | `refusal: everRan ? nil : record.refusal` → nil |
| 6 | `StatusSnapshot.swift:676` | `attentionRefusal` requires `latest.refusal != nil` → returns nil, card gone |

The asymmetry at hop 2/3 is the whole bug: **the encoder is synthesised and the
decoder is hand-written**, so the field is written and never read back. The
journal on disk is correct. Only the read is wrong, which is why nothing on the
write path ever complained.

`RunJournal.swift:61-65` settles that this is a defect and not a design
position. The field's own doc comment says it rides `memberFailed` because *"a
run has one durable source, and there is no window in which a refusal exists
without the failure it explains."* The field exists in order to be durable. The
decoder defeats its stated purpose.

## 3. Why the existing tests could not catch it

Two tests guard this field. Both are shapes that cannot fail.

**`RunRefusalProjectionTests.swift:96` is named `testTheRefusalSurvivesReplay`
and it passes today.** It builds `[RunEvent]` in memory and calls
`RunRecord.replay` directly. It never encodes. It proves that `RunRecord.replay`
copies a field between two in-memory structs — which was never in doubt — while
the journal, the only thing "replay" means in the product, is bypassed.

**`testAJournalWithNoRefusalFieldReplaysUnchanged` asserts `XCTAssertNil(event.refusal)`**
on JSON with no `refusal` key. It passes for the wrong reason: the decoder
returns `nil` unconditionally, so the assertion holds identically whether the
key is absent or present. A test asserting nil cannot detect a decoder that
always returns nil.

The brief predicted "a test that only checks the case name passes today." The
truth is worse and better documented: a test *named for this exact property*
passes while the property is false.

## 4. What is built

**4.1 — the line.** `refusal` decoded explicitly in `RunEvent.init(from:)`,
carrying the comment `generated` already carries two lines above it.

**4.2 — round-trip tests per payload-carrying case**, through
`JSONEncoder`/`JSONDecoder`, asserting equality of the **payload**, not the case:

| Case | Payload asserted |
|---|---|
| `created` | `meta` (all eight `RunMeta` fields, `tier` included) |
| `spendCommitted` | `cents` |
| `memberFailed` | `failure` **and `refusal`** (all five `RunRefusal` fields) |
| `memberRetrying` | `attempt`, `resumeAt` |
| `titleGenerated` | `generated` (both `GeneratedPair` fields) |

**4.3 — the guard that closes the class.** A maximally-populated `RunEvent` is
put through three assertions that form a ratchet:

1. **`Mirror` over the event's stored properties** equals a written-out set of 12.
2. The **encoded JSON key set** equals the same 12.
3. **Whole-value `==`** after the round trip.

Adding a stored property fails (1), naming the field; populating the fixture then
moves (2); and (3) stays red until `init(from:)` reads it.

**The obvious version of this guard does not work, and it fails in the same way
the bug happened.** Asserting only the JSON key set is blind to exactly the case
it exists for: the synthesised encoder uses `encodeIfPresent`, so a newly added
`Optional` that nobody populated in the fixture emits **no key**, the key set is
unchanged, both sides decode to `nil`, and equality passes. A new Optional is
what `refusal` was. `Mirror` sees stored properties whether or not they are nil,
which is why assertion (1) is the one that actually closes the class.

**Verified by experiment, not by argument.** A temporary
`probeTemporaryDeleteMe: String?` was added to `RunEvent` and left undecoded; the
suite went red naming it, and the probe was reverted. Recorded because a guard
nobody has seen fire is a guard nobody should trust.

This is the part that is not a one-line fix. A decoder line prevents this bug;
the ratchet prevents its class.

## 5. The audit — every hand-written `init(from:)` in scope

Method: mechanical extraction of each decoder's `forKey: .x` set diffed against
its type's stored properties, then a read of every hit and every zero-property
result to eliminate name-mapping and enum false positives.

**20 hand-written decoders across `apps/macos/Sources` and
`packages/dossier-kit/Sources`. Exactly one property-level miss.**

| File:line | Type | Verdict |
|---|---|---|
| `AppCore/State/ReportLibrary.swift:104` | `StoredReport` | complete 10/10 |
| `AppCore/State/RunRefusal.swift:54` | `RunRefusal` | complete 5/5 |
| `AppCore/State/StatusSnapshot.swift:96` | `StatusSnapshot` | complete 12/12 |
| `AppCore/State/StatusSnapshot.swift:218` | `Run` | complete 16/16 — **decodes `refusal`** |
| `AppCore/State/StatusSnapshot.swift:360` | `RunState` | enum, lenient → `.unrecognised` |
| `AppCore/State/StatusSnapshot.swift:462` | `VaultStatus` | complete 4/4 |
| `AppCore/State/StatusSnapshot.swift:511` | `VaultEntryState` | enum, lenient → `.unrecognised` |
| `AppCore/State/StatusSnapshot.swift:560` | `RunnerOption` | complete 7/7 |
| `AppCore/State/StatusSnapshot.swift:582` | `Tone` | enum, lenient → `.neutral` |
| `AppCore/State/StatusSnapshot.swift:650` | `Attention.Kind` | enum, lenient → `.unrecognised` |
| **`DossierRunLifecycle/RunJournal.swift:206`** | **`RunEvent`** | **11/12 — `refusal` MISSING** |
| `DossierRunLifecycle/Spend/BudgetLimitStore.swift:167` | `Document` | complete 2/2 |
| `DossierKit/Credits.swift:309` | `CreditsView` | enum, both cases complete (6+4), symmetric hand-written encoder |
| `DossierKit/FleetLink.swift:67` | `FleetLinkOutcome` | enum, all 3 cases, throws on unknown |
| `DossierKit/Ledger.swift:346` | `LedgerEngine` | enum, both cases, throws on unknown |
| `DossierKit/Ledger.swift:389` | `LedgerPanel` | enum, both cases, throws on unknown |
| `DossierKit/Ledger.swift:552` | `LedgerEntry` | enum, both cases complete (8+5) |
| `DossierKit/Widgets/WidgetSnapshot.swift:59` | `WidgetSnapshot` | complete 8/8 |
| `DossierKit/Widgets/WidgetSnapshot.swift:119` | `Run` | complete 11/11 |
| `DossierKit/Widgets/WidgetSnapshot.swift:294` | `Attention` | complete 3/3 |

**Two false positives the mechanical pass raised and the read cleared**, recorded
so the next audit does not re-raise them:

- `WidgetSnapshot` — `updatedAtMillis` decodes from `.updatedAt` and `machineName`
  from `.machine` through a private `MachineBlock`. Name-mapped, not missing.
- The enum decoders report zero stored properties because they have none. For an
  enum the miss-mode is a **case**, not a property; every one above was read for
  case coverage instead, and all are exhaustive.

**Nothing is changed outside `RunEvent`.** The other 19 are correct as they stand.

**Observed, out of the brief's stated scope, changed by nobody:** `apps/ios/Sources`
carries four more hand-written decoders (`Net/Wire.swift:76,208,267`,
`Net/DossierAPI.swift:324`). All four decode into enums or an empty response and
have no stored properties to drop. Reported for completeness; untouched.

## 6. Does the hand-written decoder earn its keep?

**Yes — for exactly one field, and the brief was right to ask.**

`kind` is the field that needs the tolerance. `RunJournal.swift:210-211` maps an
unknown raw value to `.memberProgress` rather than throwing, so a journal written
by a newer build still replays. The synthesised decoder would throw, and
`RunJournal.replay` turns a throw into `.corrupt(line:)` — a run whose history
cannot be read is a run that has to be abandoned, which is what the journal
exists to prevent. **This is test-pinned twice, not asserted:**
`RunTitleSummaryTests.swift:230` (`"somethingNewer"`) and `RunStoreTests.swift:161`
(`"teleported"`).

So the honest verdict is narrower than "it earns its keep": **one field earns it,
and the other eleven pay for it.** The cost of hand-writing the decoder for
`kind`'s sake is that eleven unrelated fields became hand-maintained, and that is
precisely how `refusal` was lost.

`detail`'s leniency (absent → `""`) is pinned by **no** test and is not
load-bearing: `detail` is a non-Optional `String`, so the synthesised encoder
always writes it and no Dossier-written journal can lack it.

**The better shape, recommended and deliberately not built here.** Move the
leniency onto `Kind` itself — a single-value-container `init(from:)` on the enum,
which is exactly what `RunState`, `VaultEntryState`, `Tone` and `Attention.Kind`
already do four times over in `StatusSnapshot.swift`. `RunEvent` would then need
no hand-written decoder at all, and every stored property would be decoded by the
compiler: a line nobody can forget because nobody writes it.

Not built here because it changes `detail` from tolerant to throwing on the
**durable journal read path**, in an item whose subject is journal durability,
for a tolerance no test claims and no writer needs. That is a behaviour change on
every journal on every user's disk, and it is not what a P1 one-line fix should
carry. Filed as a deferred child (§8) rather than done as a drive-by. §4.3's
key-set guard closes the same class in the meantime without touching read
behaviour at all.

## 7. Acceptance criteria

- **A1** A `RunEvent` carrying a `RunRefusal` encodes and decodes with the
  refusal intact, field for field. *(the reproduction, inverted)*
- **A2** Every payload-carrying `RunEvent` case survives a JSON round trip with
  its payload equal, not merely its case.
- **A3** A journal with no `refusal` key still decodes, with `refusal == nil` —
  the older-journal tolerance is unchanged.
- **A4** An unknown `kind` still decodes to `.memberProgress` — the one tolerance
  the hand-written decoder exists for is not regressed.
- **A5** A refusal written to a journal and replayed from **bytes** reaches
  `RunRecord.refusal` — the hop the in-memory test skipped.
- **A6** Adding a stored property to `RunEvent` without decoding it fails the
  suite. *(the class-level guard)*

## 8. Deferred

1. **Retire `RunEvent.init(from:)` in favour of a lenient `Kind`** — §6. A real
   simplification with a real behaviour change on the durable path; wants its own
   item and its own gate, not this one's diff.
2. **`testTheRefusalSurvivesReplay` is misnamed for what it asserts.** Left
   in place and joined by a bytes-level sibling (A5) rather than renamed, so the
   diff stays surgical. Whoever owns `RunRefusalProjectionTests` next should
   rename it to say it tests in-memory projection.

## 9. Out of scope

`packages/mcp` untouched. No UI change: the mock's `#blocked` card
(`design/mocks/html/dossier-macos-mock.html:1151`) and `RefusalCardModel` already
draw this payload correctly — they were never the defect, they were starved of
data. No new surface, no design change.

---

## Progress

**Delivered on `feature/DOS-journal-refusal`. Stopped before merge, as contracted.**

Four files: `RunJournal.swift` (+9, one of them the decode line),
`RunEventCodingTests.swift` (new, 11 tests), and this spec + its plan.
`packages/mcp` 0 diff lines; `pnpm-lock.yaml` byte-identical.

### The reproduction, red then green

Run against the **unfixed** decoder first, because a test never seen red is not
evidence. `Executed 11 tests, with 4 failures`:

```
testARefusalSurvivesTheJournalRoundTrip  XCTUnwrap failed: expected non-nil value
    of type "RunRefusal" - the refusal must survive encoding
testARefusalReplaysFromJournalBytes      ("nil") is not equal to ("Optional(
    AppCore.RunRefusal(headline: "This run would exceed the OpenAI budget", …)")
testMemberFailedCarriesItsFailureAndRefusalThroughTheRoundTrip   ("nil") is not
    equal to ("Optional(AppCore.RunRefusal(…))")
testEveryStoredPropertyOfARunEventIsDecoded   … refusal: nil …  is not equal to
    … refusal: Optional(AppCore.RunRefusal(…)) …
```

`testTheRefusalIsActuallyWrittenToTheJSON` **passed in that same red run**. Both
halves of the brief's claim, from one execution: the encoder writes `headline`
into the JSON, and the decoder returns nil. The write path was never at fault,
which is what keeps the fix to one line.

After the fix: `Executed 11 tests, with 0 failures`.

### Gates

- **Cold Swift gate** — the three real build dirs removed first
  (`apps/macos/.build`, `packages/dossier-kit/.build`, `packages/typefaces/.build`;
  each confirmed absent by `ls` before the run, so the gate was genuinely cold).
  Exit 0. Counts read by grepping `Executed [0-9]+ tests`, never the tail:
  **dossier-kit 305 · typefaces 21 · macOS 1065 · iOS 75 (iPhone) + 75 (iPad)**,
  0 failures anywhere. macOS is 1054 + 11 = exactly this suite.
  swift-testing's `Test run with 0 tests in 0 suites passed` appeared 3 times and
  was ignored, as documented.
- **JS gate** `turbo run lint typecheck build test --force` — exit 0,
  `Tasks: 24 successful, 24 total`, **`Cached:    0 cached, 24 total`**.
  api 1221 · @dossier/contract 698 · web 427 · admin 57 · dossier-app-mcp 255 —
  every one at baseline. Nothing JS changed; the gate re-proves the base.
  Run **after** the Swift gate finished, never concurrently.
- Out-of-family review: **`codex: opted out (ORCHESTRATOR.md) -> claude`**.

### Acceptance criteria

A1–A6 all covered and green. A6 was additionally **verified by experiment**: a
temporary undecoded `probeTemporaryDeleteMe: String?` made the suite fail naming
that field, and was reverted (`grep` confirms no trace).

### One thing worth the next reader's attention

`RunJournal.swift:222` has cited `RunEventCodingTests` since
`DOS-run-title-summary`, and **the file did not exist** — the intended pin landed
in `RunTitleSummaryTests.swift` under another name. The source comment is true
for the first time as of this item.
