import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { CI_TEST_SHARD_JOB } from "./ci-test-shard-jobs.mjs";

// The newest `main` push runs read. A testing run past them goes unseen, so the caller tests too.
const RUNS_READ = 30;
// GitHub's largest page; a Code quality run has fewer jobs.
const JOBS_READ = 100;
const MAIN_BRANCH = "main";
/** The job whose last step decides whether its run tests; `code-quality.yml` names it. */
const DECIDING_JOB = "Release manifest and SBOM";
/** The job whose last step decides whether its run starts a build at all; `code-quality.yml` names it. */
const PLAN_JOB = "Plan verification";
const passing = new Set(["success", "skipped", "neutral"]);

/** What another `main` push run does with the one place for the full tests (ADR-0983, ADR-1011, ADR-1024). */
export const MAIN_TEST_PLACE = Object.freeze({
  taken: "taken",
  followed: "followed",
  promised: "promised",
  free: "free",
});

/** When a `main` push run asks whether another run carries its checks (ADR-0983, ADR-1037). */
export const GATE_MOMENT = Object.freeze({ planned: "planned", built: "built" });

/**
 * Who holds the one place for `main`'s full tests, seen from a push run whose plan or build has ended.
 *
 * At `planned`, a run that is past its own plan and still builds holds the place too, so one run at a
 * time goes on to its build while merges continue. At `built` it does not: were a build to give way
 * to a later build, merges that keep coming could put the tests off without end.
 *
 * - `taken`: another run's shards are queued or running and none of its jobs has failed, or a newer
 *   run's shards all passed. An older run gives the place back when its last shard ends, not when
 *   its bookkeeping jobs do.
 * - `followed`: another run holds it, the head does not run the checks, and a newer run that does is
 *   testing, has passed, or still waits for its build. Asked only when `headRunsTheChecks` is false.
 * - `promised`: no run holds it, and a newer run was already waiting for its build when the last
 *   run gave it back. The newest such run whose own change `runsTheChecks` takes it. The moment is
 *   past, so later merges never move the promise on, and the promised run finds no newer one.
 * - `free`: neither, so the asking run tests.
 *
 * It reads one page of runs and the jobs of each at most once. A failed read throws.
 */
export async function mainTestPlace({
  api,
  moment,
  repository,
  runId,
  runNumber,
  runsTheChecks,
  headRunsTheChecks,
}) {
  const listed = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${MAIN_BRANCH}&event=push&per_page=${RUNS_READ}`,
  );
  const others = listed.workflow_runs.filter(({ id }) => String(id) !== String(runId));
  const jobsOf = async ({ id }) =>
    (await api(`repos/${repository}/actions/runs/${id}/jobs?filter=latest&per_page=${JOBS_READ}`))
      .jobs;

  const unfinished = [];
  const ended = [];
  const followers = [];
  let held = false;
  let releasedAt = 0;
  for (const run of others) {
    const newer = run.run_number > runNumber;
    if (run.status === "completed" && !(run.conclusion === "success" && newer)) {
      ended.push(run);
      continue;
    }
    const jobs = await jobsOf(run);
    const holds =
      holdsPlace(jobs, newer) || (moment === GATE_MOMENT.planned && buildsForItsTests(jobs));
    if (holds && headRunsTheChecks) return MAIN_TEST_PLACE.taken;
    held ||= holds;
    if (newer && (holds || waitsForItsBuild(jobs))) followers.push(run);
    releasedAt = Math.max(releasedAt, placeReleasedAt(jobs));
    if (run.status !== "completed") unfinished.push({ run, jobs });
  }
  if (held)
    return followers.some(({ head_sha }) => runsTheChecks(head_sha))
      ? MAIN_TEST_PLACE.followed
      : MAIN_TEST_PLACE.taken;
  const waiting = unfinished
    .filter(({ run, jobs }) => run.run_number > runNumber && waitsForItsBuild(jobs))
    .map(({ run }) => run)
    .sort((left, right) => right.run_number - left.run_number);
  if (waiting.length === 0) return MAIN_TEST_PLACE.free;

  // A run's shards end no later than the run, so the newest ends settle it without the rest.
  ended.sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at));
  for (const run of ended) {
    if (Date.parse(run.updated_at) <= releasedAt) break;
    releasedAt = Math.max(releasedAt, placeReleasedAt(await jobsOf(run)));
  }
  const promised = waiting.some(
    (run) => Date.parse(run.created_at) <= releasedAt && runsTheChecks(run.head_sha),
  );
  return promised ? MAIN_TEST_PLACE.promised : MAIN_TEST_PLACE.free;
}

/**
 * GitHub numbers a matrix job once it is queued; a matrix that was skipped, as in a
 * documentation-only run, has no number.
 */
const shardsOf = (jobs) => jobs.filter(({ name }) => CI_TEST_SHARD_JOB.test(name));
const failed = ({ status, conclusion }) => status === "completed" && !passing.has(conclusion);

function holdsPlace(jobs, newer) {
  const shards = shardsOf(jobs);
  if (shards.length === 0 || jobs.some(failed)) return false;
  return newer || shards.some(({ status }) => status !== "completed");
}

/** Whether the run went on past its plan and has yet to decide on its tests. */
function buildsForItsTests(jobs) {
  return (
    waitsForItsBuild(jobs) &&
    jobs.some(({ name, status }) => name === PLAN_JOB && status === "completed")
  );
}

/** When the run gave the place back: its first failure or its last shard's end; 0 if it never had it. */
function placeReleasedAt(jobs) {
  const shards = shardsOf(jobs);
  if (shards.length === 0) return 0;
  const failures = jobs.filter(failed);
  const ends = (failures.length > 0 ? failures : shards).map(({ completed_at }) =>
    Date.parse(completed_at),
  );
  return failures.length > 0 ? Math.min(...ends) : Math.max(...ends);
}

/** Whether the run has yet to decide on its tests and can still reach them. */
function waitsForItsBuild(jobs) {
  return (
    !jobs.some(failed) &&
    !jobs.some(({ name, status }) => name === DECIDING_JOB && status === "completed")
  );
}
