# DOS-env-hygiene — small, real, and each found in passing

**Surface:** web · api
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** flagged in passing by DOS-reports and DOS-auth-billing, outside their diffs

## What

Four defects found by runners working on something else, each correctly left
alone as out of scope:

1. **`apps/web/.env.example` declares `JWT_SECRET` twice.** BP §13 makes that
   file the canonical env list, so a duplicate key makes it ambiguous.
2. **Retention is a 180-day engineering stand-in for a product call**, as is
   `noindex` on report pages. Both are one-line reversals and neither has an
   owner's decision behind it.
3. **`rolling-30d` and `provider-cycle` budget periods are declared but
   `periodWindow` throws** rather than falling back — a declared option that
   cannot be selected.
4. **A Stripe billing-portal deep link** for the entitled state, so a subscriber
   can manage their own subscription.

## Why

Each is small enough to be dropped and real enough to bite. Collecting them keeps
them from living only in a report nobody re-reads.

## Acceptance sketch

- `.env.example` has one entry per key, and a test asserts no duplicates.
- Retention and `noindex` carry a recorded decision rather than a default.
- Either the declared periods work or they are removed from the type.
- An entitled user can reach the billing portal.
