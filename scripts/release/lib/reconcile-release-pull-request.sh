#!/usr/bin/env bash
# Prepares the CLI release inside one same-repository pull request. The checked-out head gains one
# bot-authored preparation commit on top of current main, and full Code quality is dispatched for
# that exact commit, so the bytes a later tag names are verified before merge.
# Usage: reconcile-release-pull-request.sh <pull-request-worktree>
# This tooling may come from a newer revision than the worktree it prepares; every pnpm owner
# command runs from the worktree, so the prepared bytes come from that revision's owners.
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"
# shellcheck source=release-pull-request-head.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-pull-request-head.sh"
cd "${1:?pull-request worktree}"
release_pull_request_checkout

# Linux cannot compile the darwin native files that the preparation commits, so a Linux runner
# prepares only with the verified build the route job found (ADR-0593); without it nothing is
# prepared. macOS compiles them with the pinned Xcode (ADR-0581).
restore_native_build() {
  [ "$(uname -s)" = Darwin ] && return 0
  [ -n "${NATIVE_REUSE_DIRECTORY:-}" ] || fail 'release_native_build_unavailable'
  node scripts/distribution/native-runtime-reuse.mjs restore "${NATIVE_REUSE_DIRECTORY}" ||
    fail 'release_native_build_unavailable'
}

# A preparation commit that already sits on current main is revalidated, never regenerated.
if release_bot_commit HEAD "${release_prepare_subject}" && git merge-base --is-ancestor "${main_sha}" HEAD^; then
  release_preparation_verify "$(git rev-parse HEAD^)" "${main_sha}"
  release_verification_dispatch "${PR_HEAD_REF}" "${PR_HEAD_SHA}" "${main_sha}"
  echo 'disposition=current' >>"${GITHUB_OUTPUT}"
  exit 0
fi

# Re-preparation drops only this workflow's own tip commit, then catches the source up with main.
release_pull_request_catch_up "${release_prepare_subject}"
restore_native_build
plan="$(pnpm release:prepare --json)"
plan_id="$(release_plan_id "${plan}")"
release_preparation_commit "${plan_id}"
release_preparation_verify "${source_sha}" "${main_sha}"
prepared_sha="$(git rev-parse HEAD)"
release_pull_request_push
release_verification_dispatch "${PR_HEAD_REF}" "${prepared_sha}" "${main_sha}"
echo 'disposition=prepared' >>"${GITHUB_OUTPUT}"
