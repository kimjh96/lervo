// When a landing's checks have ended, and how (ADR-1047). `main` requires more than Code quality, and
// a run can also stop without a verdict or never start, so the end is read from every required check
// together with the run. Whatever the checks do, a landing ends: it merges, its run starts again a
// limited number of times, or it closes with a reason.
import { REQUIRED_CHECK } from "./ci-main-moved.mjs";

/** What a required check says: `stopped` ended without a verdict, as a cancelled run does. */
export const CHECK_STATE = {
  passed: "passed",
  failed: "failed",
  pending: "pending",
  stopped: "stopped",
};
/** How often a landing's run may start, reruns for a hold included, before a stop ends the landing. */
export const RUN_ATTEMPTS_LIMIT = 3;
/**
 * How long nothing may happen on a landing while no run goes on. A held landing waits this way for
 * the sweep, which reruns it first but may have to wait for another head's rerun to end.
 */
export const SILENCE_LIMIT_HOURS = 2;
export const SILENCE_LIMIT_MS = SILENCE_LIMIT_HOURS * 3_600_000;
const FAILED_RUNS = new Set(["failure", "timed_out", "startup_failure"]);
/** GitHub's conclusion of a run that something cancelled. */
export const CANCELLED_RUN = "cancelled";
/** GitHub's conclusion of a run whose jobs all passed. */
export const PASSED_RUN = "success";
/** GitHub's status of a run none of whose jobs goes on. */
export const RUN_ENDED = "completed";
/** The step of the queue while a landing passed and the run of its check goes on. */
export const CHECK_ENDING = "check_ending";

const VERIFYING = { state: "verifying" };
const ended = (reason, values = {}) => ({ state: "ended", reason, values });

/** `VERIFYING`, or the end of a landing on which nothing happened for too long. */
function silence({ run, checks, openedAt, now }) {
  const times = [openedAt, run?.updated_at, ...checks.map(({ at }) => at)].filter(Boolean);
  const newest = Math.max(...times.map((time) => Date.parse(time)));
  return now - newest < SILENCE_LIMIT_MS ? VERIFYING : ended("checksSilent");
}

/**
 * The end that a job of `run` decides before the run itself ends, or null. The required check needs
 * every one of these jobs, so the attempt cannot pass any more, whatever its other jobs find.
 */
function endedByJob(run) {
  if (run?.jobFailed) return ended("checksFailed", { runUrl: run.html_url, runId: run.id });
  if (run?.timedOutJob) {
    const { timedOutJob: job, html_url: runUrl, id: runId } = run;
    return ended("jobTimedOut", { job, runUrl, runId });
  }
  return null;
}

/**
 * Whether Code quality gave a failing verdict. A cancelled run leaves its required check failed even
 * when nothing it tested failed, so only its own jobs say more (`endedByJob`).
 */
function codeQualityFailed(run, codeQuality) {
  const has = (wanted) => codeQuality.some(({ state }) => state === wanted);
  // A run whose workflow could not start fails without any check.
  return has(CHECK_STATE.failed) || (codeQuality.length === 0 && FAILED_RUNS.has(run?.conclusion));
}

/**
 * What the newest `run` and the required `checks` of a landing that GitHub does not merge say:
 * `verifying`; `stopped`, when the run ended without a verdict and may start again, with `refused` as
 * the verdict if GitHub does not start it; or `ended`, with the reason and its values.
 */
export function landingVerdict({ run, checks, openedAt, now }) {
  const other = checks.find(
    ({ name, state }) => name !== REQUIRED_CHECK && state === CHECK_STATE.failed,
  );
  if (other) return ended("requiredCheckFailed", { name: other.name });
  if (run && run.status !== RUN_ENDED) return endedByJob(run) ?? VERIFYING;
  const codeQuality = checks.filter(({ name }) => name === REQUIRED_CHECK);
  const passed = codeQuality.some(({ state }) => state === CHECK_STATE.passed);
  if (run?.conclusion === CANCELLED_RUN) {
    const end = passed ? null : endedByJob(run);
    if (end) return end;
  } else if (codeQualityFailed(run, codeQuality))
    return ended("checksFailed", { runUrl: run?.html_url ?? "", runId: run?.id });
  const quiet = silence({ run, checks, openedAt, now });
  const waits = checks.some(({ state }) => state === CHECK_STATE.pending);
  if (!run || waits || passed) return quiet;
  if ((run.run_attempt ?? 1) >= RUN_ATTEMPTS_LIMIT)
    return ended("checksStopped", { runUrl: run.html_url });
  return { state: "stopped", refused: quiet };
}
