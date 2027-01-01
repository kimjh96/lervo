#!/usr/bin/env bash
# Waits for one release stage and always exits: 0 success, 1 failure, 2 timeout, 3 stale.
# Usage:
#   wait-release.sh pr <number> [timeout-seconds]   PR release preparation, then verification of the
#                                                   current head; a head whose tip is the bot's CLI
#                                                   or ADE preparation is judged as it is and tagged
#                                                   before it merges (ADR-0767, ADR-0788), and any
#                                                   other head that carries a release preparation
#                                                   must contain main
#   wait-release.sh release-pr [timeout-seconds]     fallback lervo/release-cli PR and its candidate CI,
#                                                   judged as it is and tagged before it merges
#   wait-release.sh tag <version> [timeout-seconds]  tag v<version>, its CLI release matrix (any event), and the GitHub Release
#                                                   with its verified release subjects attached; a
#                                                   pinned request that ended without the tag fails
#                                                   it with release_tag_request_ended (ADR-1003)
# In every stage, a run whose only unsuccessful jobs are ones GitHub cancelled before any runner took
# them is rerun up to WAIT_RELEASE_RERUNS (default 3) times per wait instead of failing it.
# Every stage is judged at least once, so a timeout of 0 judges it exactly once.
# A gh or git query that fails is reported as unavailable, never read as an empty answer: the round
# concludes nothing, repeated failures print `gh_unavailable: <first stderr line>` to stderr and back
# off up to 8 poll intervals, and a timeout names a failure of its last round.
# Only gh with its built-in --jq and `git ls-remote origin` are needed,
# so the script behaves the same on every host. Run it from the repository directory.
set -u
stage="${1:?stage}"; shift
case "$stage" in pr|tag) target="${1:?target}"; shift;; *) target="";; esac
if [ "$stage" = pr ] && ! [[ "$target" =~ ^[1-9][0-9]*$ ]]; then echo "invalid PR number: $target"; exit 1; fi
deadline=$(( $(date +%s) + ${1:-2700} ))
poll="${WAIT_RELEASE_POLL_SECONDS:-30}"
last="starting"
# The file that holds the CLI version.
cli_manifest="apps/cli/package.json"
# The workflow that prepares and tags a CLI release: its name, and the command that starts it.
release_preparation_name="CLI release preparation"
release_preparation_start="gh workflow run release-preparation.yml --ref main"
reruns=0
failures=0
failure=""
# Queries run in command substitutions, so they report failures through a file the loop reads.
round_errors=$(mktemp) || { echo "cannot create a temporary file"; exit 1; }
trap 'rm -f "$round_errors" "$round_errors.stderr"' EXIT
finish() {
  if [ "$2" -eq 2 ] && [ -n "$failure" ]; then echo "$1; last query failure: $failure"; else echo "$1"; fi
  exit "$2"
}

unavailable() {
  # Records why a query failed: label, exit status, and the stderr file it wrote.
  local line; line=$(head -n 1 "$3" 2>/dev/null)
  printf '%s: %s\n' "$1" "${line:-exited $2}" >"$round_errors"
}

gh_query() {
  # Prints gh's answer, or records the failure and returns non-zero. With --output-decides, any
  # printed answer counts, because gh pr checks exits non-zero when a check failed or is pending.
  local decides="" out status
  [ "$1" = --output-decides ] && { decides=1; shift; }
  out=$(gh "$@" 2>"$round_errors.stderr"); status=$?
  if [ $status -ne 0 ] && { [ -z "$decides" ] || [ -z "$out" ]; }; then
    # gh pr checks reports a head without any check this way; that is an empty answer.
    if [ -n "$decides" ] && grep -q '^no checks reported' "$round_errors.stderr"; then return 1; fi
    unavailable gh_unavailable "$status" "$round_errors.stderr"
    return 1
  fi
  printf '%s\n' "$out"
}

