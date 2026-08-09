# DR-0001 — how long an anonymous report is held

**Status:** Provisional — awaiting the product owner
**Owner:** the product owner. `docs/features-to-triage/APPS-00-product-brief.md`
§Open questions item 3 — "Anonymous-report retention: how long an unclaimed
report id lives" — is open and unanswered.
**Date:** 9 August 2026
**Raised by:** `DOS-env-hygiene`, from a note the `DOS-reports` runner left in passing
**Governs:** `apps/web/lib/reports/availability.ts` (`anonymousRetentionDays`),
`REPORT_ANON_RETENTION_DAYS` in `apps/web/.env.example`

## Decision

A report published **without an account** is held for **180 days** from
publication, after which every read of it — the page and all three download
routes — answers **410** and says the retention window has passed.

Reports **claimed to an account** have no retention clock at all. Claiming is
what keeps them, and the `/claim` surface says so in those words.

## Why this record exists

180 is an engineering default standing in for a product call. It ships because
the mechanism cannot ship without *some* number, not because anyone chose it.
Until this record existed, the only trace of that was a comment inside a
function and a comment in an env file — which is how a stand-in quietly becomes
the product.

The reasoning behind the mechanism, as distinct from the number:

- **Storage is not free and an anonymous report has no owner to ask.** Every run
  by a signed-out user writes blobs that nothing will ever reclaim. A stated
  window is the only bound on that which does not require deleting something
  somebody wanted.
- **Expiry is evaluated at read time, not by a sweeper** (`spec-DOS-reports.md`
  A5). The rule therefore holds even though no retention job exists yet, and it
  applies retroactively to already-published reports the moment the number
  changes.
- **The escape hatch precedes the deadline.** A user is offered claiming before
  a report is anywhere near expiring, and claiming clears the clock entirely.
- **The expired state names itself.** It is a distinct 410 with its own
  sentence — "This report has passed its retention window" — never a generic 404,
  so a reader learns what happened rather than inferring that the link was wrong.

## Reversal cost

**One environment variable. No code change, no deploy of new code, no
migration.**

`REPORT_ANON_RETENTION_DAYS` is read at call time. Setting it to `30` makes the
window 30 days; a value that is not a positive integer falls back to 180 rather
than to zero, so a typo cannot delete anything.

Because expiry is evaluated at read time rather than stamped irreversibly,
**changing the number changes already-published reports too** — in both
directions. Lengthening it brings expired reports back; shortening it expires
reports that were readable an hour ago. That is a feature of the read-time
design and it is the single most important thing to know before changing the
value.

## Alternatives considered

| Option | What it changes |
|---|---|
| **30 days** | Materially cheaper storage; a user who published anonymously in January and comes back in March finds nothing. The claim prompt would need to be much more prominent. |
| **90 days** | The middle. Covers "I'll come back to this next quarter" without holding a year of unclaimed blobs. |
| **180 days (current)** | Covers almost every realistic "come back to it later", at six months of storage per anonymous report. |
| **Never expire** | No deletion surprise ever, and the simplest thing to explain. Unbounded storage cost with no owner to bill, and reports nobody will read held for ever. Also removes the strongest reason a user has to create an account. |

## What would change this from Provisional to Accepted

The owner answering APPS-00 open question 3. Any answer settles it, including
"180 is right" — the defect is the absence of a decision, not the value.
