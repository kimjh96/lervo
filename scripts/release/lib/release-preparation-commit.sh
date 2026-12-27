#!/usr/bin/env bash
# Shared release-preparation effects for the fallback release branch and prepared pull requests.
# Callers source this file under `set -euo pipefail`; every failure stops before any push.

release_bot_name='lervo-release[bot]'
release_bot_email='lervo-release[bot]@users.noreply.github.com'
release_prepare_subject='chore(cli): prepare release'

# What each refusal of release_preparation_verify says after its code: the meaning and the next step.
release_preparation_paths_unreadable='Git could not list what the preparation changed. Check that this checkout holds the source commit, then prepare the release again.'
release_preparation_path_unexpected='a release preparation may not change this file. Land that change on its own first.'
release_preparation_status_unreadable='Git could not say whether the worktree is clean. Run git status here and fix what it reports.'
release_preparation_uncommitted='the prepared commit leaves these files out. Commit or remove them.'

# Applies the exact approved plan through its owners and commits only release-owned paths.
release_preparation_commit() {
  local plan_id="$1"
  pnpm release:prepare --apply --approval "${plan_id}" --json
  git add apps/cli/package.json apps/cli/release-artifact-manifest.json apps/cli/release-sbom.cdx.json pnpm-lock.yaml .changes
  git -c user.name="${release_bot_name}" -c user.email="${release_bot_email}" commit -m "${release_prepare_subject}"
  pnpm release:manifest:check
  pnpm release:sbom:check
}

# Proves the prepared HEAD against the completion base, changes nothing beyond release-owned paths
# relative to its source, and leaves a clean worktree. Git's answers are read before they are judged:
# a loop over `< <(git diff ...)` and a `test -z "$(git status ...)"` both take a failed read for no
# change.
release_preparation_verify() {
  local source_sha="$1" completion_base="$2" changed_paths uncommitted
  pnpm release:completion:check --base "${completion_base}" || return 1
  changed_paths="$(git diff --name-only "${source_sha}" HEAD)" ||
    { echo "release_preparation_paths_unreadable: ${source_sha}: ${release_preparation_paths_unreadable}" >&2; return 1; }
  while IFS= read -r changed_path; do
    case "${changed_path}" in
      '') ;;
      apps/cli/package.json|apps/cli/release-artifact-manifest.json|apps/cli/release-sbom.cdx.json|pnpm-lock.yaml|.changes/current-release.md|.changes/relint_*.yaml) ;;
      *) echo "release_preparation_path_unexpected: ${changed_path}: ${release_preparation_path_unexpected}" >&2; return 1 ;;
    esac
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
