#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"

# A release tag names the commit that prepared it, not the merge into main (ADR-0712). Its bytes
# are the bytes its dispatched Code quality run verified, even when main moved before or after the
# release merge. The version comes from the source; the preparation is the release bot's newest
# `chore(cli): prepare release` commit on main that sets that version, so a later edit of the
# release notes by anyone else cannot take its place. Release pull requests merge with a merge
# commit, which keeps the bot's commit and subject on main.
#
# With RELEASE_PINNED_PULL_REQUEST, the source is that open release pull request's head instead: the
# pinned candidate is tagged as soon as its own runs passed, before it merges, so main never waits
# for a release (ADR-0767). RELEASE_PINNED_HEAD names the exact head its review approved: only that
# head is tagged, and only when it is the bot's preparation itself, so nothing added after the
# review and nothing the review did not see is published.
restore_sha="${RELEASE_SOURCE_SHA}"
source_sha="${RELEASE_SOURCE_SHA}"
pinned="${RELEASE_PINNED_PULL_REQUEST:-}"
where='on main'
if [ -n "${pinned}" ]; then
  where="in pull request #${pinned}"
  if ! [[ "${pinned}" =~ ^[1-9][0-9]{0,8}$ ]]; then
    echo "::error title=Release tag blocked::Release pull request '${pinned}' is not a pull request number."
    exit 1
  fi
  approved="${RELEASE_PINNED_HEAD:-}"
  if ! [[ "${approved}" =~ ^[a-f0-9]{40}$ ]]; then
    echo "::error title=Release tag blocked::Pull request #${pinned}: the approved head '${approved}' is not a full commit SHA; dispatch with -f head=<the head its review approved>."
    exit 1
  fi
  git fetch --quiet --no-tags origin "refs/pull/${pinned}/head"
  source_sha="$(git rev-parse FETCH_HEAD)"
  if [ "${source_sha}" != "${approved}" ]; then
    echo "::error title=Release tag blocked::Pull request #${pinned} is at ${source_sha}, not the approved head ${approved}; nothing is tagged."
    exit 1
  fi
fi
version="$(git show "${source_sha}:apps/cli/package.json" | jq -r '.version')"
tag="v${version}"
# An annotated tag lists its commit on the peeled line; a lightweight one only on its own line.
tagged="$(git ls-remote --tags origin "refs/tags/${tag}" "refs/tags/${tag}^{}" | awk '{ commit = $1 } $2 ~ /\^\{\}$/ { peeled = $1 } END { print peeled ? peeled : commit }')"
preparation=''
while IFS=$'\x1f' read -r candidate author subject; do
  if [ "${author}" = "${release_bot_name}" ] && [ "${subject}" = "${release_prepare_subject}" ] &&
    [ "$(git show "${candidate}:apps/cli/package.json" | jq -r '.version')" = "${version}" ]; then
    preparation="${candidate}"
    break
  fi
done < <(
  git log --max-count=8 --fixed-strings --author="${release_bot_name}" \
    --grep="${release_prepare_subject}" --format='%H%x1f%an%x1f%s' "${source_sha}" -- apps/cli/package.json
)
if [ -n "${tagged}" ] && [ "${tagged}" != "${preparation}" ]; then
  if [ -n "${pinned}" ]; then
    # A published tag never moves (ADR-0767): a pinned candidate whose version another commit
    # already took is never tagged, and it fails visibly instead of passing (rule_71ba2fb3).
    echo "::error title=Release tag blocked::Release tag ${tag} already names ${tagged}, so pull request #${pinned} cannot be tagged; merge the pull request that carries ${tagged} first, then prepare this one again."
    exit 1
  fi
  echo "Release tag ${tag} already names ${tagged}; nothing is tagged."
  exit 0
fi
if [ -z "${preparation}" ]; then
  # An untagged version that no preparation set is never passed silently (rule_71ba2fb3).
  echo "::error title=Release tag blocked::Release tag ${tag}: no ${release_bot_name} preparation ${where} sets version ${version}."
  exit 1
fi
if [ -n "${pinned}" ] && [ "${preparation}" != "${source_sha}" ]; then
  echo "::error title=Release tag blocked::Pull request #${pinned}: the approved head ${source_sha} is not the bot's preparation ${preparation}; prepare it again so the preparation is its tip."
  exit 1
fi
if [ -z "${tagged}" ]; then
  RELEASE_SOURCE_SHA="${preparation}" RELEASE_CI_RUN_ID='' \
    node scripts/release/commands/check-release-ci.mjs --full --prepared
  # The tag plan reads the preparation's own files; main returns to the run's source when this step
  # ends.
  trap 'git switch --quiet -C main "${restore_sha}"' EXIT
  git switch --quiet -C main "${preparation}"
  pnpm install --frozen-lockfile
  git config user.name "${release_bot_name}"
  git config user.email "${release_bot_email}"
  # The plan exits 1 when blocked; its JSON still names the blockers, so read it before deciding.
  plan="$(node scripts/release/commands/tag-cli-release.mjs --json)" || true
  status="$(jq -r '.status // "unreadable"' <<<"${plan}" 2>/dev/null || echo unreadable)"
  case "${status}" in
    ready)
      plan_id="$(jq -r '.planId' <<<"${plan}")"
      pnpm release:tag --apply --approval "${plan_id}" --json
      git push origin "${tag}"
      # The main check that ran before the tag held its metadata `exact` and failed; the workflow
      # reruns it in full now that the tag exists (ADR-0725, decision 2).
      echo 'tagged=true' >>"${GITHUB_OUTPUT:-/dev/null}"
      ;;
    current) ;;
    *)
      # A blocked, released, or unreadable plan never passes silently (pli_4278d7c8): the remote
      # had no tag a moment ago, so the plan disagrees with it.
      echo "::error title=Release tag blocked::Release tag ${tag}: ${status} ($(jq -r '(.blockers // []) | join(", ")' <<<"${plan}" 2>/dev/null || echo 'plan unreadable'))"
      exit 1
      ;;
  esac
fi
# A tag whose matrix never started, such as after a failed dispatch, starts it now.
matrix_runs="$(
  gh api --method GET "repos/${GITHUB_REPOSITORY}/actions/workflows/cli-release-matrix.yml/runs" \
    -f branch="${tag}" -F per_page=100
)"
matching_runs="$(
  jq --arg sha "${preparation}" \
    '[.workflow_runs[] | select(.head_sha == $sha)] | length' <<<"${matrix_runs}"
)"
if [ "${matching_runs}" -eq 0 ]; then
  gh workflow run cli-release-matrix.yml --ref "${tag}"
fi
