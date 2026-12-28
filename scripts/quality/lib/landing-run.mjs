// The Code quality run of a landing (ADR-1047): what its verdict needs, its rerun, and its end.
import { allPages, refusedCall, refusedWith } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { CANCELLED_RUN } from "./landing-verdict.mjs";

/**
 * How the names of the jobs start that the required check needs: once one of them failed or was cut,
 * its attempt cannot pass. The workflow's other jobs only record or prepare something, and the
 * required check itself fails in every cancelled run, because it sums up the others.
 */
export const NEEDED_JOBS = [
  "Plan verification",
  "ESLint and Prettier",
  "ADE ",
  "Native runtime artifacts",
  "Release manifest and SBOM",
  "Tests (shard ",
  "Distribution smoke checks",
];
// GitHub gives a job that ran out of time the conclusion `cancelled` and says why only here.
const TIME_LIMIT = /exceeded the maximum execution time/u;

const isNeeded = ({ name }) => NEEDED_JOBS.some((start) => name.startsWith(start));
/** A job cancelled before it got a runner has no steps, and nothing cut it. */
const stoppedWhileRunning = ({ conclusion, steps }) =>
  conclusion === "cancelled" && (steps?.length ?? 0) > 0;

/** The name of the first of `jobs` that its time limit ended, or null. */
async function timedOutJob(api, repository, jobs) {
  for (const { id, name } of jobs.filter(stoppedWhileRunning)) {
    const annotations = await api(`repos/${repository}/check-runs/${id}/annotations`);
    if (annotations.some(({ message }) => TIME_LIMIT.test(message))) return name;
  }
  return null;
}

/**
 * The newest Code quality run of `head`, or null before GitHub started one. A run that goes on or was
 * cancelled also says what the needed jobs of its newest attempt found: whether one failed
 * (`jobFailed`), and the name of one that ran out of time (`timedOutJob`).
 */
export async function newestRunOfHead(api, repository, head) {
  const runs = await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head);
  const run = runs.toSorted((left, right) => right.id - left.id)[0] ?? null;
  if (!run || (run.status === "completed" && run.conclusion !== CANCELLED_RUN)) return run;
  const path = `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`;
  const jobs = (await allPages(api, path, (page) => page.jobs)).filter(isNeeded);
  const jobFailed = jobs.some(({ conclusion }) => conclusion === "failure");
  return {
    ...run,
    jobFailed,
    timedOutJob: jobFailed ? null : await timedOutJob(api, repository, jobs),
  };
}

/** Starts the ended run `runId` again; false when GitHub refuses it. */
export async function rerunRun(api, repository, runId) {
  try {
    await api(`repos/${repository}/actions/runs/${runId}/rerun`, { method: "POST" });
    return true;
  } catch (error) {
    if (refusedCall(error)) return false;
    throw error;
  }
}

/** Stops the Code quality runs of `head` that go on; GitHub does not when a pull request closes. */
export async function cancelRunsOfHead(api, repository, head) {
  for (const { id, status } of await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head)) {
    if (status === "completed") continue;
    try {
      await api(`repos/${repository}/actions/runs/${id}/cancel`, { method: "POST" });
    } catch (error) {
      // The run ended in the meantime.
      if (!refusedWith(error, 409)) throw error;
    }
  }
}
