# plan-DOS-journal-refusal

**Spec:** `docs/specs/spec-DOS-journal-refusal.md`
**Tier:** Small — one source line, one new test file, no new types, no UI.
**Branch/worktree:** `feature/DOS-journal-refusal` · `.worktrees/DOS-journal-refusal`

The audit (spec §5) and the earns-its-keep verdict (spec §6) are **complete and
delivered in the spec**. They were the majority of the work and they are done.
What remains is the code.

---

## Slice 1 — the line

`apps/macos/Sources/DossierRunLifecycle/RunJournal.swift`, in
`RunEvent.init(from decoder:)`:

```swift
refusal = try c.decodeIfPresent(RunRefusal.self, forKey: .refusal)
```

Placed with `meta` and `generated`, under the existing explicit-decode comment,
which already gives the reason and needs no second copy.

**No signature changes anywhere.** The memberwise init already takes
`refusal: RunRefusal? = nil` and is untouched — so the defaulted-argument link
hazard in `CLAUDE.md` is not in play for this diff. Stated because a cold Swift
gate is being run regardless, not because this change risks it.

## Slice 2 — `RunEventCodingTests.swift`

New file, `apps/macos/Tests/DossierRunLifecycleTests/RunEventCodingTests.swift`.

`RunJournal.swift:222` already cites `RunEventCodingTests` as the thing that pins
explicit decoding, and **no such file exists** — the intended pin landed in
`RunTitleSummaryTests.swift` under a different name. This slice makes the source
comment true.

Every test goes through `JSONEncoder` → `JSONDecoder`. Building the event in
memory is the exact mistake that let this ship (spec §3).

1. `testARefusalSurvivesTheJournalRoundTrip` — A1. All five `RunRefusal` fields
   asserted individually, plus whole-value `==`.
2. Five per-case payload round trips — A2: `created`/`meta` (all eight
   `RunMeta` fields), `spendCommitted`/`cents`, `memberFailed`/`failure`+`refusal`,
   `memberRetrying`/`attempt`+`resumeAt`, `titleGenerated`/`generated`.
3. `testAJournalWithNoRefusalKeyStillDecodes` — A3. Tolerance unchanged.
4. `testAnUnknownKindStillDecodesToMemberProgress` — A4. The one leniency the
   hand-written decoder exists for, re-pinned in the file that owns the decoder.
5. `testARefusalReplaysFromJournalBytes` — A5. `RunJournal.replay(Data)` over a
   real encoded journal into `RunRecord.replay`, asserting
   `record.refusal == aRefusal`. This is the hop
   `testTheRefusalSurvivesReplay` skips.
6. `testEveryStoredPropertyOfARunEventIsDecoded` — A6, the class guard. Encode a
   maximally-populated event; assert the JSON key set equals a written-out list;
   assert `decoded == event`. A new stored property fails the key-set assertion
   first, which forces the fixture, which forces the decoder line.

## Slice 3 — verify red before green

Run the new suite against the **unfixed** decoder first and capture the failure
verbatim; that is the reproduction the report owes. Then apply slice 1 and
re-run. A test that has never been seen red is not evidence.

Order therefore: slice 2 → observe red → slice 1 → observe green.

## Gates

- Cold Swift gate, the three real build dirs removed first:
  `rm -rf apps/macos/.build packages/dossier-kit/.build packages/typefaces/.build`
  then `pnpm swift:gate`. Counts read via `grep "Executed [0-9]* tests"`, never
  the tail — swift-testing's green zero.
- JS turbo gate `--force`, asserting `Cached:  0 cached`. Not run concurrently
  with the Swift gate.
- `packages/mcp` diff must be 0 lines.
- Out-of-family review: **`codex: opted out (ORCHESTRATOR.md) -> claude`**.

## Not in this plan

Both spec §8 deferred items. Retiring the hand-written decoder changes read
behaviour on the durable journal path and wants its own item; renaming
`testTheRefusalSurvivesReplay` belongs to whoever owns that suite next.
