import { execFileSync } from "node:child_process";

import { BUSY_MAIN_REASONS, evaluateReleaseCi } from "./ci-release-admission.mjs";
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
 * Whether `revision` is the head that the review of open pull request `number` into main, from
 * this repository, approved: the pinned release candidate of ADR-0767, tagged before it merges.
 * The dispatch names that head the way `gh pr merge --match-head-commit` does, so only the exact
 * commit the review saw is published: not an earlier commit under it, and not one pushed after the
 * approval. One API request reads the pull request. A closed or forked pull request, another base,
 * or a head that moved carries nothing.
 */
export function pullRequestPinned(revision, { repository, number, head, request } = {}) {
  if (!/^[1-9]\d{0,8}$/u.test(String(number))) throw new Error("release_pull_request_invalid");
  if (!revisionPattern.test(String(head))) throw new Error("release_pinned_head_invalid");
  if (revision !== head) return false;
  const pull = (request ?? createGitHubApi())(`repos/${repository}/pulls/${number}`);
  return (
    pull?.state === "open" &&
    pull.base?.ref === "main" &&
    pull.base?.repo?.full_name === repository &&
    pull.head?.repo?.full_name === repository &&
    pull.head?.sha === head
  );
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
  let reason = BUSY_MAIN_REASONS.notFound;
  for (const run of runs) {
    // A cancelled run only gives its reason (ADR-1044); it never admits, so its jobs, of which a
    // dropped run has none, are not read.
    if (run.status !== "completed" || !["success", "cancelled"].includes(run.conclusion)) continue;
    const response =
      run.conclusion === "cancelled"
        ? { total_count: 0, jobs: [] }
        : api(`repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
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
    if (result.reason === BUSY_MAIN_REASONS.testsCancelled) reason = result.reason;
  }
  return { status: "blocked", reason };
}