cli_version_at() {
  # Prints the CLI version a branch or commit holds on GitHub.
  gh_query api "repos/{owner}/{repo}/contents/$cli_manifest?ref=$1" \
    --jq '.content | gsub("\n"; "") | @base64d | fromjson | .version'
}

pause() {
  # Ends a round. A round with a failed query backs off and, from the second one in a row, says why.
  local factor=1 i
  if [ -s "$round_errors" ]; then
    failure=$(head -n 1 "$round_errors"); : >"$round_errors"
    failures=$((failures + 1))
    factor=$(( failures >= 4 ? 8 : 1 << (failures - 1) ))
    [ "$failures" -ge 2 ] && echo "$stage${target:+ $target}: $failure ($failures rounds in a row; next poll in ${factor}x${poll}s)" >&2
  else
    # A recovered query no longer explains the state, so a timeout does not report it.
    failures=0
    failure=""
  fi
  for ((i = 0; i < factor; i++)); do
    [ "$(date +%s)" -lt "$deadline" ] || break
    sleep "$poll"
  done
}

starved_rerun() {
  # GitHub cancels a job that waited about 15 minutes for a runner. Such a job has no runner and no
  # steps, which says nothing about the release, yet its run concludes `failure` when other jobs
  # succeeded and `cancelled` otherwise. So a completed run that did not succeed is rerun instead
  # of judged when every job of its latest attempt that neither succeeded nor was skipped is such a
  # cancel, at most WAIT_RELEASE_RERUNS (default 3) times per wait. 0 rerun, 1 judged as failed
  # (another job failed, or the reruns are spent), 2 the jobs could not be read.
  local run_id="${1:-}" counts unsuccessful unassigned
  [[ "$run_id" =~ ^[0-9]+$ ]] && [ "$reruns" -lt "${WAIT_RELEASE_RERUNS:-3}" ] || return 1
  counts=$(gh_query api "repos/{owner}/{repo}/actions/runs/$run_id/jobs?per_page=100" \
    --jq '[.jobs[] | select(.conclusion != "success" and .conclusion != "skipped")] | "\(length) \([.[] | select(.conclusion == "cancelled" and (.runner_name // "") == "" and (.steps | length) == 0)] | length)"') || return 2
  read -r unsuccessful unassigned <<<"$counts"
  [[ "${unsuccessful:-}" =~ ^[1-9][0-9]*$ ]] && [ "$unsuccessful" = "${unassigned:-}" ] || return 1
  gh run rerun "$run_id" --failed >/dev/null 2>&1 || finish "run $run_id: rerun failed" 1
  reruns=$((reruns + 1))
  # The rerun leaves no other trace of this wait, so say what was rerun and why.
  echo "$stage${target:+ $target}: reran run $run_id ($reruns of ${WAIT_RELEASE_RERUNS:-3}): its unsuccessful jobs ($unsuccessful) never got a runner" >&2
}

