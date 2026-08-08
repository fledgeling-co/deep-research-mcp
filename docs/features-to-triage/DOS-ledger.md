# DOS-ledger — balances, usage, and a legible transaction list

**Surface:** macos | ios | web
**Pipeline:** web-pipeline + native
**Priority:** P1
**Source:** owner ask (APPS-00 § The ledger is legible)

## What

Every client shows balance, usage and the transaction list. Each transaction row
carries the AI-generated title and one-line summary of the run that incurred it,
plus the amount in mono.

## Why

A bare amount and a timestamp tells a user nothing about what they bought. This
puts title and summary generation on the billing path, not only the reports list
— a run must carry a human label from the moment it costs anything.

## Acceptance sketch

- Every priced row shows a title and a summary; none shows a bare amount.
- A cancelled run still appears with its committed cost and says it was cancelled.
- A free-panel run appears at $0.00 rather than being hidden.
- The same ledger renders consistently on Mac, iOS and web for one account.

## Open questions

- What labels a run whose title generation itself failed.
- Whether the ledger reconciles against provider consoles, or only against our
  own committed estimates. These differ, and saying which is shown matters.
