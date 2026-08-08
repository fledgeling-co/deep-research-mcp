# DOS-credits — prepaid AI credits

**Surface:** web | ios | macos | api
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** owner ask (APPS-00 § Commercial model)

## What

A purchasable credit balance for users who would rather not manage provider keys
at all. Credits spend our provider accounts. **Only cloud subscribers can add
them.**

## Why

Credits exist because we front provider spend, and we only do that in the cloud. A
free user running on their own Mac with their own keys has nothing for credits to
pay for. The gate needs stating in the UI rather than hiding behind a disabled
button.

## Acceptance sketch

- A non-subscriber sees why credits are unavailable, not just a disabled control.
- Credits are spent only when no key of the user's covers the run.
- A run part-way through a credit balance running out fails safe, with the
  committed amount stated.
- Credit purchases appear in the same ledger as run costs.

## Open questions

- Refundability and expiry.
- Whether credits and a user's own keys can be mixed within one panel run.
