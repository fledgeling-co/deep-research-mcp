# DOS-journal-refusal — a refusal that does not survive a restart

**Surface:** macos · **Priority: P1** · Found and *proved* by
`DOS-run-title-summary`, which correctly left it alone: it belongs to
`DOS-run-host` deferred child 7, and fixing it inside an unrelated item would
have hidden it in that item's diff.

## The ask

`RunJournal.swift`'s hand-written `init(from decoder:)` (line 166) has **no line
for `refusal`**. Swift supplies an implicit `nil` for an `Optional` stored
property, so this compiles, passes every existing test, and silently drops the
payload.

Proved rather than inferred: an event carrying a `RunRefusal` **encodes** with
its `headline` present in the JSON and **decodes** with `refusal == nil`.

The consequence is a user-visible one. A budget refusal is lost on replay, so the
refusal card `DOS-run-attention` built — the whole point of which is that a
refused start is not a silent no-op — **vanishes when the app restarts.** The
person is told why their run was refused, until they quit.

## Why this is P1 despite being one line

Three items this round converge on the refusal path: `DOS-run-attention` built
the renderer, `DOS-spend-commit` and the runner guard are its two producers, and
`DOS-mac-unrendered-states` established that the refuse-before-spend path is the
product's money boundary. All of that is defeated by a decoder that quietly
forgets.

It is also the cheapest possible class of defect to reintroduce. An explicitly
decoded field is a line somebody must delete; an implicitly-nil one is a line
nobody has to write.

## What "done" looks like

- `refusal` is decoded **explicitly**, the way `DOS-run-title-summary` decoded its
  own `generated` field for exactly this reason.
- A round-trip test per `RunEvent` case that carries a payload: encode, decode,
  assert equality of the *payload*, not just the case. A test that only checks
  the case name passes today.
- **Audit the rest of `init(from:)` the same way.** `refusal` is the one that was
  found; the question is which other optional stored properties are absent from a
  hand-written decoder, and the answer is a grep rather than a guess.
- Consider whether the hand-written `init(from:)` earns its keep at all. If it
  exists to tolerate older journals, say which field needs that tolerance — the
  synthesised conformance would have caught this at compile time.

## Read first

`apps/macos/Sources/DossierRunLifecycle/RunJournal.swift` around line 166 ·
`spec-DOS-run-title-summary.md`, "Out of scope, reported not fixed", which
carries the encode/decode reproduction · `spec-DOS-run-host.md` §9.7 ·
`spec-DOS-run-attention.md` for what the lost payload was going to draw.
