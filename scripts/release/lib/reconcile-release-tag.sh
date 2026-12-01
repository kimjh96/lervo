#!/usr/bin/env bash
set -euo pipefail

node scripts/release/commands/check-release-ci.mjs --full
git config user.name 'lervo-release[bot]'
git config user.email 'lervo-release[bot]@users.noreply.github.com'
# The plan exits 1 when blocked; its JSON still names the blockers, so read it before deciding.
plan="$(node scripts/release/commands/tag-cli-release.mjs --json)" || true
tag="$(jq -r '.tag // empty' <<<"${plan}" 2>/dev/null || true)"
status="$(jq -r '.status // "unreadable"' <<<"${plan}" 2>/dev/null || echo unreadable)"
case "${status}" in
  ready)
    plan_id="$(jq -r '.planId' <<<"${plan}")"
    pnpm release:tag --apply --approval "${plan_id}" --json
    node scripts/release/commands/check-release-ci.mjs --full
    git push origin "${tag}"
    ;;
  current) ;;
  released)
    # Main moved past an exact tag of this version: the release already exists, nothing to do.
    echo "Release tag ${tag} already names an earlier main revision; nothing is tagged."
    exit 0
    ;;
  *)
    # A blocked or unreadable plan never passes silently (pli_4278d7c8).
    echo "::error title=Release tag blocked::Release tag ${tag:-unknown}: ${status} ($(jq -r '(.blockers // []) | join(", ")' <<<"${plan}" 2>/dev/null || echo 'plan unreadable'))"
    exit 1
    ;;
esac
matrix_runs="$(
  gh api --method GET "repos/${GITHUB_REPOSITORY}/actions/workflows/cli-release-matrix.yml/runs" \
    -f branch="${tag}" -F per_page=100
)"
matching_runs="$(
  jq --arg sha "${RELEASE_SOURCE_SHA}" \
    '[.workflow_runs[] | select(.head_sha == $sha)] | length' <<<"${matrix_runs}"
)"
if [ "${matching_runs}" -eq 0 ]; then
  node scripts/release/commands/check-release-ci.mjs --full
  gh workflow run cli-release-matrix.yml --ref "${tag}"
fi
