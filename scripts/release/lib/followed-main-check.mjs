// The check of `main` that a dispatched release preparation follows (ADR-1192). The dispatch names a
// run, and that run names the commit whose scripts the preparation then runs with a token that can
// write, so only an ended check of this repository's own `main` may name one (ADR-0781).
const CHECK_WORKFLOW_PATH = ".github/workflows/code-quality.yml";
const CHECK_EVENTS = new Set(["push", "workflow_dispatch"]);

/** Whether `run`, as GitHub answers it, ended a check of the `main` of `repository`. */
export const isEndedMainCheck = (run, repository) =>
  run.path === CHECK_WORKFLOW_PATH &&
  CHECK_EVENTS.has(run.event) &&
  run.head_branch === "main" &&
  run.head_repository?.full_name === repository &&
  run.status === "completed" &&
  // A cancelled check is no verdict (ADR-1044).
  run.conclusion !== "cancelled";

/** GitHub's answer, or an error that says the run is unread, not that it may not be followed. */
function answered(runId, ask) {
  try {
    return ask();
  } catch (error) {
    throw new Error(`release_followed_run_unread: run ${runId}: ${error.message}`, {
      cause: error,
    });
  }
}

/**
 * What a preparation that follows run `runId` prepares from: the commit it checked, and whether only
 * the tag step runs, because the check did not pass. `request` reads one path of GitHub's API and
 * throws when it gets no answer.
 */
export function readFollowedCheck({ runId, repository, request }) {
  if (!/^[1-9]\d*$/u.test(runId))
    throw new Error(`release_followed_run_invalid: "${runId}" names no run.`);
  const run = answered(runId, () => request(`repos/${repository}/actions/runs/${runId}`));
  if (!isEndedMainCheck(run, repository))
    throw new Error(`release_followed_run_invalid: run ${runId} is no ended check of main.`);
  return { source: run.head_sha, tagOnly: run.conclusion !== "success" };
}
