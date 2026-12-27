# shellcheck shell=bash
# The tag stage of wait-release.sh, which sources this file, reads the pinned tag request here while
# the tag is absent. A request that ended without its tag never makes one, so the wait ends with
# that reason instead of waiting out its time (ADR-1003). It uses the caller's helpers (gh_query,
# cli_version_at, finish), `target` and `release_preparation_*`, and sets its `last` line.

# The start of the run name release-preparation.yml gives a pinned request; "<number> at <head>"
# follows it. YAML cannot read this value, so release-preparation-workflow.test.mjs fails when the
# workflow's name does not start with it.
tag_request_title="$release_preparation_name pinned to PR #"
# How many of the newest dispatched runs a round looks through for the request.
tag_request_runs_read=20
# The request that had ended without its tag when the last round read it.
tag_request_ended=""
# Heads already read as preparing another version. A commit's version never changes, so each costs
# one request per wait.
tag_request_other_heads=" "

tag_request_round() {
  # One round without the tag. Returning keeps waiting; a request seen ended twice ends the wait: a
  # request dispatched again just before the wait can be listed after the ended one.
  local requests run_id state number head version seen="$tag_request_ended"
  tag_request_ended=""
  last="v$target not pushed yet"
  requests=$(gh_query run list --workflow "$release_preparation_name" --event workflow_dispatch --limit "$tag_request_runs_read" \
    --json databaseId,displayTitle,status,conclusion \
    --jq ".[] | select(.displayTitle | startswith(\"$tag_request_title\")) | \"\(.databaseId) \(.status)/\(.conclusion) \(.displayTitle | ltrimstr(\"$tag_request_title\") | sub(\" at \"; \" \"))\"") \
    || { last="$last; its tag request is unknown"; return; }
  # Newest first. The newest request whose head prepares this version decides; one for another
  # release says nothing here.
  while read -r run_id state number head; do
    [[ "$head" =~ ^[a-f0-9]{40}$ ]] || continue
    [[ "$tag_request_other_heads" == *" $head "* ]] && continue
    version=$(cli_version_at "$head") || { last="$last; its tag request is unknown"; return; }
    [ "$version" = "$target" ] || { tag_request_other_heads+="$head "; continue; }
    last="$last; its request, run $run_id, is $state"
    case "$state" in
      completed/success) ;;
      completed/*)
        [ "$seen" = "$run_id" ] &&
          finish "release_tag_request_ended: v$target has no tag, because its request, run $run_id, ended as ${state#completed/}. Read why with gh run view $run_id. If PR #$number is still to be released at $head, request the tag again: $release_preparation_start -f pull_request=$number -f head=$head" 1
        tag_request_ended="$run_id";;
    esac
    return
  done <<<"$requests"
  last="$last; no tag request for it is listed"
}