pr_checks() {
  # gh exits non-zero when a check failed, so judge what it printed rather than its status. A check
  # the base branch requires counts only once it reported and passed: early in a run the list holds
  # only the checks that started, and each of them can have passed. On 2026-12-06 #1307 passed with
  # Conventional Commits and GitGuardian alone, before Code quality had started.
  local checks bucket name total=0 pending=0 failed=0 base required settled="" context missing=""
  base=$(gh_query pr view "$1" --json baseRefName --jq .baseRefName) || return 3
  # Branch protection and rulesets can each require checks; both are read, and an unreadable one
  # concludes nothing.
  required=$(gh_query api "repos/{owner}/{repo}/branches/$base" \
    --jq '.protection.required_status_checks.contexts[]?') || return 3
  required="$required"$'\n'$(gh_query api "repos/{owner}/{repo}/rules/branches/$base" \
    --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context') || return 3
  # One read decides the round, so the counts and the required checks judge the same moment. A run
  # whose own CI verification passed already judged its cancelled jobs, as when a base change
  # cancelled a pull request run and holds the required check itself (ADR-0783), so those cancels
  # are left out. A cancel from any other run still fails the head.
  checks=$(gh_query --output-decides pr checks "$1" --json name,bucket,link --jq '
    def run: (.link // "") | capture("/actions/runs/(?<id>[0-9]+)").id;
    [.[] | select(.name == "CI verification (lervo-ci-v1)" and .bucket == "pass") | run] as $judged
    | .[] | select(.bucket != "cancel" or ([run] as $r | $r == [] or ($r - $judged) != []))
    | "\(.bucket)\t\(.name)"') || return 3
  last=""
  while IFS=$'\t' read -r bucket name; do
    [ -n "$bucket" ] || continue
    total=$((total + 1))
    case "$bucket" in
      pending) pending=$((pending + 1)) ;;
      fail | cancel) failed=$((failed + 1)) ;;
    esac
    # GitHub lets a required check that its condition skipped count as passed, so a merge is not
    # refused for it, and the wait does not hold out for it either.
    case "$bucket" in pass | skipping) settled="$settled$name"$'\n' ;; esac
    [ "$bucket" = skipping ] || last="$last${last:+, }$name=$bucket"
  done <<<"$checks"
  [ "$total" -gt 0 ] && [ "$pending" -eq 0 ] || return 3
  [ "$failed" -eq 0 ] || return 1
  while IFS= read -r context; do
    [ -z "$context" ] || grep -Fxq -- "$context" <<<"$settled" || missing="$missing${missing:+, }$context"
  done <<<"$required"
  [ -z "$missing" ] && return 0
  last="$last; waiting for required check(s) on $base: $missing"
  return 3
}

preparation_run() {
  # The newest non-skipped run of one release-in-pull-request workflow for this PR; other labels skip.
  gh_query run list --workflow "$1" --limit 50 --json displayTitle,status,conclusion,createdAt \
    --jq "[.[] | select(.displayTitle == \"$2\" and .conclusion != \"skipped\")]
      | max_by(.createdAt) | if . == null then \"none\" else \"\(.status)/\(.conclusion)\" end"
}

pr_preparation() {
  # Only the CLI prepares inside a pull request. The ADE prepares on its own lervo/release-ade
  # branch from main, so no workflow prepares it in this PR (ADR-0803).
  preparation_run release-pull-request.yml "Prepare release in PR #$1"
}

pr_fresh() {
  # Whether the observed head may be judged against its base: 0 yes, 1 it is stale, 3 unknown. The
  # caller passes the head it observed so freshness and verification judge the same commit.
  # A head that carries a CLI or ADE release preparation must contain current main: the
  # preparation was verified on its base, and main checks the release metadata exactly after a
  # release merge (ADR-0572, ADR-0725 decision 3). The caller exempts the bot's CLI and ADE
  # preparations, which are tagged before they merge (ADR-0767, ADR-0788). Any other head is judged on the
  # base it has (ADR-0725 decision 2): main's own full check decides after the merge, and the guard
  # marks a red main. Requiring current main there starved pull requests while main moved, and main
  # gained nothing for it: a pull request run that tests only what it affects publishes no tests
  # receipt for main to reuse (ADR-0746).
  local base compared status releases
  base=$(gh_query pr view "$1" --json baseRefName --jq .baseRefName) || return 3
  compared=$(gh_query api "repos/{owner}/{repo}/compare/$base...$2" \
    --jq '"\(.status) \([.commits[] | select(.commit.message | test("^chore\\((cli|ade)\\): prepare release"))] | length)"') \
    || return 3
  read -r status releases <<<"$compared"
  case "$status" in ahead|identical) return 0;; behind|diverged) ;; *) return 3;; esac
  [[ "${releases:-}" =~ ^[0-9]+$ ]] || return 3
  [ "$releases" -gt 0 ] && return 1 || return 0
}

