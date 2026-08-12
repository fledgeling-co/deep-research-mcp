# Decision records

A short, dated record for each product or engineering decision whose **value is
not derivable from the code that implements it** — where the code shows *what*
was chosen and nothing shows *that a choice was made*, or *who gets to change
it*.

The bar is narrow on purpose. Most decisions in this repo are already recorded
where they belong: in a spec, in a plan, or in a comment beside the line they
govern. A record earns its place only when the decision outlives the file that
implements it, or when someone other than an engineer owns it.

## Naming

`DR-NNNN-kebab-slug.md`, allocated in order and never reused.

## What every record carries

| Field | What it must say |
|---|---|
| **Status** | `Accepted`, `Provisional`, or `Superseded by DR-NNNN`. |
| **Decision** | The value or rule, stated once, in a sentence. |
| **Why** | The reason, and the evidence behind it — not the restated decision. |
| **Reversal cost** | What it actually takes to change: a line, a deploy, a migration, a new access-control story. |
| **Alternatives** | The ones genuinely considered, and what each would change. |

## `Provisional` is a real terminal state

A record whose decision belongs to the owner and has not been made is
**`Provisional`**, and it says who owns it and what question is open. Marking
such a record `Accepted` because a default is already running in production
would be the exact defect this directory exists to fix, in a new place: a
stand-in wearing the clothes of a decision.

A provisional record blocks nothing. The mechanism ships either way; what
changes is that the open question is visible in a file whose job is to hold it,
rather than in a comment inside a function.

## Citing a record from code

The line a record governs cites it by path, so the two cannot drift apart
unnoticed:

```ts
/** … See docs/decisions/DR-0001-anonymous-report-retention.md. */
```

## The records

| Record | Status | Owner |
|---|---|---|
| [DR-0001 — anonymous-report retention](DR-0001-anonymous-report-retention.md) | Provisional | the product owner (APPS-00 open question 3) |
| [DR-0002 — report pages are `noindex`](DR-0002-report-pages-are-noindex.md) | Accepted | engineering |
| [DR-0003 — sweeper retention windows](DR-0003-sweeper-retention-windows.md) | Provisional | the product owner |
| [DR-0004 — vault release log retention](DR-0004-vault-release-log-retention.md) | Provisional | the product owner |
