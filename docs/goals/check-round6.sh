#!/usr/bin/env bash
# Gates for goal `dossier-round6`. Run by goal-guard.sh each turn.
#
# Every git command names `ai/monorepo-and-design-contract` explicitly. The main
# worktree is currently checked out on a feature branch, so "the current
# checkout" is not the integration branch and a gate that assumed it would
# silently measure the wrong tree.
set -uo pipefail

REPO="/Users/lukerhodes/Dev/deep-research-mcp"
INTEGRATION="ai/monorepo-and-design-contract"
ITEMS=(
  DOS-macos-credential
  DOS-mac-unrendered-states
  DOS-delivery-observability
  DOS-ios-url-encoding
  DOS-source-hygiene
  DOS-admin-fleet-detach
)

cd "$REPO" || { echo "FAIL cannot cd $REPO"; exit 1; }

case "${1:-queue}" in

  # How many worklist items are NOT yet merged into the integration branch.
  # An item counts as merged only when its branch exists, has commits, and is
  # zero ahead — a runner's report is never consulted.
  queue)
    unmerged=0
    for id in "${ITEMS[@]}"; do
      br="feature/$id"
      if ! git rev-parse --verify --quiet "$br" >/dev/null; then
        unmerged=$((unmerged + 1)); continue          # not started
      fi
      ahead=$(git rev-list --count "$INTEGRATION..$br" 2>/dev/null || echo 1)
      total=$(git rev-list --count "$br" 2>/dev/null || echo 0)
      if [ "$ahead" != "0" ] || [ "$total" = "0" ]; then
        unmerged=$((unmerged + 1))
      fi
    done
    echo "$unmerged unmerged"
    [ "$unmerged" = "0" ]
    ;;

  # Per-item detail, for the guard's next-action brief.
  status)
    for id in "${ITEMS[@]}"; do
      br="feature/$id"
      if ! git rev-parse --verify --quiet "$br" >/dev/null; then
        printf '%-28s not-started\n' "$id"; continue
      fi
      ahead=$(git rev-list --count "$INTEGRATION..$br" 2>/dev/null || echo '?')
      if [ "$ahead" = "0" ]; then
        printf '%-28s merged\n' "$id"
        continue
      fi

      # Ahead is NOT ready. This gate previously reported every branch with
      # commits as READY TO GATE AND MERGE, and a heartbeat acting on that would
      # have merged two runners mid-slice — one of them with a file that did not
      # compile. "Has commits" and "is finished" are different claims, and the
      # dangerous direction to conflate them in is this one.
      #
      # A runner is done when its branch is ahead, its worktree is clean, and
      # nothing has been written there recently. Uncommitted files mean it is
      # between slices; recent writes mean it is inside one.
      wt=".worktrees/$id"
      if [ -d "$wt" ]; then
        dirty=$(git -C "$wt" status --porcelain --untracked-files=all 2>/dev/null | wc -l | tr -d ' ')
        fresh=$(find "$wt" -newermt '-6 minutes' -type f \
                  \( -name '*.swift' -o -name '*.ts' -o -name '*.tsx' -o -name '*.md' \) \
                  -not -path '*/.build/*' -not -path '*/node_modules/*' \
                  -not -path '*/.next/*' 2>/dev/null | head -1)
        if [ "$dirty" != "0" ] || [ -n "$fresh" ]; then
          printf '%-28s ahead=%-4s IN PROGRESS (uncommitted=%s%s) -> leave it alone\n' \
            "$id" "$ahead" "$dirty" "$([ -n "$fresh" ] && echo ', writing now')"
          continue
        fi
      fi
      printf '%-28s ahead=%-4s clean, quiet  -> READY TO GATE AND MERGE\n' "$id" "$ahead"
    done
    ;;

  # Liveness. A delivery agent dying is independent of whether the work is done,
  # and a goal that only watches the work cannot tell the two apart.
  # `ok`   — something wrote in the last 30 minutes.
  # `idle` — nothing recent, but nothing is unmerged either: legitimately done.
  # `STALL`— nothing recent while work remains. Diagnose; do not wait.
  agents)
    recent=$(find .worktrees . -maxdepth 4 -newermt '-30 minutes' -type f \
               \( -name '*.ts' -o -name '*.tsx' -o -name '*.swift' -o -name '*.md' \) \
               -not -path '*/node_modules/*' -not -path '*/.git/*' \
               -not -path '*/.build/*' -not -path '*/.next/*' 2>/dev/null | head -1)
    remaining=$(bash "$0" queue | awk '{print $1}')
    if [ -n "$recent" ]; then echo "ok"; exit 0; fi
    if [ "$remaining" = "0" ]; then echo "idle"; exit 0; fi
    echo "STALL no runner has written for 30m with $remaining item(s) unmerged"
    exit 1
    ;;

  *) echo "usage: $0 {queue|status|agents}"; exit 2 ;;
esac
