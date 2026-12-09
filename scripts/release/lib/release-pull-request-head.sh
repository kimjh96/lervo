#!/usr/bin/env bash
# The pull-request head that the CLI release-in-pull-request script prepares (ADR-0564): it checks
# out one same-repository head, replaces only its own tip commit, catches the head up with main as
# the release bot, and pushes back with a lease on the observed head. The bot's fixed candidate
# branches are never such a head; the ADE prepares only on its own (ADR-0803).
# Source after release-preparation-commit.sh, from the pull request's worktree. It reads PR_NUMBER,
# PR_HEAD_REF, PR_HEAD_SHA, GITHUB_REPOSITORY, and GITHUB_OUTPUT.

fail() {
  echo "$1" >&2
  exit 1
}

# Checks the head may be prepared and is still the observed one, then sets main_sha.
release_pull_request_checkout() {
  : "${PR_NUMBER:?}" "${PR_HEAD_REF:?}" "${PR_HEAD_SHA:?}" "${GITHUB_REPOSITORY:?}" "${GITHUB_OUTPUT:?}"
  git check-ref-format --branch "${PR_HEAD_REF}" >/dev/null || fail 'release_pull_request_ineligible'
  case "${PR_HEAD_REF}" in main|lervo/release-cli|lervo/release-ade) fail 'release_pull_request_ineligible' ;; esac
  test "$(git rev-parse HEAD)" = "${PR_HEAD_SHA}" || fail 'release_pull_request_superseded'
  git fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main'
  main_sha="$(git rev-parse refs/remotes/origin/main)"
  git switch -C "${PR_HEAD_REF}" "${PR_HEAD_SHA}"
}

# Succeeds when the commit is the release bot's commit with that subject.
release_bot_commit() {
  [ "$(git log -1 --format=%an "$1")" = "${release_bot_name}" ] &&
    [ "$(git log -1 --format=%s "$1")" = "$2" ]
}

# Drops the tip when it is this workflow's own commit with that subject, merges current main as the
# bot when the head lacks it, and sets source_sha. A moved source gets its own dependencies.
release_pull_request_catch_up() {
  if release_bot_commit HEAD "$1"; then git reset --hard HEAD^; fi
  if ! git merge-base --is-ancestor "${main_sha}" HEAD; then
    git -c user.name="${release_bot_name}" -c user.email="${release_bot_email}" \
      merge --no-ff --no-edit -m "Merge branch 'main' into ${PR_HEAD_REF}" "${main_sha}" ||
      { git merge --abort || true; fail 'release_pull_request_merge_conflict'; }
  fi
  source_sha="$(git rev-parse HEAD)"
  if [ "${source_sha}" != "${PR_HEAD_SHA}" ]; then pnpm install --frozen-lockfile; fi
}

# The pull request must still be open at the observed head; the lease rejects any newer push.
release_pull_request_push() {
  local observed
  observed="$(gh pr view "${PR_NUMBER}" --repo "${GITHUB_REPOSITORY}" --json state,headRefOid \
    --jq '"\(.state) \(.headRefOid)"')"
  [ "${observed}" = "OPEN ${PR_HEAD_SHA}" ] || fail 'release_pull_request_superseded'
  git push --force-with-lease="refs/heads/${PR_HEAD_REF}:${PR_HEAD_SHA}" origin "HEAD:refs/heads/${PR_HEAD_REF}" ||
    fail 'release_pull_request_push_rejected'
}