# The release-pr stage lives beside this file; it shares the helpers above.
# shellcheck source=wait-release-candidate.sh
source "$(dirname "${BASH_SOURCE[0]}")/wait-release-candidate.sh" || { echo "cannot load wait-release-candidate.sh"; exit 1; }
# shellcheck source=wait-release-tag-request.sh
source "$(dirname "${BASH_SOURCE[0]}")/wait-release-tag-request.sh" || { echo "cannot load wait-release-tag-request.sh"; exit 1; }

pr_prepared() {
  # A release-in-pull-request workflow's own commit; its verification is a dispatched run. 0 the CLI
  # preparation, 4 the ADE preparation (ADR-0803), 1 neither, 3 unknown.
  local who; who=$(gh_query api "repos/{owner}/{repo}/commits/$1" \
    --jq '"\(.commit.author.name)|\(.commit.message | split("\n")[0])"') || return 3
  case "$who" in
    "lervo-release[bot]|chore(cli): prepare release") return 0;;
    "lervo-release[bot]|chore(ade): prepare release") return 4;;
    *) return 1;;
  esac
}

land_instruction() {
  # The landing queue merges, so that no merge beside it throws away the check of an open landing.
  echo "node scripts/quality/landing.mjs land --pull-request $1 --head $2 --review <the record that approved it>"
}

pin_instruction() {
  # A passed CLI or ADE preparation, which pr_prepared read as $3, is tagged before it merges, so
  # main never waits for its tag and a head behind main still merges as the bytes its runs verified
  # (ADR-0767, ADR-0788).
  case $3 in
    cli) echo "tag it before it merges, once its review approves head $2: $release_preparation_start -f pull_request=$1 -f head=$2, then wait-release.sh tag <the version in its $cli_manifest>, then $(land_instruction "$1" "$2")";;
    *) echo "tag it before it merges, once its review approves head $2: gh workflow run ade-release.yml --ref main -f pull_request=$1 -f head=$2, wait for that run to pass and tag ade-v<the version in its apps/ade/package.json>, then $(land_instruction "$1" "$2")";;
  esac
}

stale_instruction() {
  # A stale head's tip is neither bot preparation, which is judged as it is: a preparation committed
  # by hand or a review fix pushed on the bot's preparation sits on an intent already consumed, so
  # a preparation workflow would stop on the missing intent and only updating the branch refreshes
  # it (ADR-0803).
  echo "run 'gh pr update-branch $1', since its tip is no release preparation of the bot"
}

pr_dispatched() {
  # Dispatched runs are not pull-request checks: judge the newest Code quality dispatch for this
  # exact head, never one for an older commit. 0 passed, 1 failed, 3 pending, 4 none exists.
  local sha="$1" run id status conclusion aggregate
  run=$(gh_query run list --workflow code-quality.yml --commit "$sha" --event workflow_dispatch \
    --json databaseId,headSha,status,conclusion,createdAt \
    --jq "[.[] | select(.headSha == \"$sha\")] | max_by(.createdAt)
      | if . == null then \"none\" else \"\(.databaseId) \(.status) \(.conclusion)\" end") || return 3
  [ "$run" = none ] && return 4
  read -r id status conclusion <<<"$run"
  [[ "${id:-}" =~ ^[0-9]+$ ]] || return 3
  last="Code quality run $id for $sha: $status/${conclusion:-}"
  [ "$status" = completed ] || return 3
  [ "$conclusion" = success ] || return 1
  aggregate=$(gh_query run view "$id" --json jobs \
    --jq '[.jobs[] | select(.name == "CI verification (lervo-ci-v1)" and .conclusion == "success")] | length') || return 3
  [ "${aggregate:-0}" -gt 0 ] && return 0 || return 1
}

