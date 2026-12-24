#!/usr/bin/env bash
# Opens or refreshes the one ADE release pull request from main's pending ADE intents (ADR-0803), as
# reconcile-release-candidate.sh does for the CLI (ADR-0712). The fixed branch lervo/release-ade gets
# one bot-authored `chore(ade): prepare release` commit on the main commit whose push Code quality
# passed, and full Code quality is dispatched for that exact commit, because the workflow token's
# push starts no pull_request run. ADE preparation writes only version files and notes, so nothing
# is built here and no CLI release matrix runs (ADR-0749).
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"

ade_branch='lervo/release-ade'
ade_prepare_subject='chore(ade): prepare release'

fail() {
  echo "$1" >&2
  exit 1
}

# Proves the prepared HEAD: the ADE files agree and no ADE intent is left, nothing beyond ADE
# release paths changed relative to the source, and the worktree is clean.
ade_preparation_verify() {
  local source_sha="$1" report
  report="$(pnpm --silent release:ade:check)" || { echo "${report}" >&2; return 1; }
  [[ "${report}" == *"; 0 intent(s) pending." ]] || fail 'ade_release_intent_pending'
  while IFS= read -r changed_path; do
    case "${changed_path}" in
      apps/ade/package.json|apps/ade/src-tauri/tauri.conf.json|apps/ade/Cargo.toml|apps/ade/Cargo.lock|.changes/ade/current-release.md|.changes/ade/relint_*.yaml) ;;
      *) echo "Unexpected ADE release preparation path: ${changed_path}" >&2; return 1 ;;
    esac
  done < <(git diff --name-only "${source_sha}" HEAD)
  test -z "$(git status --porcelain)"
}

# Admission already found that main contains RELEASE_SOURCE_SHA and that its check passed
# (ADR-0712). Main is read again only for a release that merged after that source.
if ! compgen -G '.changes/ade/*.yaml' > /dev/null; then
  echo 'disposition=no_intent' >>"${GITHUB_OUTPUT}"
  exit 0
fi
previous_sha="$(git ls-remote --heads origin "refs/heads/${ade_branch}" | cut -f1)"
open_pr_number="$(gh pr list --base main --head "${ade_branch}" --state open --json number --jq '.[0].number // empty')"
# An open candidate stays while main moves, under the CLI candidate's rules (ADR-0712): ADE intent
# merged after its preparation waits for the next release, and only a dispatched run, a source main
# no longer contains, a conflict, or a failed verification of the candidate with a newer source
# refreshes it. Only Code quality verifies an ADE candidate.
if [ -n "${open_pr_number}" ] && [ -n "${previous_sha}" ] && [ "${GITHUB_EVENT_NAME:-}" != workflow_dispatch ]; then
  git fetch origin "${previous_sha}"
  candidate_source="$(git rev-parse "${previous_sha}^")"
  mergeable="$(gh pr view "${open_pr_number}" --json mergeable --jq .mergeable)"
  release_candidate_failed "${ade_branch}" "${previous_sha}" code-quality.yml
  if [ "${mergeable}" != CONFLICTING ] &&
    { git merge-base --is-ancestor "${RELEASE_SOURCE_SHA}" "${candidate_source}" ||
      { [ "${candidate_failed}" = false ] &&
        git merge-base --is-ancestor "${candidate_source}" "${RELEASE_SOURCE_SHA}"; }; }; then
    echo "ADE release pull request #${open_pr_number} keeps its candidate prepared from ${candidate_source}."
    release_dispatch_once code-quality.yml "${ade_branch}" "${previous_sha}" -f base_sha="${candidate_source}"
    echo 'disposition=release_pr_kept' >>"${GITHUB_OUTPUT}"
    exit 0
  fi
fi
release_superseding_version apps/ade/package.json
if [ -n "${superseding_version}" ]; then
  echo "::notice::ADE ${superseding_version} merged into main after ${RELEASE_SOURCE_SHA}, so nothing is prepared from it; the check of a newer main commit prepares the next release."
  echo 'disposition=release_source_superseded' >>"${GITHUB_OUTPUT}"
  exit 0
fi
# The bot's own preparation of this exact source is revalidated, never regenerated.
reused=false
if [ -n "${previous_sha}" ]; then
  git fetch origin "${previous_sha}"
  if [ "$(git rev-parse "${previous_sha}^")" = "${RELEASE_SOURCE_SHA}" ] &&
    [ "$(git log -1 --format='%an|%s' "${previous_sha}")" = "${release_bot_name}|${ade_prepare_subject}" ]; then
    git switch -C "${ade_branch}" "${previous_sha}"
    reused=true
  fi
fi
if [ "${reused}" = false ]; then
  git switch -C "${ade_branch}" "${RELEASE_SOURCE_SHA}"
  # A version already tagged at an unmerged candidate stops here (ADR-0788), before any push.
  report="$(pnpm --silent release:ade:prepare --json)"
  [[ "${report}" =~ \"prepared\":[[:space:]]*true ]] || fail 'ade_release_intent_missing'
  git add apps/ade/package.json apps/ade/src-tauri/tauri.conf.json apps/ade/Cargo.toml apps/ade/Cargo.lock .changes/ade
  git -c user.name="${release_bot_name}" -c user.email="${release_bot_email}" commit --quiet -m "${ade_prepare_subject}"
fi
ade_preparation_verify "${RELEASE_SOURCE_SHA}"
release_commit="$(git rev-parse HEAD)"
body_file="${RUNNER_TEMP}/lervo-ade-release-pr.md"
export RELEASE_EXISTING_PR_BODY_PATH=''
if [ -n "${open_pr_number}" ]; then
  export RELEASE_EXISTING_PR_BODY_PATH="${RUNNER_TEMP}/lervo-ade-release-pr-existing.json"
  gh pr view "${open_pr_number}" --json body >"${RELEASE_EXISTING_PR_BODY_PATH}"
fi
RELEASE_CANDIDATE_SHA="${release_commit}" node "$(dirname "${BASH_SOURCE[0]}")/../commands/render-ade-release-pr.mjs" >"${body_file}"
if [ "${reused}" = false ]; then
  git push --force-with-lease="refs/heads/${ade_branch}:${previous_sha}" origin "HEAD:refs/heads/${ade_branch}"
fi
if [ -z "${open_pr_number}" ]; then
  gh pr create --base main --head "${ade_branch}" --title "${ade_prepare_subject}" --body-file "${body_file}"
else
  gh pr edit "${open_pr_number}" --title "${ade_prepare_subject}" --body-file "${body_file}"
fi
release_dispatch_once code-quality.yml "${ade_branch}" "${release_commit}" -f base_sha="${RELEASE_SOURCE_SHA}"
echo 'disposition=release_pr' >>"${GITHUB_OUTPUT}"
