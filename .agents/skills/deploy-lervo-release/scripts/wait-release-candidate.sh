# shellcheck shell=bash
# The release-pr stage of wait-release.sh, which sources this file: it judges the fallback
# lervo/release-cli candidate and refreshes one that lacks current main (ADR-0750). It uses the
# caller's helpers (gh_query, unavailable, finish, pr_fresh) and sets its `last` line.

# The one refresh: the candidate head it replaces, main's head it was asked for, and the newest
# dispatched preparation run before it.
refresh_from=""
refresh_main=""
refresh_after=""

main_head() {
  # main's head commit on origin, or nothing and a recorded failure.
  local out code
  out=$(git ls-remote --exit-code origin refs/heads/main 2>"$round_errors.stderr"); code=$?
  [ $code -eq 0 ] || { unavailable git_unavailable "$code" "$round_errors.stderr"; return 1; }
  out="${out%%[[:space:]]*}"
  [[ "$out" =~ ^[a-f0-9]{40}$ ]] || return 1
  printf '%s\n' "$out"
}

main_check() {
  # The newest push Code quality run for main's exact head, as "<id> <status> <conclusion>" or "none".
  gh_query run list --workflow code-quality.yml --commit "$1" --event push \
    --json databaseId,headSha,status,conclusion,createdAt \
    --jq "[.[] | select(.headSha == \"$1\")] | max_by(.createdAt)
      | if . == null then \"none\" else \"\(.databaseId) \(.status) \(.conclusion)\" end"
}

preparation_dispatch() {
  # Without an argument, the id of the newest dispatched release preparation run (0 for none). With
  # one, the first dispatched run after that id, as "<id> <status> <conclusion>" or "none". Run ids
  # only grow, so this needs no clock.
  if [ $# -eq 0 ]; then
    gh_query run list --workflow release-preparation.yml --event workflow_dispatch --limit 1 \
      --json databaseId --jq '.[0].databaseId // 0'
    return
  fi
  gh_query run list --workflow release-preparation.yml --event workflow_dispatch --limit 20 \
    --json databaseId,status,conclusion \
    --jq "[.[] | select(.databaseId > $1)] | min_by(.databaseId)
      | if . == null then \"none\" else \"\(.databaseId) \(.status) \(.conclusion)\" end"
}

refresh_candidate() {
  # The candidate lacks current main. Preparation keeps an open candidate while main moves and
  # refreshes it only when dispatched (ADR-0712), and it admits a dispatch only for a main head whose
  # own Code quality run passed. So the wait dispatches it once, after that run passed, and then
  # waits on the head it makes (ADR-0750). Returns to keep waiting, or ends the wait.
  local number="$1" sha="$2" main check run id status conclusion after now
  if [ -n "$refresh_from" ]; then
    [ "$sha" = "$refresh_from" ] ||
      finish "PR #$number was refreshed to $sha, but main moved past $refresh_main again: run wait-release.sh release-pr again, which refreshes it once more" 3
    run=$(preparation_dispatch "$refresh_after") || return
    read -r id status conclusion <<<"$run"
    if [ "$run" = none ] || [ "$status" != completed ]; then
      [ "$run" = none ] && run="not started yet" || run="run $id $status/${conclusion:-}"
      last="PR #$number $sha: lacks current main; release preparation dispatched from main $refresh_main: $run"
      return
    fi
    case "$conclusion" in
      success) ;;
      # Its concurrency group keeps one pending run, so a preparation queued after it, such as
      # the workflow_run one for a newer main head, cancels it: main outran the refresh.
      cancelled) finish "release preparation run $id, dispatched to refresh PR #$number, was cancelled, as a newer preparation queued behind it does: run wait-release.sh release-pr again, which refreshes it once more" 3 ;;
      *) finish "release preparation run $id, dispatched to refresh PR #$number, failed: $status/${conclusion:-}" 1 ;;
    esac
    # The run may have pushed after this round read the head.
    now=$(gh_query pr view "$number" --json headRefOid --jq .headRefOid) || return
    [ "$now" = "$sha" ] || return
    finish "PR #$number $sha still lacks current main after release preparation run $id finished without refreshing it: read its admission step, which refuses a main head without a passed Code quality run" 3
  fi
  main=$(main_head) || { last="PR #$number $sha: lacks current main; main's head unknown"; return; }
  check=$(main_check "$main") || { last="PR #$number $sha: lacks current main; main $main Code quality unknown"; return; }
  read -r id status conclusion <<<"$check"
  if [ "$check" = none ] || [ "$status/${conclusion:-}" != completed/success ]; then
    # A failed main head is the main guard's to fix; its fix is a newer head this wait reads.
    [ "$check" = none ] && check="no run yet" || check="run $id $status/${conclusion:-}"
    last="PR #$number $sha: lacks current main; refresh waits for main $main Code quality to pass: $check"
    return
  fi
  after=$(preparation_dispatch) || return
  [[ "$after" =~ ^[0-9]+$ ]] || { last="PR #$number $sha: lacks current main; release preparation runs unknown"; return; }
  gh_query workflow run release-preparation.yml --ref main >/dev/null || return
  refresh_from="$sha"; refresh_main="$main"; refresh_after="$after"
  last="PR #$number $sha: lacks current main; dispatched release preparation from main $main"
}

release_pr_round() {
  # One round of the stage. Returning keeps waiting; a verdict ends the wait.
  local number sha fresh summary total pending bad runs prep
  # A failed query concludes nothing: an unreadable list is not "no release PR yet".
  number=$(gh_query pr list --head lervo/release-cli --state open --json number --jq '.[0].number // empty') \
    || return
  if [ -n "$number" ]; then
    sha=$(gh_query pr view "$number" --json headRefOid --jq .headRefOid) || return
    # A candidate that lacks current main is stale: refresh it rather than judging (and
    # merging) an older tree. 2026-11-28: #674 passed without #676.
    fresh=0; pr_fresh "$number" "$sha" || fresh=$?
    if [ "$fresh" -eq 3 ]; then last="PR #$number $sha: freshness unknown"; return; fi
    if [ "$fresh" -ne 0 ]; then refresh_candidate "$number" "$sha"; return; fi
    # Only the newest dispatch of each workflow counts; a retried candidate supersedes a failure.
    summary=$(gh_query run list --commit "$sha" --event workflow_dispatch --json name,status,conclusion,createdAt \
      --jq '[group_by(.name)[] | max_by(.createdAt)]
        | "\(length) \([.[]|select(.status!="completed")]|length) \([.[]|select(.conclusion!="success")]|length) \([.[]|"\(.name)=\(.status)/\(.conclusion)"]|join(", "))"') \
      || { last="PR #$number $sha: runs unknown"; return; }
    read -r total pending bad runs <<<"${summary:-0 0 0}"
    last="PR #$number $sha: ${runs:-}"
    if [ "$total" -gt 0 ] && [ "$pending" -eq 0 ]; then
      [ "$bad" -eq 0 ] && finish "candidate passed: $last" 0 || finish "candidate failed: $last" 1
    fi
  else
    prep=$(gh_query run list --workflow "CLI release preparation" --limit 1 --json status,conclusion --jq '.[0]|"\(.status)/\(.conclusion)"') \
      || return
    last="no release PR yet; preparation $prep"
    case "$prep" in completed/failure|completed/cancelled) finish "preparation failed: $prep" 1;; esac
  fi
}
