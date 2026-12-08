import { execFileSync } from "node:child_process";

import { evaluateReleaseCi } from "./ci-release-admission.mjs";
import { createGitHubApi } from "./github-api-retry.mjs";

const revisionPattern = /^[a-f0-9]{40}$/u;

/**
 * Whether the remote's main contains `revision`, read with Git, which costs no API request. Git
 * exits 1 when it does not; any other failure throws, so admission never passes unread.
 */
export function mainContains(revision, { git = gitCommand } = {}) {
  git(["fetch", "--quiet", "--no-tags", "origin", "refs/heads/main"]);
  try {
    git(["merge-base", "--is-ancestor", revision, "FETCH_HEAD"]);
    return true;
  } catch (error) {
    if (error?.status === 1) return false;
    throw error;
  }
}

/**
 * Whether open pull request `number` into main, from this repository, carries `revision`: the
 * pinned release candidate of ADR-0767, tagged before it merges. One API request reads the pull
 * request; Git reads its head. A closed or forked pull request, or another base, carries nothing.
 */
export function pullRequestContains(
  revision,
  { repository, number, request, git = gitCommand } = {},
) {
  if (!/^[1-9]\d{0,8}$/u.test(String(number))) throw new Error("release_pull_request_invalid");
  const pull = (request ?? createGitHubApi())(`repos/${repository}/pulls/${number}`);
  if (
    pull?.state !== "open" ||
    pull.base?.ref !== "main" ||
    pull.base?.repo?.full_name !== repository ||
    pull.head?.repo?.full_name !== repository
  )
    return false;
  git(["fetch", "--quiet", "--no-tags", "origin", `refs/pull/${number}/head`]);
  try {
    git(["merge-base", "--is-ancestor", revision, "FETCH_HEAD"]);
    return true;
  } catch (error) {
    if (error?.status === 1) return false;
    throw error;
  }
}

function gitCommand(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Admits `revision` for a release effect when main contains it and a Code quality run verified it
 * (ADR-0712). A later merge into main no longer supersedes a verified commit, so main is read once
 * and never again: only a rewrite of main could take the revision out of it.
 */
export function observeReleaseCi({
  repository,
  revision,
  runId,
  requireFull = false,
  prepared = false,
  request,
  contains = mainContains,
}) {
  const api = request ?? createGitHubApi();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository) || !revisionPattern.test(revision))
    throw new Error("release_ci_coordinates_invalid");
  if (!contains(revision)) return { status: "blocked", reason: "release_revision_not_on_main" };
  const workflow = api(`repos/${repository}/actions/workflows/code-quality.yml`);
  let runs;
  if (runId) {
    if (!/^\d+$/u.test(String(runId))) throw new Error("release_ci_run_invalid");
    runs = [api(`repos/${repository}/actions/runs/${runId}`)];
  } else {
    runs = api(
      `repos/${repository}/actions/workflows/${workflow.id}/runs?head_sha=${revision}&per_page=100`,
    ).workflow_runs;
  }
  let reason = "release_exact_ci_not_found";
  for (const run of runs) {
    // A cancelled run is read only to name a superseded one (ADR-0741); it never admits.
    if (run.status !== "completed" || !["success", "cancelled"].includes(run.conclusion)) continue;
    const response = api(
      `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
    );
    if (response.total_count > 100) continue;
    const result = evaluateReleaseCi({
      repository,
      revision,
      workflowId: workflow.id,
      run,
      jobs: response.jobs,
      requireFull,
      prepared,
    });
    if (result.status === "ready") return result;
    if (result.reason === "release_tests_superseded") reason = result.reason;
  }
  return { status: "blocked", reason };
}
