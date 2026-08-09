# Goal: finish Dossier round 5 and leave the tree mergeable

- **slug:** dossier-round5
- **armed:** 2026-08-10
- **project:** `/Users/lukerhodes/Dev/deep-research-mcp`
- **bound:** 120 turns / deadline 2026-08-11 12:00 local
- **condition:** see `## Condition` below

## Objective

Seven briefs were promoted from the deferred register on 9 August and given ids.
Four are in flight, three are queued. Finished means all seven merged into
`ai/monorepo-and-design-contract` with a forced gate green over the merged tree,
`LEDGER.md` rebuilt from merge commits, and the report regenerated.

`DOS-spend-commit` is the one that matters: the Mac dispatches runs without ever
committing spend, which is free only because every startable runner is currently
priced at `$0`. The first metered runner spends money the ledger never records.

## Worklist

| ID | Item | Gate | Status |
|---|---|---|---|
| DOS-spend-commit | Charge for what we dispatch (**P0**) | `test -f docs/specs/spec-DOS-spend-commit.md` and merged | in-progress |
| DOS-notice-durability | A notice that survives the process | merged into integration | in-progress |
| DOS-fleet-unlink | A route out of `owned-elsewhere` | merged into integration | in-progress |
| DOS-env-completeness | Catch the secret nobody wrote down | merged into integration | in-progress |
| DOS-macos-progress | Close the loop from the Mac to the phone | merged into integration | pending (wave 2) |
| DOS-macos-settings-wires | Three built surfaces with no way in | merged into integration | pending (wave 2) |
| DOS-apns-resilience | A push that survives a bad minute | merged into integration | pending (wave 2) |

Total: **7**. This is the count the progress line reports against.

An item is `merged` when
`git rev-list --count ai/monorepo-and-design-contract..feature/<ID>` is `0` **and**
that branch has commits — never when a runner says so. Status derives from git,
which is the rule `LEDGER.md` itself carries after it drifted once.

## Gates

Run by the guard each turn, and by the run before claiming done. Every command
names the integration branch explicitly, because the main worktree is currently
checked out on a feature branch (see Resources) and "the current checkout" is not
a safe assumption.

| Name | Command | Passes when |
|---|---|---|
| queue-empty | `bash docs/goals/check-round5.sh queue` | prints `0 unmerged` |
| js-gate | `pnpm exec turbo run lint typecheck build test --force` | exit 0, and `Cached: 0 cached` |
| swift-gate | `pnpm swift:gate` | exit 0 |
| agents-alive | `bash docs/goals/check-round5.sh agents` | prints `ok` or `idle` |

`pnpm gate` reports every task successful while replaying cache, so `--force` is
not optional and the `Cached:` line is the thing to read. `swift test` prints a
green zero from swift-testing beside the real XCTest counts — grep
`Executed [0-9]+ tests`.

## Blocked-item policy

Do not wait for the user; a goal does not pause for input and a stalled turn
burns a block against the cap.

- An item blocked on a **credential, a Team ID, a release tag, or an owner
  decision** is `parked`, not pending. Write one line to `## Open questions`
  below, mark it parked in `LEDGER.md`, and move on. Parked items do not count
  against the worklist.
- An item whose runner **died** is resumed in its existing worktree from its last
  commit — never restarted. Every slice is committed as it goes green precisely
  so this is cheap.
- A **merge conflict crossing a semantic boundary** (not just imports) is
  resolved by reading both sides' intent; the loss is filed as a brief rather
  than a design invented inside a merge commit.

## Resources

| Resource | Reserved for this run | Conflicts with |
|---|---|---|
| main worktree `/Users/lukerhodes/Dev/deep-research-mcp` | **NO — checked out on `feature/DOS-notice-durability`** | A runner switched the shared checkout instead of using its own worktree. Do not commit there while that run may be live. Restore to `ai/monorepo-and-design-contract` once wave 1 lands. |
| `.worktrees/DOS-{spend-commit,fleet-unlink,env-completeness}` | yes, one runner each | never read or write a sibling's |
| MongoDB on 127.0.0.1:27017 | shared | the api Mongo suites skip without it and print that they did |
| Ports 3231, 3254, 3255 | transient | static server and admin Playwright |

## Delivery

- **Driver:** `Workflow` fan-out, one agent per item, `ship-feature` inside each.
- **Model / effort:** `claude-opus-5` / `high`.
- **Concurrency cap:** 4. Wave 2's `DOS-macos-progress` must not run beside
  `DOS-spend-commit` — both rework the macOS host.
- **If an agent dies:** the workflow reports `completed` with a null result.
  Resume the *work* in its worktree with a fresh runner; do not resume the
  *workflow* while siblings are live.

## Stop conditions

- All seven merged, both gates green over the merged tree, ledger rebuilt.
- 120 turns, or 2026-08-11 12:00 local.
- Wave 2 cannot start because wave 1 has not merged **and** no runner has written
  for 30 minutes — that is a stall, and it gets diagnosed rather than waited on.

## Open questions

_(appended during the run; empty at arm time)_

## Condition

```text
See the `/goal` line printed when this was armed; it is reproduced in
ORCHESTRATOR.md's fleet log.
```
