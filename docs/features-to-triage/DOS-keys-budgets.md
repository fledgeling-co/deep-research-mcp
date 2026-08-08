# DOS-keys-budgets — provider keys and per-key budgets

**Surface:** macos | ios | web | api
**Pipeline:** native / logic-only + web-pipeline
**Priority:** P0
**Source:** owner ask (APPS-00 § Budgeting)

## What

Every provider key is stored, shown masked, and carries **its own budget** with
its own limit and period. Usage is tracked against each key continuously and the
position is shown on all three clients. Warnings fire on approach, not only on
breach, over both Resend email and push. A run that would exceed a budget is
refused before spend.

## Why

Four keys is four independent budgets; one global cap cannot express "I will
spend $60 on Gemini and $20 on Perplexity". Runs cost $1–7 each and the engine
already commits an estimate to its ledger before the paid call, so a budget that
only warns after the fact is a budget that has already failed.

## Acceptance sketch

- Four keys with four different limits and periods each track independently.
- Crossing the warn threshold sends exactly one email and one push, not one per
  subsequent run.
- A run estimated above the remaining budget is refused with nothing charged,
  and the refusal names the key, the estimate and the remainder.
- The budget position rendered on iOS matches the Mac's for the same account.
- A breached budget never renders as a filled red bar (DESIGN.md §7).

## Open questions

- Default warn threshold, and whether it is per key or global.
- Period semantics: calendar month, rolling 30 days, or provider billing cycle.
- Where keys live for a local-only user who has cloud sync off.