pr_matrix() {
  # A prepared head also needs its own dispatched CLI release matrix, because the tag publishes the
  # release subjects that run verified. 0 passed, 1 failed, 3 pending, not dispatched yet, or rerun
  # because no runner took its jobs.
  local sha="$1" run id status conclusion
  run=$(gh_query run list --workflow cli-release-matrix.yml --commit "$sha" --event workflow_dispatch \
    --json databaseId,headSha,status,conclusion,createdAt \
    --jq "[.[] | select(.headSha == \"$sha\")] | max_by(.createdAt)
      | if . == null then \"none\" else \"\(.databaseId) \(.status) \(.conclusion)\" end") || return 3
  # A head prepared before preparation dispatched the matrix never gets one by waiting.
  if [ "$run" = none ]; then
    last="$last; waiting for its dispatched CLI release matrix run; if none starts, rerun release preparation (gh workflow run release-pull-request.yml -f pull_request=$target), which dispatches the missing matrix without a new commit"
    return 3
  fi
  read -r id status conclusion <<<"$run"
  [[ "${id:-}" =~ ^[0-9]+$ ]] || return 3
  last="$last; CLI release matrix run $id: $status/${conclusion:-}"
  [ "$status" = completed ] || return 3
  [ "$conclusion" = success ] && return 0
  starved_rerun "$id"
  case $? in
    0) last="$last; no runner took its unfinished jobs; rerun $reruns"; return 3;;
    2) last="$last; its jobs could not be read"; return 3;;
  esac
  return 1
}

main_released() {
  # An unprepared pull request verifies release metadata in generated mode even while main's CLI
  # version is untagged (ADR-0588), but main checks it exactly until the tag exists. A merge in that
  # window could fail main and block the tag, so a passed head waits for the tag. 0 tagged, 3 not
  # yet or unknown.
  local base version code
  base=$(gh_query pr view "$1" --json baseRefName --jq .baseRefName) || return 3
  version=$(cli_version_at "$base") || return 3
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { last="$last; $base CLI version unknown"; return 3; }
  git ls-remote --exit-code --tags origin "refs/tags/v$version" >/dev/null 2>"$round_errors.stderr"; code=$?
  case $code in
    0) return 0;;
    2) last="$last; waiting for v$version, the release on $base, before a merge; if that release is abandoned, rerun release preparation ($release_preparation_start) or decide to merge from the GitHub interface";;
    *) unavailable git_unavailable "$code" "$round_errors.stderr"; last="$last; v$version on origin unknown";;
  esac
  return 3
}

pr_verified() {
  # A dispatch for the exact head decides; a prepared head waits for one, and a CLI-prepared head also
  # for its release matrix; otherwise PR checks decide. A passed head without a CLI preparation also
  # waits for main's release tag. The ADE preparation publishes no CLI release subjects, so it needs
  # no matrix (ADR-0803).
  local head="$2" code matrix
  pinned=""
  pr_dispatched "$head"; code=$?
  if [ $code -eq 4 ]; then
    pr_prepared "$head"; code=$?
    case $code in
      0|4) last="prepared head $head: waiting for its dispatched Code quality run"; return 3;;
      1) pr_checks "$1"; code=$?
        # ADR-0690: these checks ran the tests even when the head adds release intent.
        [ $code -eq 0 ] && { main_released "$1"; return $?; }
        return $code;;
      *) last="head $head author unknown"; return 3;;
    esac
  fi
  pr_prepared "$head"
  case $? in
    0) pinned=cli;;
    4) pinned=ade; [ $code -eq 0 ] && { main_released "$1"; return $?; }; return $code;;
    1) [ $code -eq 0 ] && { main_released "$1"; return $?; }; return $code;;
    *) last="head $head author unknown"; return 3;;
  esac
  # A failed Code quality fails the head, so its matrix is neither judged nor rerun.
  [ $code -eq 1 ] && return 1
  pr_matrix "$head"; matrix=$?
  [ $matrix -eq 1 ] && return 1
  if [ $code -eq 0 ] && [ $matrix -eq 0 ]; then return 0; fi
  return 3
}

