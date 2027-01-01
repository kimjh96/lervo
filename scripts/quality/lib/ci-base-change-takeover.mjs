import { REPORTING_JOBS } from "./ci-consequent-jobs.mjs";

// The job of `code-quality-base-change.yml` that opens the required check on the head commit.
export const baseChangeHoldJob = "Hold the required check for the new base";
const baseChangeWorkflow = "code-quality-base-change.yml";
const revisionPattern = /^[a-f0-9]{40}$/u;

/**
 * Whether a pull request run that a cancellation ended before its verdict may give way to a base
 * change (ADR-0783). The plan job of a base-change run cancels this run (ADR-1033), but the
 * cancelled run's `CI verification (lervo-ci-v1)` check stays on the same head, and GitHub requires
 * that check from every suite. Only a run none of whose jobs failed, and whose plan and lint did not
 * fail or skip, is a candidate, so a cancelled run still fails on what it did check. The test
 * matrix runs without fail-fast beside the distribution checks, so a shard can fail before the
 * cancel reaches another job; `ownRunFailed` then reads each shard, since `needs` reports a matrix
 * as one result.
 */
export function cancelledBeforeVerdict(jobs) {
  const results = Object.values(jobs).map((job) => job?.result);
  return (
    ["plan", "quality"].every((name) => ["success", "cancelled"].includes(jobs[name]?.result)) &&
    !results.includes("failure") &&
    results.includes("cancelled")
  );
}

/**
 * Whether any job of this run already failed, read from the run's own jobs. A list that does not
 * show every job counts as failed, because what it hides could be a failure. A job that only reports
 * has no part in the verdict, so its failure is none of the run's.
 */
export function ownRunFailed({ jobs, total_count: total }) {
  const listed = jobs ?? [];
  return (
    listed.length < (total ?? 0) ||
    listed.some(({ name, conclusion }) => conclusion === "failure" && !REPORTING_JOBS.has(name))
  );
}

/**
 * `held` once a base-change run of this pull request, created at or after this run, opened the
 * required check on the same head, `waiting` while such a run has not finished its hold job, and
 * `none` otherwise. A title or body edit skips the hold job, so its run never holds anything. Only
 * a run that names this pull request counts: another pull request on the same head has its own
 * base, and its base change never cancelled this run.
 */
export function baseChangeHoldState({ runId, createdAt, pullRequest, runs }) {
  const newer = runs.filter(
    (run) =>
      String(run.id) !== String(runId) &&
      Date.parse(run.created_at) >= Date.parse(createdAt) &&
      (run.pull_requests ?? []).some(({ number }) => String(number) === String(pullRequest)),
  );
  const holds = newer.map((run) => run.jobs?.find((job) => job.name === baseChangeHoldJob));
  if (holds.some((job) => job?.status === "completed" && job.conclusion === "success"))
    return "held";
  // A queued run lists no jobs yet; its hold job has not decided.
  if (holds.some((job) => job === undefined || job.status !== "completed")) return "waiting";
  return "none";
}

/**
 * Reads the base-change runs of `headSha` for `pullRequest` until one holds the required check,
 * none can, or the deadline passes. A run with a failed job of its own never waits. `request`
 * answers one GitHub REST path with its JSON body.
 */
export async function awaitBaseChangeHold({
  request,
  repository,
  runId,
  headSha,
  pullRequest,
  timeoutMs,
  pollMs,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  now = () => Date.now(),
}) {
  if (!revisionPattern.test(headSha ?? "") || !/^[1-9][0-9]*$/u.test(String(pullRequest ?? "")))
    return "none";
  if (ownRunFailed(await request(`repos/${repository}/actions/runs/${runId}/jobs?per_page=100`)))
    return "none";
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
    const state = baseChangeHoldState({ runId, createdAt, pullRequest, runs });
    if (state !== "waiting" || now() >= deadline) return state === "held" ? "held" : "none";
    await sleep(pollMs);
  }
}
