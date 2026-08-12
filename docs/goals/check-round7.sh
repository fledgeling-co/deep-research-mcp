#!/usr/bin/env bash
# Round 7 gates. `queue` | `status` | `agents`
#
# TWO rules here were each paid for by a defect.
#
# 1. MERGED IS READ FROM MERGE COMMITS, NEVER FROM `ahead == 0`.
#    The first version of this script asked `rev-list --count BASE..branch` and
#    called 0 merged. Every freshly-created branch sits AT base with zero
#    commits, so all four live runners reported MERGED within a minute of
#    starting. `ahead == 0` is ambiguous between "finished and merged" and
#    "created and untouched", and the ambiguity fails in the dangerous
#    direction. LEDGER.md already carries the rule this now follows: status is
#    derived from merge commits, never from a runner's report.
#
# 2. AHEAD IS NOT READY.
#    An earlier round's gate reported every branch with commits as READY TO GATE
#    AND MERGE, and a heartbeat acting on it would have merged two runners
#    mid-slice — one holding a Swift file that did not compile. Ready is:
#        ahead  +  clean worktree  +  no writes in the last 6 minutes
#
# Journal writes are the only liveness signal that was correct throughout the
# first fleet. `ps` goes blind between an agent's short-lived bash calls, port
# listeners are only meaningful during a server phase, and porcelain WITHOUT
# -uall collapses an untracked directory to one line — structurally blind to a
# runner creating a new package, which is what a bottom-up plan does late.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

BASE=ai/monorepo-and-design-contract
ITEMS=(
  DOS-mac-pairing-redeem DOS-api-report-body DOS-run-attention DOS-stranded-reservations
  DOS-mac-networking DOS-run-in-flight DOS-run-store-concurrency DOS-retention-sweepers
  DOS-run-title-summary DOS-app-mcp-tools DOS-vault-history DOS-fleet-link-surface
  DOS-storekit-completion DOS-budget-period-picker DOS-icon-proof-value DOS-standalone-builds
)

# This fleet's merge subjects START with the bare id, but the convention drifted
# across rounds THREE times: `Merge <ID>: <title>` (rounds 1-4), `<ID>: <title>`
# (round 5), and a bare `<ID>` (round 6). So the
# match is anchored at the line start and must be followed by a colon or the end
# of the line — an exact whole-line match silently missed every round-5 merge,
# and a bare substring match would let an id that is a prefix of another report a
# sibling's merge as its own. Probed in BOTH directions before being trusted: a
# round-5 AND a round-6 id must come back merged and a round-7 id must not,
# because a predicate that matches nothing returns "0 merged" for ever and looks
# exactly like an honest queue. (DOS ids are [A-Za-z0-9-]+, no regex metachars.)
# NOT `git log ... | grep -q`. `grep -q` exits the moment it matches, which
# sends SIGPIPE to `git log`, and `set -o pipefail` at the top then reports the
# PRODUCER's death as the pipeline's status — so a successful match came back
# as a failure and this predicate returned false for every item, always. It
# reported "16 unmerged" with DOS-stranded-reservations demonstrably merged one
# commit earlier, and the identical grep on the command line (no pipefail)
# matched. Capture first, then match, so nothing can die mid-pipe.
is_merged() {
  local subjects; subjects=$(git log --merges --format=%s "$BASE")
  printf '%s\n' "$subjects" | grep -qE "^(Merge )?$1(:|\$)"
}