# Judge the stage at least once, so a timeout always reports an observed state, even when the
# whole-second deadline has already passed by the time the loop starts.
judged=""
while [ -z "$judged" ] || [ "$(date +%s)" -lt "$deadline" ]; do
  judged=1
  case "$stage" in
    pr)
      prep=$(pr_preparation "$target") || prep="unknown"
      case "$prep" in
        completed/success|none) ;;
        completed/*) finish "PR #$target release preparation failed: $prep" 1;;
        *) last="release preparation ${prep:-unknown}"; pause; continue;;
      esac
      head=$(gh_query pr view "$target" --json headRefOid --jq .headRefOid)
      [[ "$head" =~ ^[a-f0-9]{40}$ ]] || { last="head unknown"; pause; continue; }
      pr_fresh "$target" "$head"; code=$?
      [ $code -eq 3 ] && { last="freshness unknown"; pause; continue; }
      if [ $code -eq 1 ]; then
        # The way back depends on the tip, so an unread tip is read again like any unknown state.
        pr_prepared "$head"; code=$?
        [ $code -eq 3 ] && { last="stale head $head: tip author unknown"; pause; continue; }
        # The bot's CLI and ADE preparations are tagged before they merge, so they are judged
        # without current main; main's newer commits wait for the next release (ADR-0767, ADR-0788).
        [ $code -eq 0 ] || [ $code -eq 4 ] ||
          finish "PR #$target head carries a release preparation but does not contain current main: $(stale_instruction "$target"), then wait again" 3
      fi
      pr_verified "$target" "$head"; code=$?
      # A head that moved during the checks was not the one judged: judge the new head next round.
      now=$(gh_query pr view "$target" --json headRefOid --jq .headRefOid)
      [ "$now" = "$head" ] || { last="head moved from $head to ${now:-unknown}"; pause; continue; }
      if [ $code -eq 0 ]; then
        [ -n "$pinned" ] && finish "PR #$target passed at $head; $(pin_instruction "$target" "$head" "$pinned"): $last" 0
        finish "PR #$target passed at $head (land it with: $(land_instruction "$target" "$head")): $last" 0
      fi
      [ $code -eq 1 ] && finish "PR #$target failed: $last" 1
      ;;
    release-pr) release_pr_round;;
    tag)
      tag="v$target"
      # ls-remote --exit-code exits 2 only when origin answered without the tag.
      git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>"$round_errors.stderr"; code=$?
      if [ $code -eq 0 ]; then
        matrix=$(gh_query run list --workflow "CLI release matrix" --branch "$tag" --limit 1 --json status,conclusion,databaseId --jq '.[0]|"\(.status)/\(.conclusion) \(.databaseId)"') \
          || { pause; continue; }
        read -r run run_id <<<"$matrix"
        last="$tag matrix $run"
        case "$run" in
          completed/success)
            # The release counts only once every verified subject is attached, so hosts can fetch it.
            release=$(gh_query release view "$tag" --json isDraft,assets \
              --jq '"\(.isDraft) \([.assets[].name] | sort | join(","))"') || { pause; continue; }
            expected="false lervo-cli-$target.tgz,release-artifact-manifest.json,release-sbom.cdx.json,release-subjects.json"
            [ "$release" = "$expected" ] && finish "$tag released: matrix success, release published with verified subjects" 0
            last="$tag matrix success; release draft and assets: ${release:-unknown}";;
          completed/*)
            starved_rerun "${run_id:-}"
            case $? in
              0) last="$tag matrix run $run_id $run: no runner took its unfinished jobs; rerun $reruns";;
              2) last="$tag matrix run $run_id $run; its jobs could not be read";;
              *) finish "$tag matrix failed: $run" 1;;
            esac;;
        esac
      elif [ $code -eq 2 ]; then
        tag_request_round
      else
        unavailable git_unavailable "$code" "$round_errors.stderr"
        last="$tag on origin unknown"
      fi
      ;;
    *) finish "unknown stage: $stage" 1;;
  esac
  pause
done
finish "TIMEOUT $stage $target: $last" 2
