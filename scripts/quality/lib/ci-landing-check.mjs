// The Code quality run that judges a landing (ADR-1193). GitHub starts none for a pull request that the
// Actions token opened, so the landing step dispatches it on the landing's branch. It verifies the
// branch as it stands: the joined heads on the commit of `main` they were joined on.
import { startListedRun } from "./ci-dispatched-run.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { isLandingBranch } from "./landing-queue.mjs";

/** The event of a landing's check. */
export const LANDING_CHECK_EVENT = "workflow_dispatch";
const BRANCH_REF = "refs/heads/";

/** Whether the present job belongs to a landing's check; `event` and `ref` are GitHub's names. */
export const checksLanding = ({ event, ref }) =>
  event === LANDING_CHECK_EVENT &&
  ref.startsWith(BRANCH_REF) &&
  isLandingBranch(ref.slice(BRANCH_REF.length));

/** Whether a run GitHub lists is the check of a landing. */
export const isLandingCheck = ({ event, head_branch: branch }) =>
  event === LANDING_CHECK_EVENT && isLandingBranch(branch);

/**
 * The event a landing's check plans as: the pull request of the branch `ref`, whose commit `head` was
 * joined on the commit `main`.
 */
export const landingAsPullRequest = ({ ref, head, main }) => ({
  eventName: "pull_request",
  pull_request: { base: { sha: main }, head: { sha: head, ref: ref.slice(BRANCH_REF.length) } },
});

/**
 * The checks of the landing whose branch is at `head`, newest first. A branch that a cut off step left
 * before it joined a head is still at a commit of `main`, whose own check is dispatched too.
 */
export const landingChecks = async (api, repository, head) =>
  (await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head, LANDING_CHECK_EVENT)).filter(
    isLandingCheck,
  );

/** Starts the check of the landing on `branch`, whose commit `head` was joined on `main`. */
export const startLandingCheck = ({ api, repository, branch, head, main, sleep }) =>
  startListedRun({
    api,
    repository,
    workflow: CODE_QUALITY_WORKFLOW,
    ref: branch,
    inputs: { base_sha: main },
    listed: async () => (await landingChecks(api, repository, head)).length > 0,
    sleep,
  });
