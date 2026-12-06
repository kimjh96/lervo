// ADR-0725, decision 2: the main guard's dispatched path. GitHub starts no workflow for the Actions
// token's events but a dispatch, so a rerun that token starts ends without a `workflow_run`.
/**
 * A rerun started with the Actions token starts no `workflow_run` when it ends, since GitHub
 * starts no workflow for that token's events but a dispatch. So whoever reruns a main check
 * dispatches the guard for it, and the dispatched guard waits for the rerun to end.
 */
export function dispatchGuard(gh, repository, runId) {
  gh(["workflow", "run", "main-guard.yml", "--repo", repository, "-f", `run_id=${runId}`]);
}

/** How long a dispatched guard waits for the run it guards, and how often it looks. */
const AWAIT_RUN_MS = 45 * 60 * 1000;
const AWAIT_POLL_MS = 30 * 1000;

/**
 * The finished run a dispatched guard guards, as the environment a `workflow_run` would give, or
 * null when it is not a Code quality push run on this repository's `main`. A run that does not
 * finish in time throws, so the dispatched guard fails visibly instead of passing.
 */
export async function awaitGuardedRun({ gh, repository, runId, sleep, now = () => Date.now() }) {
  const started = now();
  for (;;) {
    const run = JSON.parse(gh(["api", `repos/${repository}/actions/runs/${runId}`]));
    if (
      !String(run.path ?? "").startsWith(".github/workflows/code-quality.yml") ||
      run.event !== "push" ||
      run.head_branch !== "main" ||
      run.head_repository?.full_name !== repository
    )
      return null;
    if (run.status === "completed")
      return {
        RUN_ID: String(runId),
        RUN_ATTEMPT: String(run.run_attempt),
        CONCLUSION: run.conclusion,
        HEAD_SHA: run.head_sha,
      };
    if (now() - started > AWAIT_RUN_MS) throw new Error("main_guard_run_unfinished");
    await sleep(AWAIT_POLL_MS);
  }
}
