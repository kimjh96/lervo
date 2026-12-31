const revisionPattern = /^[a-f0-9]{40}$/u;
// The always-run step of the build job that names how the run verified the committed release
// metadata (ADR-0572). Only an exact run may admit a tag.
const exactReleaseMetadataStep = "Release metadata mode: exact";
const verificationJob = "CI verification (lervo-ci-v1)";
// Release preparation dispatches the preparation's Code quality run with the Actions token, so the
// run's actor is this bot; a rerun keeps it. A run a person dispatched on a branch of their own,
// even one carrying the bot's name as a commit author, never admits a tag (ADR-0767).
const releaseDispatchActor = "github-actions[bot]";
// Release scripts may not import quality scripts, so this repeats the shard rule of
// `scripts/quality/lib/ci-test-shard-jobs.mjs`: a run covers its tests when shards 1 to N of its
// own matrix of N succeeded, so a run from before a shard count change is judged by its own count.
const testShardJob = /^Tests \(shard (\d+)\/(\d+)\)$/u;

/**
 * The blocks of a `main` head without a passed push run. On a main that merges every few minutes
 * that run usually still waits (`notFound`), or a newer push replaced it (`testsCancelled`).
 */
export const BUSY_MAIN_REASONS = Object.freeze({
  notFound: "release_exact_ci_not_found",
  testsCancelled: "release_tests_cancelled",
});

/** What a preparation that somebody asked for can do about such a block. */
const BUSY_MAIN_HINT =
  "; a dispatch prepares only from main's head once its Code quality check passed. Close a stale lervo/release-cli or lervo/release-ade candidate instead: the next passed main check prepares from its own commit";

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
  // A cancelled check of `main` is no verdict. Usually a newer one replaced it while it waited, but
  // a person can cancel one too and the run does not say which, so the reason claims no cause
  // (ADR-1044).
  if (run.head_branch === "main" && run.conclusion === "cancelled")
    return { status: "blocked", reason: BUSY_MAIN_REASONS.testsCancelled };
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

/**
 * What a blocked source admission shows (ADR-0781). A preparation that follows no main check was
 * asked for, so a block fails its run with the reason; after a main check the block is routine and only warns.
 */
export function blockedPreparationNotice({ result, revision, asked }) {
  if (result.status === "ready") return { annotation: "", failed: false };
  const hint =
    asked && Object.values(BUSY_MAIN_REASONS).includes(result.reason)
      ? BUSY_MAIN_HINT
      : "";
  return {
    annotation: `::${asked ? "error" : "warning"} title=Release preparation blocked::${result.reason} for ${revision}; nothing was prepared${hint}\n`,
    failed: asked,
  };
}
