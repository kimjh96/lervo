#!/usr/bin/env bash
# Prepares the ADE release inside one same-repository pull request (ADR-0749). The checked-out head
# gains one bot-authored `chore(ade): prepare release` commit on top of current main, and full Code
# quality is dispatched for that exact commit, because the workflow token's push starts no
# pull_request run. ADE preparation writes only version files and notes, so nothing is built here.
# Usage: reconcile-ade-release-pull-request.sh <pull-request-worktree>
# This tooling may come from a newer revision than the worktree it prepares; the preparation and
# its check run from the worktree through pnpm, so the prepared bytes come from that revision's
# owners.
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"
# shellcheck source=release-pull-request-head.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-pull-request-head.sh"
cd "${1:?pull-request worktree}"
release_pull_request_checkout

ade_prepare_subject='chore(ade): prepare release'

# The CLI preparation stays the tip commit, because its own re-preparation replaces only the tip
# and the release wait asks the tip for the CLI release matrix. Prepare the ADE release first.
release_bot_commit HEAD "${release_prepare_subject}" && fail 'ade_release_after_cli_preparation'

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

# A preparation commit that already sits on current main is revalidated, never regenerated.
if release_bot_commit HEAD "${ade_prepare_subject}" && git merge-base --is-ancestor "${main_sha}" HEAD^; then
  ade_preparation_verify "$(git rev-parse HEAD^)"
  release_dispatch_once code-quality.yml "${PR_HEAD_REF}" "${PR_HEAD_SHA}" -f base_sha="${main_sha}"
  echo 'disposition=current' >>"${GITHUB_OUTPUT}"
  exit 0
fi

# Re-preparation drops only this workflow's own tip commit, then catches the source up with main.
release_pull_request_catch_up "${ade_prepare_subject}"
report="$(pnpm --silent release:ade:prepare --json)"
[[ "${report}" =~ \"prepared\":[[:space:]]*true ]] || fail 'ade_release_intent_missing'
git add apps/ade/package.json apps/ade/src-tauri/tauri.conf.json apps/ade/Cargo.toml apps/ade/Cargo.lock .changes/ade
git -c user.name="${release_bot_name}" -c user.email="${release_bot_email}" commit -m "${ade_prepare_subject}"
ade_preparation_verify "${source_sha}"
prepared_sha="$(git rev-parse HEAD)"
release_pull_request_push
release_dispatch_once code-quality.yml "${PR_HEAD_REF}" "${prepared_sha}" -f base_sha="${main_sha}"
echo 'disposition=prepared' >>"${GITHUB_OUTPUT}"
