// The pull request runs that verify one head: Code quality's own, and the one a base change starts.
// One is never rerun while the other is queued or running: it would spend a second set of runners on
// the same head and give it two verdicts. While both shared a concurrency group the rerun also
// cancelled the other: on 2026-12-22 the hold and the sweep did that to #2069 in turns, and runs
// 51143073043 and 51157959794 each reached attempt 4 without a verdict (ADR-0899).

/** Where a repository keeps its workflow files. */
export const WORKFLOW_FOLDER = ".github/workflows";
export const CODE_QUALITY_WORKFLOW = "code-quality.yml";
export const BASE_CHANGE_WORKFLOW = "code-quality-base-change.yml";
/** The workflows whose pull request run verifies a head and settles its holds. */
export const VERIFYING_WORKFLOWS = [CODE_QUALITY_WORKFLOW, BASE_CHANGE_WORKFLOW];

/** The newest runs of `workflow` on `headSha` that `event` started. */
export async function headRuns(api, repository, workflow, headSha, event = "pull_request") {
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${workflow}/runs?event=${event}&head_sha=${headSha}&per_page=20`,
  );
  return runs ?? [];
}

/**
 * The verifying run of `headSha` that has not ended, other than `runId`, or null. A title edit's
 * base-change run counts until it ends, within seconds: while it is queued, nothing in the list
 * tells it from a base change, and waiting for it costs at most one sweep.
 */
export async function activeRunBeside(api, repository, headSha, runId) {
  for (const workflow of VERIFYING_WORKFLOWS) {
    const active = (await headRuns(api, repository, workflow, headSha)).find(
      (run) =>
        run.head_sha === headSha &&
        run.event === "pull_request" &&
        run.status !== "completed" &&
        String(run.id) !== String(runId),
    );
    if (active) return active;
  }
  return null;
}
