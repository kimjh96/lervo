// The check of `main` that a dispatched release preparation follows (ADR-1192). The dispatch names a
// run, and that run names the commit whose scripts the preparation then runs with a token that can
// write, so only an ended check of this repository's own `main` may name one (ADR-0781).
const CHECK_WORKFLOW_PATH = ".github/workflows/code-quality.yml";
const CHECK_EVENTS = new Set(["push", "workflow_dispatch"]);

/** Why nothing is prepared: the code, what happened to run `{run}`, and what helps. */
const REFUSALS = {
  unnamed:
    'release_followed_run_invalid: "{run}" names no run. Give the ID of a Code quality run of main.',
  otherRun:
    "release_followed_run_invalid: run {run} is no ended check of main. Give the ID of a Code quality run of main that ended.",
  unread:
    "release_followed_run_unread: GitHub did not answer for run {run}. Run this workflow again.",
  failed:
    "release_followed_run_failed: run {run} did not pass, so nothing is prepared from it. The next check of main that passes starts a preparation.",
};
const refusal = (reason, run, cause) =>
  new Error([REFUSALS[reason].replace("{run}", run), cause?.message].filter(Boolean).join(" "), {
    cause,
  });

/** Whether `run`, as GitHub answers it, ended a check of the `main` of `repository`. */
const isEndedMainCheck = (run, repository) =>
  run.path === CHECK_WORKFLOW_PATH &&
  CHECK_EVENTS.has(run.event) &&
  run.head_branch === "main" &&
  run.head_repository?.full_name === repository &&
  run.status === "completed" &&
  // A cancelled check is no verdict (ADR-1044).
  run.conclusion !== "cancelled";

/**
 * What a preparation that follows run `runId` prepares from: the commit it checked, and whether only
 * the tag step runs, because the check did not pass. A preparation without a tag step `needsPass`.
 * `request` reads one path of GitHub's API and throws when it gets no answer.
 */
export function readFollowedCheck({ runId, repository, request, needsPass = false }) {
  if (!/^[1-9]\d*$/u.test(runId)) throw refusal("unnamed", runId);
  let run;
  try {
    run = request(`repos/${repository}/actions/runs/${runId}`);
  } catch (error) {
    throw refusal("unread", runId, error);
  }
  if (!isEndedMainCheck(run, repository)) throw refusal("otherRun", runId);
  const tagOnly = run.conclusion !== "success";
  if (tagOnly && needsPass) throw refusal("failed", runId);
  return { source: run.head_sha, tagOnly };
}
