// The job of `code-quality-base-change.yml` that opens the required check on the head commit.
export const baseChangeHoldJob = "Hold the required check for the new base";
const baseChangeWorkflow = "code-quality-base-change.yml";
const revisionPattern = /^[a-f0-9]{40}$/u;

/**
 * Whether a pull request run that a cancellation ended before its verdict may give way to a base
 * change (ADR-0783). A base-change run joins this run's concurrency group and cancels it, but the
 * cancelled run's `CI verification (lervo-ci-v1)` check stays on the same head, and GitHub requires
 * that check from every suite. Only a run whose own plan and lint did not fail is a candidate, so a
 * cancelled run still fails on what it did check.
 */
export function cancelledBeforeVerdict(jobs) {
  const results = Object.values(jobs).map((job) => job?.result);
  return (
    ["plan", "quality"].every((name) => ["success", "cancelled"].includes(jobs[name]?.result)) &&
    results.includes("cancelled")
  );
}

/**
 * `held` once a base-change run created at or after this run opened the required check on the same
 * head, `waiting` while such a run has not finished its hold job, and `none` otherwise. A title or
 * body edit skips the hold job, so its run never holds anything.
 */
export function baseChangeHoldState({ runId, createdAt, runs }) {
  const newer = runs.filter(
    (run) =>
      String(run.id) !== String(runId) && Date.parse(run.created_at) >= Date.parse(createdAt),
  );
  const holds = newer.map((run) => run.jobs?.find((job) => job.name === baseChangeHoldJob));
  if (holds.some((job) => job?.status === "completed" && job.conclusion === "success"))
    return "held";
  // A queued run lists no jobs yet; its hold job has not decided.
  if (holds.some((job) => job === undefined || job.status !== "completed")) return "waiting";
  return "none";
}

/**
 * Reads the base-change runs of `headSha` until one holds the required check, none can, or the
 * deadline passes. `request` answers one GitHub REST path with its JSON body.
 */
export async function awaitBaseChangeHold({
  request,
  repository,
  runId,
  headSha,
  timeoutMs,
  pollMs,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  now = () => Date.now(),
}) {
  if (!revisionPattern.test(headSha ?? "")) return "none";
  const { created_at: createdAt } = await request(`repos/${repository}/actions/runs/${runId}`);
  const deadline = now() + timeoutMs;
  for (;;) {
    const { workflow_runs: listed } = await request(
      `repos/${repository}/actions/workflows/${baseChangeWorkflow}/runs?event=pull_request&head_sha=${headSha}&per_page=20`,
    );
    const runs = [];
    for (const run of listed ?? []) {
      if (Date.parse(run.created_at) < Date.parse(createdAt)) continue;
      const { jobs } = await request(
        `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
      );
      runs.push({ ...run, jobs });
    }
    const state = baseChangeHoldState({ runId, createdAt, runs });
    if (state !== "waiting" || now() >= deadline) return state === "held" ? "held" : "none";
    await sleep(pollMs);
  }
}
