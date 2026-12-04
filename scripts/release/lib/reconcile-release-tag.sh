#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=release-preparation-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-preparation-commit.sh"

# A release tag names the commit that prepared it, not the merge into main (ADR-0712). That commit
# is the last one on main to change the CLI release notes; only preparation writes them. Its bytes
# are the bytes its dispatched Code quality run verified, even when main moved before or after the
# release merge.
source_sha="${RELEASE_SOURCE_SHA}"
IFS=$'\x1f' read -r preparation author subject < <(
  git log -1 --format='%H%x1f%an%x1f%s' "${source_sha}" -- .changes/current-release.md
) || true
if [ -z "${preparation:-}" ] || [ "${author}" != "${release_bot_name}" ] || [ "${subject}" != "${release_prepare_subject}" ]; then
  echo "No CLI release preparation on main; nothing is tagged."
  exit 0
fi
version="$(git show "${preparation}:apps/cli/package.json" | jq -r '.version')"
tag="v${version}"
# An annotated tag lists its commit on the peeled line; a lightweight one only on its own line.
tagged="$(git ls-remote --tags origin "refs/tags/${tag}" "refs/tags/${tag}^{}" | awk '{ commit = $1 } $2 ~ /\^\{\}$/ { peeled = $1 } END { print peeled ? peeled : commit }')"
if [ -n "${tagged}" ] && [ "${tagged}" != "${preparation}" ]; then
  echo "Release tag ${tag} already names ${tagged}; nothing is tagged."
  exit 0
fi
if [ -z "${tagged}" ]; then
  RELEASE_SOURCE_SHA="${preparation}" RELEASE_CI_RUN_ID='' \
    node scripts/release/commands/check-release-ci.mjs --full --prepared
  # The tag plan reads the preparation's own files; main returns to the source when this step ends.
  trap 'git switch --quiet -C main "${source_sha}"' EXIT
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
