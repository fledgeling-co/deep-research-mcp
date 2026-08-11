# DOS-run-title-summary — the AI title and one-line summary the owner asked for

**Surface:** macos + api + contract · **Priority: P1** · Deferred by
`DOS-run-host` (§9.3). **This is an original product requirement, not a
follow-up.**

## The ask

From the master brief, in the owner's words:

> "The apps should all be able to show their balances and usage, with
> transactions shown against **each deep research ai generated title and
> one-line summary**."

Every other half of that sentence shipped. `DOS-ledger` built balances, usage and
transactions, and established that *a charge cannot be unlabelled* — the label
exists when the money moves. What labels a transaction today is **the person's
own words**: `DOS-run-host` §3.9 records a provisional title taken from the
question, and defers the generated pair to *"whoever parses a runner's output"*.

So the ledger reads back the question somebody typed, not what the research
found. On a long question that is a truncated sentence; on a spend register it is
the difference between a list you can scan and a list you re-read.

## What "done" looks like

- A settled run carries a generated title and a one-line summary, and the ledger,
  the Reports list and `dossier-app-mcp` all read the same pair. One producer.
- The provisional title stays until the generated one exists, and the swap is
  visible rather than silent — a row whose label changes under a person needs to
  be legible as the same row.
- **Generation is not free and must not be silent.** State where the tokens come
  from: the run's own runner, a separate cheap call, or the engine's existing
  output. A generated title that quietly bills a provider key is exactly the
  surprise the budget work exists to prevent.
- A run that fails, stalls or is refused still needs a label. Decide what it gets
  rather than leaving those rows blank.
- No summary is invented for a run with no output. An honest empty beats a
  plausible sentence — this product's whole claim is that it does not guess.

## Read first

`docs/features-to-triage/APPS-00-product-brief.md` for the owner's sentence ·
`spec-DOS-run-host.md` §3.9 and §9.3 · `spec-DOS-ledger.md` for the
label-at-commit rule this must not break.
