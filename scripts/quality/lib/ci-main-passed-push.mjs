// The newest `main` commit below this push whose Code quality check passed (ADR-1044). GitHub
// drops a waiting run that a newer push overtakes, so a push verifies what `main` changed since the
// last pass, not only its own commits.
import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { isMainCheck } from "./ci-main-check.mjs";
import { isRevision, MAIN_BRANCH } from "./ci-main-moved.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";

const passedPush = (run, repository) =>
  isMainCheck(run) &&
  run.head_repository?.full_name === repository &&
  run.status === "completed" &&
  run.conclusion === "success" &&
  isRevision(run.head_sha);

/**
 * The base a push to `main` at `revision` verifies from: `read` with its `base`, `none` when no
 * listed pass is an earlier commit of it, or `unread` when GitHub's answer is no run list. A pass
 * the list lacks only widens the range. `isAncestor(commit, revision)` reads Git and is false for
 * a commit this checkout lacks. `api` is `githubApi`, retried by the caller.
 */
export async function readMainPassedPush({ api, repository, revision, isAncestor }) {
  let page;
  try {
    page = await api(
      `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${MAIN_BRANCH}&status=success&per_page=${PAGE_SIZE}`,
    );
  } catch (error) {
    return { status: "unread", detail: error.message };
  }
  if (!Array.isArray(page?.workflow_runs))
    return { status: "unread", detail: "the answer holds no run list" };
  const pass = page.workflow_runs.find(
    (run) =>
      passedPush(run, repository) &&
      run.head_sha !== revision &&
      isAncestor(run.head_sha, revision),
  );
  return pass ? { status: "read", base: pass.head_sha } : { status: "none" };
}
