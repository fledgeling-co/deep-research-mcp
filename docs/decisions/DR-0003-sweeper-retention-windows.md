# DR-0003 — how long the two sweepers wait before reclaiming

**Status:** Provisional — awaiting the product owner
**Owner:** the product owner. Two numbers below stand in for product calls, in
the same way `DR-0001`'s 180 days does, and for the same reason.
**Date:** 12 August 2026
**Raised by:** `DOS-retention-sweepers`
**Governs:** `NOTICE_RETENTION_DAYS` in `apps/api/.env.example` ·
`REPORT_BLOB_GRACE_DAYS` in `apps/web/.env.example`

## Decision

**Settled notices are held for 30 days.** A notice that was sent or buried more
than 30 days ago is deleted from the outbox. An unsent notice is never deleted,
at any age. The window is floored at the operator delivery view's own window
(24 hours, `DELIVERY_HEALTH_WINDOW_MS`): a shorter setting is raised to the
floor rather than rejected.

**An expired report's bytes are held for 30 days past its expiry.** The report
becomes unreadable the moment it expires; its blobs are deleted a month later.

## Why this record exists

Both numbers are engineering defaults standing in for product calls. They ship
because the mechanisms cannot ship without *some* number, not because anyone
chose them. `DR-0001` was written when the only trace of exactly that situation
was a comment inside a function — this record exists so the same thing does not
happen twice.

## Why a grace period at all

`DR-0001`'s window is one env var. If bytes were deleted the instant a report
expired, lengthening that window would restore the *page* and not the *report* —
the reversal would be cosmetic on the day it is most likely to be exercised.
Thirty days of grace makes the reversal total inside the month.

Outside it, the state is already built and already honest: `DOS-reports` A14
renders a report that is published, not withdrawn, and whose stored text cannot
be fetched as a 502 card saying so. A reader is never shown an empty document.

## The correction `DR-0001` needs

`DR-0001` § Reversal cost says:

> Because expiry is evaluated at read time rather than stamped irreversibly,
> **changing the number changes already-published reports too** — in both
> directions.

**That is not what the code does**, and it was checked rather than assumed while
building the sweeper. `anonymousRetentionDays()` has exactly one production
caller — `publishReport` in `apps/web/lib/reports/store.ts`, which stamps each
report's own `expiresAt` at publication. Changing `REPORT_ANON_RETENTION_DAYS`
therefore reaches reports published *afterwards* and no others.

What *is* evaluated at read time is the comparison — `expiresAt <= now`, in
`availabilityOf` — and that is the part that carries the weight `DR-0001` puts
on it: **the retention rule is correct even if no sweeper ever runs.** That claim
is true and this feature depends on it. Only the retroactivity claim is wrong.

Left as a correction here rather than an edit to `DR-0001`, because that record
belongs to the owner and is Provisional pending APPS-00 open question 3. A
retroactive window is buildable if it is wanted — `expiresAt` would be derived
on read from `publishedAt` instead of stored — and that is a product decision
with a real cost, not a typo to fix in passing.

## Reversal cost

**One environment variable each, and a restart. No code change, no migration.**

Both are read at call time. Neither change is retroactive in any harmful
direction: lengthening either holds more, and shortening either only makes more
rows and bytes eligible for a sweep that was always going to run.

The notice window has a floor and cannot be set below it, so no value of
`NOTICE_RETENTION_DAYS` can blind the operator delivery view.

Nothing either sweeper does is load-bearing on correctness. Turning both off —
by removing the cron entry and the interval — costs storage and changes no
answer the product gives.

## Alternatives considered

| Option | What it changes |
|---|---|
| **No notice retention** (today) | The outbox grows for the life of the product, in the database the drain claims from. |
| **7 days of notices** | Cheaper; loses the ability to answer "was it worse a fortnight ago" the moment a rollup exists to ask it. |
| **30 days (current)** | A month of delivery history, which covers a release cycle. |
| **No grace on blobs** | Simplest, and it makes `DR-0001`'s reversibility cosmetic. |
| **30 days of grace (current)** | A lengthened retention window restores reports completely for a month after they expire. |
| **90 days of grace** | Three months of bytes for reports nobody may ever read again. |

## What would change this from Provisional to Accepted

The owner naming either number, or saying the defaults are right. As with
`DR-0001`, the defect is the absence of a decision rather than the values.
