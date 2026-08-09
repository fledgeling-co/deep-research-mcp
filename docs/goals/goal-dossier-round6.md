# Goal: ship Dossier round 6 and leave the tree mergeable

- **slug:** dossier-round6
- **armed:** 2026-08-10
- **project:** `/Users/lukerhodes/Dev/deep-research-mcp`
- **bound:** 120 turns / deadline 2026-08-11 20:00 local
- **driver:** `ship-fleet` per item, via `Workflow` fan-out

## Objective

Six briefs, promoted from what round 5 deferred and each verified against the
tree before it was written. Finished means all six merged into
`ai/monorepo-and-design-contract` with both gates forced-green over the merged
tree, `LEDGER.md` rebuilt from merge commits, and the report regenerated.

Two items carry most of the value. `DOS-macos-credential` is the missing part
three shipped features are dormant at. `DOS-mac-unrendered-states` contains the
sharpest finding of round 5: `budgetLimits` defaults to `{ [] }`, so **no run can
be refused for money anywhere in the product** — the refuse-before-spend path is
unreachable, not merely unrendered.

## Worklist

| ID | Item | Pri | Status |
|---|---|---|---|
| DOS-macos-credential | The Mac has no device credential | **P0** | pending |
| DOS-mac-unrendered-states | Three producers with no renderer, and a refusal that cannot happen | P1 | pending |
| DOS-delivery-observability | Nobody is told when a notification dies | P1 | pending |
| DOS-ios-url-encoding | A path separator survives encoding on the phone | P1 | pending |
| DOS-source-hygiene | Three small things, each found in passing | P2 | pending |
| DOS-admin-fleet-detach | The detach a user cannot do for themselves | P2 | pending |

Total: **6**. This is the count the progress line reports against.

An item is `merged` when
`git rev-list --count ai/monorepo-and-design-contract..feature/<ID>` is `0` and
that branch has commits — never when a runner says so.

## Gates

| Name | Command | Passes when |
|---|---|---|
| queue-empty | `bash docs/goals/check-round6.sh queue` | prints `0 unmerged` |
| agents-alive | `bash docs/goals/check-round6.sh agents` | prints `ok` or `idle` |
| js-gate | `pnpm exec turbo run lint typecheck build test --force` | exit 0 **and** `Cached: 0 cached` |
| swift-gate | `pnpm swift:gate` | exit 0 |

Only the two cheap gates run per turn. The Swift gate takes ~15 minutes and would
exceed the hook timeout; the full forced gates are what the condition requires in
the transcript before it can be met.

## Blocked-item policy

Do not wait for the user.

- Blocked on a **credential, Team ID, release tag, live Stripe account, or the
  owner's retention decision** → `parked`, one line into Open questions, marked
  in `LEDGER.md`, move on. Parked items do not count against the 6.
- A runner that **died** is resumed in its worktree from its last commit, never
  restarted.
- A **semantic merge conflict** is resolved by reading both sides' intent; the
  loss is filed as a brief rather than a design invented in a merge commit.

## Resources

| Resource | Reserved | Conflicts with |
|---|---|---|
| main worktree | yes, for merges only | runners must create their own `.worktrees/<ID>`; three shared the main checkout in round 5 and one had its branch change twice mid-run |
| `.worktrees/<ID>` | one runner each | never read or write a sibling's |
| MongoDB 127.0.0.1:27017 | shared | api Mongo suites skip without it and say so |

## Delivery

- **Model / effort:** `claude-opus-5` / `high`, `ship-feature` inside each runner.
- **Concurrency cap:** 4. Keep `DOS-macos-credential` and
  `DOS-mac-unrendered-states` in different waves — both touch the Mac, and the two
  macOS items in round 5 avoided collision only by explicit file discipline.
- **If an agent dies:** the workflow reports `completed` with a null result.
  Resume the *work* in its worktree; do not resume the *workflow* while siblings
  are live.

## Stop conditions

- All six merged, both gates green over the merged tree, ledger rebuilt.
- 120 turns, or 2026-08-11 20:00 local.
- Nothing has been written for 30 minutes while items remain — a stall, diagnosed
  rather than waited on.

## Note on `create-swe-project`

The invocation asked for `create-swe-project` as a driver. It scaffolds a project
from scratch — this one is built (38 items, 437 commits, five surfaces), so
running it would re-scaffold what exists. The pipeline it hands off to,
`ship-fleet` → `ship-feature` → triage/plan/work, is what actually moves the
project forward, and each runner already invokes `ship-feature`, which runs
`design-craft` for any new UI. That is the substitution and this is the record of
it.

## Open questions

_(appended during the run; empty at arm time)_
