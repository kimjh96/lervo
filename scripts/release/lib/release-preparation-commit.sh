#!/usr/bin/env bash
# Shared release-preparation effects for the fallback release branch and prepared pull requests.
# Callers source this file under `set -euo pipefail`; every failure stops before any push.

release_bot_name='lervo-release[bot]'
release_bot_email='lervo-release[bot]@users.noreply.github.com'
release_prepare_subject='chore(cli): prepare release'

# What each release owns: the files its preparation writes, and every path its commit may change.
cli_release_files=(
  apps/cli/package.json
  apps/cli/release-artifact-manifest.json
  apps/cli/release-sbom.cdx.json
  pnpm-lock.yaml
)
cli_release_paths=("${cli_release_files[@]}" .changes/current-release.md '.changes/relint_*.yaml')
ade_release_files=(
  apps/ade/package.json
  apps/ade/src-tauri/tauri.conf.json
  apps/ade/Cargo.toml
  apps/ade/Cargo.lock
)
ade_release_paths=("${ade_release_files[@]}" .changes/ade/current-release.md '.changes/ade/relint_*.yaml')

# What each refusal of a preparation check says after its code: the meaning and the next step.
release_preparation_paths_unreadable='Git could not list what the preparation changed. Check that this checkout holds the source commit, then prepare the release again.'
release_preparation_path_unexpected='a release preparation may not change this file. Land that change on its own first.'
release_preparation_status_unreadable='Git could not say whether the worktree is clean. Run git status here and fix what it reports.'
release_preparation_uncommitted='the prepared commit leaves these files out. Commit or remove them.'
ade_release_check_failed='the ADE release files do not agree. Fix what the report below names, then prepare the release again.'
ade_release_intent_pending='the preparation left an ADE release intent unused. Prepare the ADE release again from this source.'

# Applies the exact approved plan through its owners and commits only release-owned paths.
release_preparation_commit() {
  local plan_id="$1"
  pnpm release:prepare --apply --approval "${plan_id}" --json
  git add "${cli_release_files[@]}" .changes
  git -c user.name="${release_bot_name}" -c user.email="${release_bot_email}" commit -m "${release_prepare_subject}"
  pnpm release:manifest:check
  pnpm release:sbom:check
}

# Proves the prepared HEAD against the completion base and leaves only release-owned changes.
release_preparation_verify() {
  local source_sha="$1" completion_base="$2"
  pnpm release:completion:check --base "${completion_base}" || return 1
  release_preparation_changes_verify "${source_sha}" "${cli_release_paths[@]}"
}