# Item -> its runner's workflow run id. Journal writes are the ONLY liveness
# signal that was correct throughout the first fleet, and a clean worktree is
# not one: DOS-run-attention committed a mock slice, went quiet for six minutes
# while its runner thought about the next one, and this gate called it READY TO
# GATE AND MERGE with the runner demonstrably alive 58 seconds earlier. That is
# the round-6 defect wearing a different costume — worktree state answers "is
# there uncommitted work", never "is anyone still working".
WFROOT="$HOME/.claude/projects/-Users-lukerhodes-Dev/05c590a8-9112-44ac-b2f0-221ef5cd2468/subagents/workflows"
run_for() {
  case "$1" in
    DOS-mac-pairing-redeem)     echo wf_32dc37e1-388 ;;
    DOS-api-report-body)        echo wf_35109397-f70 ;;   # attempt 2; attempt 1 died on a connection error
    DOS-run-attention)          echo wf_05a3fa2a-87f ;;
    DOS-stranded-reservations)  echo wf_909f4459-c14 ;;
    DOS-mac-networking)         echo wf_f9dfc3e7-908 ;;
    DOS-run-store-concurrency)  echo wf_d1cb4e3e-887 ;;
    DOS-retention-sweepers)     echo wf_a5f272fb-7ac ;;
    DOS-run-in-flight)          echo wf_f726e1a5-a5c ;;
    DOS-app-mcp-tools)          echo wf_1e31e2ba-e6e ;;
    DOS-vault-history)          echo wf_8f1ee365-f1d ;;
    DOS-run-title-summary)      echo wf_d650c520-1de ;;
    DOS-fleet-link-surface)     echo wf_2447c974-d1e ;;
    *)                          echo "" ;;
  esac
}
# Live within the last 20 minutes, NOT 4. A runner mid-Swift-build writes
# nothing for a long time: round 1 measured a single implementation slice
# exceeding 70 minutes of apparent silence, and a 4-minute window called
# DOS-mac-pairing-redeem READY after 7 minutes of a cold `pnpm swift:gate`.
#
# THIS GATE IS AN AID, NEVER THE AUTHORITY. An item is merge-eligible when its
# runner has RETURNED A REPORT — the workflow completion notification — and not
# before. Journal silence is not death and it is not doneness either; both
# readings have been wrong in this fleet, in both directions.
runner_live() {
  local r; r=$(run_for "$1"); [ -n "$r" ] || return 1
  [ -n "$(find "$WFROOT/$r" -newermt '-20 minutes' -type f 2>/dev/null | head -1)" ]
}

case "${1:-status}" in

queue)
  n=0
  for id in "${ITEMS[@]}"; do is_merged "$id" || n=$((n+1)); done
  echo "$n unmerged"
  ;;

status)
  for id in "${ITEMS[@]}"; do
    if is_merged "$id"; then printf '%-28s %s\n' "$id" "MERGED"; continue; fi
    if ! git show-ref --verify --quiet "refs/heads/feature/$id"; then
      printf '%-28s %s\n' "$id" "not started"; continue
    fi
    ahead=$(git rev-list --count "$BASE..feature/$id" 2>/dev/null || echo 0)
    if [ "$ahead" = "0" ]; then
      printf '%-28s %s\n' "$id" "branch created, no commits yet"; continue
    fi

    wt=".worktrees/$id"
    if runner_live "$id"; then
      printf '%-28s ahead=%-4s IN PROGRESS (runner writing) -> leave it alone\n' "$id" "$ahead"
      continue
    fi
    if [ -d "$wt" ]; then
      dirty=$(git -C "$wt" status --porcelain --untracked-files=all 2>/dev/null | wc -l | tr -d ' ')
      fresh=$(find "$wt" -newermt '-6 minutes' -type f \
                \( -name '*.swift' -o -name '*.ts' -o -name '*.tsx' -o -name '*.md' -o -name '*.html' \) \
                -not -path '*/node_modules/*' -not -path '*/.build/*' -not -path '*/.next/*' \
                2>/dev/null | head -1)
      if [ "$dirty" != "0" ] || [ -n "$fresh" ]; then
        printf '%-28s ahead=%-4s IN PROGRESS (dirty=%s) -> leave it alone\n' "$id" "$ahead" "$dirty"
        continue
      fi
    fi
    printf '%-28s ahead=%-4s READY TO GATE AND MERGE\n' "$id" "$ahead"
  done
  ;;

agents)
  # A workflow reporting `completed` does not mean its agents stopped, and
  # journal silence is not death — an agent blocked on a long build writes
  # nothing for many minutes and looks identical to one that has died.
  live=$(find ~/.claude/projects/*/[0-9a-f]*/subagents/workflows -newermt '-3 minutes' 2>/dev/null | head -1)
  [ -n "$live" ] && echo "ok" || echo "idle"
  ;;

*) echo "usage: $0 {queue|status|agents}"; exit 2 ;;
esac
