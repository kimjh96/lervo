# shellcheck shell=bash
# The release-pr stage of wait-release.sh, which sources this file: it judges the fallback
# lervo/release-cli candidate as it is. A candidate that lacks current main is judged too: it is
# tagged before it merges, so it never needs main's newer commits, and they wait for the next
# release (ADR-0767). It uses the caller's helpers (gh_query, finish, pin_instruction,
# starved_rerun) and sets its `last` line.

release_pr_round() {
  # One round of the stage. Returning keeps waiting; a verdict ends the wait.
  local number sha summary total pending bad ids runs prep id code rerun="" unread=""
  # A failed query concludes nothing: an unreadable list is not "no release PR yet".
  number=$(gh_query pr list --head lervo/release-cli --state open --json number --jq '.[0].number // empty') \
    || return
  if [ -n "$number" ]; then
    sha=$(gh_query pr view "$number" --json headRefOid --jq .headRefOid) || return
    # Only the newest dispatch of each workflow counts; a retried candidate supersedes a failure. The
    # ids of runs that did not succeed sit before the names, which contain spaces; "-" stands for none.
    summary=$(gh_query run list --commit "$sha" --event workflow_dispatch --json databaseId,name,status,conclusion,createdAt \
      --jq '[group_by(.name)[] | max_by(.createdAt)]
        | "\(length) \([.[]|select(.status!="completed")]|length) \([.[]|select(.conclusion!="success")]|length) \([.[]|select(.conclusion!="success")|.databaseId|tostring] | if length == 0 then "-" else join(",") end) \([.[]|"\(.name)=\(.status)/\(.conclusion)"]|join(", "))"') \
      || { last="PR #$number $sha: runs unknown"; return; }
    read -r total pending bad ids runs <<<"${summary:-0 0 0 -}"
    last="PR #$number $sha: ${runs:-}"
    if [ "$total" -gt 0 ] && [ "$pending" -eq 0 ]; then
      [ "$bad" -eq 0 ] && finish "candidate passed: $last; $(pin_instruction "$number" "$sha" cli)" 0
      # A run that failed only because no runner took its jobs says nothing about the candidate.
      for id in ${ids//,/ }; do
        starved_rerun "$id"; code=$?
        case $code in
          0) rerun="$rerun $id";;
          2) unread="$unread $id";;
          *) finish "candidate failed: $last" 1;;
        esac
      done
      [ -n "$rerun" ] && last="$last; no runner took the unfinished jobs of run(s)$rerun; rerun $reruns"
      [ -n "$unread" ] && last="$last; jobs of run(s)$unread could not be read"
    fi
  else
    prep=$(gh_query run list --workflow "$release_preparation_name" --limit 1 --json status,conclusion --jq '.[0]|"\(.status)/\(.conclusion)"') \
      || return
    last="no release PR yet; preparation $prep"
    case "$prep" in completed/failure|completed/cancelled) finish "preparation failed: $prep" 1;; esac
  fi
}
