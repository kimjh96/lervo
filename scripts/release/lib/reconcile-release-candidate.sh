#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"

# Admission already found that main contains RELEASE_SOURCE_SHA and that its check passed
# (ADR-0712). Main is read again only for a release that merged after that source.
if ! compgen -G '.changes/*.yaml' > /dev/null; then
  echo 'disposition=no_intent' >>"${GITHUB_OUTPUT}"
  exit 0
fi
previous_sha="$(git ls-remote --heads origin refs/heads/lervo/release-cli | cut -f1)"
open_pr_number="$(gh pr list --base main --head lervo/release-cli --state open --json number --jq '.[0].number // empty')"
# An open candidate stays while main moves (ADR-0712): intent merged after its preparation waits for
# the next release. A run that somebody asked for, which follows no main check, a source main no longer contains, or a conflict refreshes it.
# A run whose source is older than the candidate's keeps it too: main checks finish out of order, so
# a late check of an older commit must not replace a newer candidate (pli_813e018e). A candidate whose
# own verification failed is refreshed from a newer source, which may carry the fix (pli_5d0fb08e).
if [ -n "${open_pr_number}" ] && [ -n "${previous_sha}" ] && [ -n "${RELEASE_CI_RUN_ID:-}" ]; then
  git fetch origin "${previous_sha}"
  candidate_source="$(git rev-parse "${previous_sha}^")"
  mergeable="$(gh pr view "${open_pr_number}" --json mergeable --jq .mergeable)"
  release_candidate_failed lervo/release-cli "${previous_sha}"
  if [ "${mergeable}" != CONFLICTING ] &&
    { git merge-base --is-ancestor "${RELEASE_SOURCE_SHA}" "${candidate_source}" ||
      { [ "${candidate_failed}" = false ] &&
        git merge-base --is-ancestor "${candidate_source}" "${RELEASE_SOURCE_SHA}"; }; }; then
    echo "Release pull request #${open_pr_number} keeps its candidate prepared from ${candidate_source}."
    release_verification_dispatch lervo/release-cli "${previous_sha}" "${candidate_source}"
    echo 'disposition=release_pr_kept' >>"${GITHUB_OUTPUT}"
    exit 0
  fi
fi
release_superseding_version apps/cli/package.json
if [ -n "${superseding_version}" ]; then
  echo "::notice::CLI ${superseding_version} merged into main after ${RELEASE_SOURCE_SHA}, so nothing is prepared from it; the check of a newer main commit prepares the next release."
  echo 'disposition=release_source_superseded' >>"${GITHUB_OUTPUT}"
  exit 0
fi
plan="$(pnpm release:prepare --json)"
plan_id="$(release_plan_id "${plan}")"
reused=false
if [ -n "${previous_sha}" ]; then
  git fetch origin "${previous_sha}"
  if [ "$(git rev-parse "${previous_sha}^")" = "${RELEASE_SOURCE_SHA}" ]; then
    git switch -C lervo/release-cli "${previous_sha}"
    pnpm release:completion:check --base "${RELEASE_SOURCE_SHA}"
    reused=true
  fi
fi
if [ "${reused}" = false ]; then
  git switch -C lervo/release-cli "${RELEASE_SOURCE_SHA}"
  git branch --set-upstream-to=origin/main lervo/release-cli
  test "$(git merge-base HEAD '@{upstream}')" = "${RELEASE_SOURCE_SHA}"
  release_preparation_commit "${plan_id}"
fi
release_preparation_verify "${RELEASE_SOURCE_SHA}" "${RELEASE_SOURCE_SHA}"
release_commit="$(git rev-parse HEAD)"
body_file="${RUNNER_TEMP}/lervo-release-pr.md"
export RELEASE_EXISTING_PR_BODY_PATH=''
if [ -n "${open_pr_number}" ]; then
  export RELEASE_EXISTING_PR_BODY_PATH="${RUNNER_TEMP}/lervo-release-pr-existing.json"
  gh pr view "${open_pr_number}" --json body >"${RELEASE_EXISTING_PR_BODY_PATH}"
fi
RELEASE_CANDIDATE_SHA="${release_commit}" RELEASE_PLAN_ID="${plan_id}" \
  node scripts/release/commands/render-release-pr.mjs >"${body_file}"
if [ "${reused}" = false ]; then
  git push --force-with-lease="refs/heads/lervo/release-cli:${previous_sha}" origin HEAD:refs/heads/lervo/release-cli
fi
if [ -z "${open_pr_number}" ]; then
  gh pr create --base main --head lervo/release-cli --title 'chore(cli): prepare release' --body-file "${body_file}"
else
  gh pr edit "${open_pr_number}" --title 'chore(cli): prepare release' --body-file "${body_file}"
fi
release_verification_dispatch lervo/release-cli "${release_commit}" "${RELEASE_SOURCE_SHA}"
echo 'disposition=release_pr' >>"${GITHUB_OUTPUT}"
