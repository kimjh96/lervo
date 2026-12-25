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
// Release scripts may not import quality scripts, so this repeats the shard rule of
// `scripts/quality/lib/ci-test-shard-jobs.mjs`: a run covers its tests when shards 1 to N of its
// own matrix of N succeeded, so a run from before a shard count change is judged by its own count.
const testShardJob = /^Tests \(shard (\d+)\/(\d+)\)$/u;

/** Whether the succeeded job names hold every test shard of one matrix (ADR-0774). */
export function coversEveryTestShard(successful) {
  const byCount = new Map();
  for (const name of successful) {
    const match = testShardJob.exec(name);
    if (!match) continue;
    const count = Number(match[2]);
    byCount.set(count, (byCount.get(count) ?? new Set()).add(Number(match[1])));
  }
  if (byCount.size !== 1) return false;
  const [[count, shards]] = byCount;
  return (
    count >= 1 && Array.from({ length: count }, (_, index) => shards.has(index + 1)).every(Boolean)
  );
}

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
    (!["Release manifest and SBOM", "Distribution smoke checks"].every((name) =>
      successful.has(name),
    ) ||
      !coversEveryTestShard(successful))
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

// Main's own head needs a passed push run before a dispatch admits it. On a main that merges every
// few minutes that run is usually cancelled as superseded, so the dispatch names the way that works.
const busyMainReasons = new Set(["release_exact_ci_not_found", "release_tests_superseded"]);

/**
 * What a blocked source admission shows (ADR-0781). A dispatched preparation was asked for, so a
 * block fails its run with the reason; after a main check the block is routine and only warns.
 */
export function blockedPreparationNotice({ result, revision, eventName }) {
  if (result.status === "ready") return { annotation: "", failed: false };
  const dispatched = eventName === "workflow_dispatch";
  const hint =
    dispatched && busyMainReasons.has(result.reason)
      ? "; a dispatch prepares only from main's head once its push Code quality run passed. Close a stale lervo/release-cli or lervo/release-ade candidate instead: the next passed main check prepares from its own commit"
      : "";
  return {
    annotation: `::${dispatched ? "error" : "warning"} title=Release preparation blocked::${result.reason} for ${revision}; nothing was prepared${hint}\n`,
    failed: dispatched,
  };
}
