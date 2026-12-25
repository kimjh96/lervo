import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { CI_TEST_SHARD_JOB } from "./ci-test-shard-jobs.mjs";

// The newest `main` push runs read. A testing run past them goes unseen, so the caller tests too.
const RUNS_READ = 30;
// GitHub's largest page; a Code quality run has fewer jobs.
const JOBS_READ = 100;
const MAIN_BRANCH = "main";
const passing = new Set(["success", "skipped", "neutral"]);

/**
 * Whether another `main` push run already carries the tests that this run would leave out
 * (ADR-0983): an unfinished run whose test shards exist and where no job has failed, or a newer
 * run that passed with its shards. An older run counts too while it is unfinished: when it ends, the
 * next push to finish its build finds no run testing, and tests. A failed read throws.
 *
 * It costs one request for the runs, and one for each unfinished or newer passed run until one
 * counts.
 */
export async function mainTestsElsewhere({ api, repository, runId, runNumber }) {
  const listed = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${MAIN_BRANCH}&event=push&per_page=${RUNS_READ}`,
  );
  for (const run of listed.workflow_runs) {
    const unfinished = run.status !== "completed";
    if (String(run.id) === String(runId)) continue;
    if (!unfinished && !(run.conclusion === "success" && run.run_number > runNumber)) continue;
    const { jobs } = await api(
      `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=${JOBS_READ}`,
    );
    if (carriesTests(jobs)) return true;
  }
  return false;
}

/**
 * Whether the run's shards exist and none of its jobs ended badly. GitHub numbers a matrix job once
 * it is queued; a matrix that was skipped, as in a documentation-only run, has no number.
 */
function carriesTests(jobs) {
  return (
    jobs.some(({ name }) => CI_TEST_SHARD_JOB.test(name)) &&
    jobs.every(({ status, conclusion }) => status !== "completed" || passing.has(conclusion))
  );
}
