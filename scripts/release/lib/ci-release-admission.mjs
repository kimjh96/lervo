const revisionPattern = /^[a-f0-9]{40}$/u;
// The always-run step of the build job that names how the run verified the committed release
// metadata (ADR-0572). Only an exact run may admit a tag.
const exactReleaseMetadataStep = "Release metadata mode: exact";
// The verification job's step that runs only when the gate cancelled a `main` push run because a
// newer `main` commit exists; that run's receipt says `superseded` (ADR-0741, decision 2).
export const supersededStep = "Superseded: a newer main commit runs the tests";
const verificationJob = "CI verification (lervo-ci-v1)";
// Release preparation dispatches the preparation's Code quality run with the Actions token, so the
// run's actor is this bot; a rerun keeps it. A run a person dispatched on a branch of their own,
// even one carrying the bot's name as a commit author, never admits a tag (ADR-0767).
const releaseDispatchActor = "github-actions[bot]";

/** Whether a cancelled `main` push run is superseded, as its verification job recorded. */
function superseded(run, jobs) {
  return (
    run.event === "push" &&
    run.conclusion === "cancelled" &&
    jobs.some(
      (job) =>
        job.name === verificationJob &&
        job.steps?.some((step) => step.name === supersededStep && step.conclusion === "success"),
    )
  );
}

/**
 * Whether one Code quality run admits a release effect for `revision`. A run on `main` admits it.
 * With `prepared`, the tag of a preparation commit that main or the pinned release pull request
 * contains (ADR-0712, ADR-0767), the dispatched run that release preparation started for that
 * exact commit on its release branch admits it too, and only with full coverage.
 */
export function evaluateReleaseCi({
  repository,
  revision,
  workflowId,
  run,
  jobs,
  requireFull,
  prepared = false,
}) {
  const branchAdmits =
    run.head_branch === "main" ||
    (prepared &&
      requireFull &&
      run.event === "workflow_dispatch" &&
      run.actor?.login === releaseDispatchActor);
  if (
    !revisionPattern.test(revision) ||
    run.head_sha !== revision ||
    !branchAdmits ||
    run.head_repository?.full_name !== repository ||
    run.workflow_id !== workflowId ||
    !["push", "workflow_dispatch"].includes(run.event) ||
    run.status !== "completed"
  )
    return { status: "blocked", reason: "release_ci_identity_or_result_invalid" };
  // A superseded run is no verdict: its tests never ran (ADR-0741).
  if (superseded(run, jobs)) return { status: "blocked", reason: "release_tests_superseded" };
  if (run.conclusion !== "success")
    return { status: "blocked", reason: "release_ci_identity_or_result_invalid" };
  const successful = new Set(
    jobs.filter((job) => job.conclusion === "success").map((job) => job.name),
  );
  if (!["ESLint and Prettier", verificationJob].every((name) => successful.has(name)))
    return { status: "blocked", reason: "release_ci_aggregate_missing" };
  if (
    requireFull &&
    ![
      "Release manifest and SBOM",
      "Distribution smoke checks",
      ...[1, 2, 3, 4].map((shard) => `Tests (shard ${shard}/4)`),
    ].every((name) => successful.has(name))
  )
    return { status: "blocked", reason: "release_ci_full_coverage_missing" };
  const build = jobs.find((job) => job.name === "Release manifest and SBOM");
  if (
    requireFull &&
    !build?.steps?.some(
      (step) => step.name === exactReleaseMetadataStep && step.conclusion === "success",
    )
  )
    return { status: "blocked", reason: "release_ci_metadata_not_exact" };
  return {
    status: "ready",
    reason: run.head_branch === "main" ? "exact_main_ci_passed" : "exact_preparation_ci_passed",
    runId: run.id,
  };
}
