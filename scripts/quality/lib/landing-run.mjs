// The Code quality run of a landing, as its verdict needs it (ADR-1047).
import { ownRunFailed } from "./ci-base-change-takeover.mjs";
import { allPages } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { REQUIRED_CHECK } from "./ci-main-moved.mjs";
import { CANCELLED_RUN } from "./landing-verdict.mjs";

/**
 * Whether a job of the newest attempt of `runId` failed. The job behind the required check is left
 * out: it fails in every cancelled run, because it only sums up the others.
 */
async function jobFailed(api, repository, runId) {
  const path = `repos/${repository}/actions/runs/${runId}/jobs`;
  const listed = await allPages(api, path, ({ jobs }) => jobs);
  return ownRunFailed({ jobs: listed.filter(({ name }) => name !== REQUIRED_CHECK) });
}

/**
 * The newest Code quality run of `head`, or null before GitHub started one. A cancelled run also says
 * whether one of its jobs failed (`jobFailed`).
 */
export async function newestRunOfHead(api, repository, head) {
  const runs = await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head);
  const run = runs.toSorted((left, right) => right.id - left.id)[0] ?? null;
  if (run?.conclusion !== CANCELLED_RUN) return run;
  return { ...run, jobFailed: await jobFailed(api, repository, run.id) };
}