# Proves the prepared ADE HEAD: the ADE files agree, no ADE intent is left, and only ADE
# release-owned changes remain.
ade_preparation_verify() {
  local source_sha="$1" report
  report="$(pnpm --silent release:ade:check --json)" ||
    { printf 'ade_release_check_failed: %s\n%s\n' "${ade_release_check_failed}" "${report}" >&2; return 1; }
  [[ "${report}" =~ \"pending\":[[:space:]]*0[^0-9] ]] ||
    { printf 'ade_release_intent_pending: %s\n%s\n' "${ade_release_intent_pending}" "${report}" >&2; return 1; }
  release_preparation_changes_verify "${source_sha}" "${ade_release_paths[@]}"
}

# Refuses a prepared HEAD that changed a path matching none of the given patterns since its source,
# and a worktree that is not clean. Git's answers are read before they are judged: a loop over
# `< <(git diff ...)` and a `test -z "$(git status ...)"` both take a failed read for no change.
release_preparation_changes_verify() {
  local source_sha="$1" changed_paths changed_path pattern owned uncommitted
  shift
  changed_paths="$(git diff --name-only "${source_sha}" HEAD)" ||
    { echo "release_preparation_paths_unreadable: ${source_sha}: ${release_preparation_paths_unreadable}" >&2; return 1; }
  while IFS= read -r changed_path; do
    [ -n "${changed_path}" ] || continue
    owned=false
    for pattern in "$@"; do
      # shellcheck disable=SC2053 # The right side is a pattern on purpose.
      if [[ "${changed_path}" == ${pattern} ]]; then owned=true; fi
    done
    [ "${owned}" = true ] ||
      { echo "release_preparation_path_unexpected: ${changed_path}: ${release_preparation_path_unexpected}" >&2; return 1; }
  done <<<"${changed_paths}"
  uncommitted="$(git status --porcelain)" ||
    { echo "release_preparation_status_unreadable: ${release_preparation_status_unreadable}" >&2; return 1; }
  [ -z "${uncommitted}" ] ||
    { printf 'release_preparation_uncommitted: %s\n%s\n' "${release_preparation_uncommitted}" "${uncommitted}" >&2; return 1; }
}

# Prints the exact plan ID from `pnpm release:prepare --json` output and fails on anything else.
release_plan_id() {
  [[ "$1" =~ \"planId\":[[:space:]]*\"(relprep_[a-f0-9]{24})\" ]] ||
    { echo 'release_plan_invalid' >&2; return 1; }
  printf '%s' "${BASH_REMATCH[1]}"
}

# Prints the version that a package manifest names at a commit, and fails when it names none.
release_version_at() {
  local commit="$1" manifest="$2" content
  content="$(git show "${commit}:${manifest}")"
  [[ "${content}" =~ \"version\":[[:space:]]*\"([0-9]+\.[0-9]+\.[0-9]+)\" ]] ||
    { echo "release_version_unreadable: ${commit}:${manifest}" >&2; return 1; }
  printf '%s' "${BASH_REMATCH[1]}"
}

# Sets superseding_version to main's version when a release merged into main after the source, and to
# nothing otherwise. Main checks finish late, so the check of a commit from before a release merge can
# start a preparation after it. That source still names the previous version and holds the intent the
# release consumed, so it can only prepare the released version again. The check of the release merge,
# or of a newer commit, prepares the next release. A failed read stops the caller under `set -e`.
release_superseding_version() {
  local manifest="$1" source_version main_version
  superseding_version=''
  git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main
  source_version="$(release_version_at "${RELEASE_SOURCE_SHA}" "${manifest}")"
  main_version="$(release_version_at refs/remotes/origin/main "${manifest}")"
  if [ "${source_version}" != "${main_version}" ]; then superseding_version="${main_version}"; fi
}

# Dispatches one workflow for the exact prepared commit unless a successful or active dispatch for
# that commit on that branch already exists. Extra arguments are further workflow inputs.
release_dispatch_once() {
  local workflow="$1" branch="$2" commit="$3" runs total
  shift 3
  runs="$(gh api --method GET "repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}/runs" \
    -f head_sha="${commit}" -f event=workflow_dispatch -F per_page=100 \
    --jq '"total \(.total_count)", (.workflow_runs[] | select(.conclusion == "success" or .status == "queued" or .status == "in_progress" or .status == "waiting" or .status == "pending" or .status == "requested") | "\(.head_sha) \(.head_branch)")')"
  total="$(sed -n 's/^total //p' <<<"${runs}")"
  test "${total}" -le 100
  if ! grep -Fxq "${commit} ${branch}" <<<"${runs}"; then
    gh workflow run "${workflow}" --ref "${branch}" -f expected_sha="${commit}" "$@"
  fi
}

# Succeeds when a successful dispatched run of the workflow exists for that commit on that branch.
release_dispatch_succeeded() {
  local workflow="$1" branch="$2" commit="$3" runs
  runs="$(gh api --method GET "repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}/runs" \
    -f head_sha="${commit}" -f event=workflow_dispatch -F per_page=100 \
    --jq '"total \(.total_count)", (.workflow_runs[] | select(.conclusion == "success") | "\(.head_sha) \(.head_branch)")')"
  grep -Fxq "${commit} ${branch}" <<<"${runs}"
}

# Sets candidate_failed=true when the newest completed dispatched run of a verifying workflow for
# that commit on that branch failed: Code quality and the CLI release matrix unless further arguments
# name others, as the ADE candidate names only Code quality. Keeping such a candidate only dispatches
# the same failing commit again: 8cce10f16 failed five times on a smoke bug main had fixed
# (pli_5d0fb08e). A cancelled run is no verdict, and a failed query stops the caller under `set -e`.
release_candidate_failed() {
  local branch="$1" commit="$2" workflow runs newest
  shift 2
  [ "$#" -gt 0 ] || set -- code-quality.yml cli-release-matrix.yml
  candidate_failed=false
  for workflow in "$@"; do
    runs="$(gh api --method GET "repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}/runs" \
      -f head_sha="${commit}" -f event=workflow_dispatch -f status=completed -F per_page=100 \
      --jq '.workflow_runs[] | "\(.head_branch) \(.conclusion)"')"
    newest="$(awk -v branch="${branch}" '$1 == branch { print $2; exit }' <<<"${runs}")"
    case "${newest}" in
      failure | timed_out | startup_failure) candidate_failed=true ;;
    esac
  done
}

# Dispatches full Code quality for the exact prepared commit. The CLI release matrix keeps the
# release subjects that the tag later publishes, so it also runs before merge, but only after Code
# quality passed on the commit (ADR-0593): Code quality's release-matrix job starts it. When a
# successful Code quality run for the commit already exists, no new run would start it, so it starts
# here.
release_verification_dispatch() {
  local branch="$1" commit="$2" base="$3"
  release_dispatch_once code-quality.yml "${branch}" "${commit}" -f base_sha="${base}"
  if release_dispatch_succeeded code-quality.yml "${branch}" "${commit}"; then
    release_dispatch_once cli-release-matrix.yml "${branch}" "${commit}"
  fi
}
