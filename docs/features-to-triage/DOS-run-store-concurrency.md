# DOS-run-store-concurrency — a lost-update window durability made wider

**Surface:** api · **Priority: P1** · Deferred by `DOS-run-persistence` (§9,
third bullet).

## The ask

`RunStore.upsert` is a whole-document read-modify-write. Both the memory store
and the Mongo store share the resulting lost-update window, and
`DOS-run-persistence` recorded precisely what its own feature did to it:

> "Mongo widens it from microseconds to a network round trip, so two writers
> racing (a progress update and a question) can now lose one of the two more
> easily. … Named here because durability changed the size of the window, not its
> existence."

Two writers racing is not hypothetical for this product: a run reports progress
on a timer while the runner may raise a clarifying question at any moment. Losing
the question is losing the interview the whole run is waiting on.

## What "done" looks like

- A revision, a conditional update, or a narrowed update — whichever is chosen,
  the *contract* states the guarantee, because the port is what both stores must
  honour. `DOS-run-persistence`'s brief was explicit that the ports already carry
  the guarantees; this changes one.
- The memory twin and the Mongo store are held to the same contract suite. The
  contract suites `DOS-e2e-hardening` built are the harness — this is exactly the
  class of defect they exist to catch, and the round-6 lesson was a contract test
  that asserted the bug.
- A losing write **fails loudly** rather than silently winning. A lost update
  that reports success is the defect; an error the caller can retry is not.
- Every caller of `upsert` is accounted for. Changing a port and leaving one
  caller on the old shape is how the window moves rather than closes.

## Read first

`spec-DOS-run-persistence.md` §9 · `apps/api/src/persistence/` for the run store
port and both implementations · `apps/api/src/persistence/*.contract.ts` for the
suite shape to extend.
