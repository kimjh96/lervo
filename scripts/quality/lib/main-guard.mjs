import { CONSEQUENT_JOBS } from "./ci-consequent-jobs.mjs";
import { validTestFile } from "./ci-test-selection.mjs";
import { CI_TEST_JOB as TEST_JOB } from "./ci-test-shard-jobs.mjs";
import { validSearch } from "./main-guard-search.mjs";
import { isFinding, joinFindings } from "./proof-finding.mjs";

/**
 * ADR-0725, decision 2: what the main guard does after a Code quality push run on `main` ends.
 * A first failure reruns the failed jobs once; a second marks `main` red in `refs/lervo/main-red`
 * and reverts the merge when its parent passed; a passing commit that contains the red one clears
 * the mark. The marker is a commit whose parent is the red commit and whose tree holds one JSON
 * file, so pull request plans read it with Git alone.
 */

export const MAIN_RED_REF = "refs/lervo/main-red";
export const MAIN_RED_FILE = "main-red.json";
/** The run attempt whose result the guard keeps: it reruns only an earlier one. */
export const FINAL_ATTEMPT = 2;
const COMMIT = /^[0-9a-f]{40}$/u;
const MAXIMUM_FILES = 256;

/** The marker read from its JSON text, or null when it is not one this guard wrote. */
export function parseMainRed(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    value?.schemaVersion !== 1 ||
    !COMMIT.test(value.redCommit ?? "") ||
    !COMMIT.test(value.lastRedCommit ?? value.redCommit) ||
    !Array.isArray(value.failedFiles) ||
    !value.failedFiles.every(validTestFile) ||
    !Array.isArray(value.failedJobs) ||
    !value.failedJobs.every((job) => typeof job === "string") ||
    !validSearch(value.search) ||
    !(value.unwrittenStop === undefined || isFinding(value.unwrittenStop)) ||
    !(value.passedCommit === undefined || COMMIT.test(value.passedCommit))
  )
    return null;
  return {
    ...value,
    lastRedCommit: value.lastRedCommit ?? value.redCommit,
    selectFull: value.selectFull === true,
  };
}

/**
 * Steps that check committed CLI release metadata, which stays `exact` until the tag exists. The
 * release completion check is not one of them: a missing intent is a real break.
 */
export const RELEASE_METADATA_STEPS = new Set(["Verify release manifest", "Verify release SBOM"]);

/**
 * What failed in a run, from its failed jobs and each one's failed steps:
 * - `release_metadata`: only release metadata steps, which a release merge fails until its tag;
 * - `tests`: only test shards, so the failing files say what broke;
 * - `other`: anything else, such as lint, the build, or distribution checks.
 */
export function classifyFailure(jobs) {
  const failed = jobs.filter((job) => !CONSEQUENT_JOBS.has(job.name));
  if (failed.length === 0) return "other";
  if (
    failed.every(
      (job) => job.steps.length > 0 && job.steps.every((step) => RELEASE_METADATA_STEPS.has(step)),
    )
  )
    return "release_metadata";
  return failed.every((job) => TEST_JOB.test(job.name)) ? "tests" : "other";
}

/** The pull request number of a GitHub merge subject, or null for any other commit. */
export function mergedPullRequest(subject) {
  const match = /^Merge pull request #(\d+) from /u.exec(subject ?? "");
  return match ? Number(match[1]) : null;
}

/** The failing test files of a run's shard ledgers, sorted and bounded. */
export function failedLedgerFiles(ledgers) {
  const failed = new Set();
  for (const ledger of ledgers)
    for (const file of ledger?.files ?? [])
      if (file?.result === "failed" && validTestFile(file.file)) failed.add(file.file);
  return [...failed].sort().slice(0, MAXIMUM_FILES);
}

/**
 * The guard's decision for one finished push run on `main` (ADR-0725, decision 2).
 *
 * - `marker`: the current marker or null. `containsRed`, `precedesRed`, and `containsLastRed` say
 *   whether the finished commit contains or precedes the marker's first red commit, and whether it
 *   contains its latest. Checks finish out of order, so only a passing commit that contains the
 *   latest red one clears the mark.
 * - `kind`: `classifyFailure` of a failed run. `tagged`: whether the commit's CLI version is
 *   tagged now. `carriesRelease`: whether the merge brings a release preparation.
 * - `newestPush`: whether a cancelled run is still `main`'s newest push run. GitHub drops a waiting
 *   run for a newer one but promises no order, so the newest itself can be dropped (ADR-1044).
 * - `wholePass`: whether a passed run held every test shard. Any other pass, such as one on a
 *   landing's word or of documentation alone, says nothing about the mark (ADR-1187).
 * - `proofMissed`: whether a proof stood for a failing file (ADR-1215). `unwrittenStop`: the finding
 *   whose stop could not be written, or null; the marker keeps it until a later guard writes it.
 * - `selectionMiss`: whether the merged pull request's own affected selection skipped a failing
 *   file; null when that cannot be told.
 *
 * Actions: `none`; `rerun` the failed jobs once; `rerun_all`, plan included, for a release
 * metadata failure whose tag exists and for a cancelled newest push run; `mark` with `marker` and,
 * for a new break, `revert`; `clear`.
 */
export function decideMainGuard(input) {
  const { conclusion, attempt, marker, kind } = input;
  if (conclusion === "success") {
    const cause = attempt >= FINAL_ATTEMPT ? "flake" : null;
    return marker !== null && input.containsLastRed && input.wholePass
      ? { action: "clear", marker, cause }
      : { action: "none", cause };
  }
  // An older cancelled run gives no verdict, and a newer one follows it. Without the newest one,
  // `main`'s head would stay unverified until the next merge.
  if (conclusion === "cancelled" && input.newestPush && attempt < FINAL_ATTEMPT)
    return { action: "rerun_all", cause: "newest_push_dropped" };
  if (conclusion !== "failure" && conclusion !== "timed_out")
    return { action: "none", cause: null };
  // A release merge fails its `exact` metadata until the tag exists, and rerunning failed jobs
  // keeps that plan. Before the tag, nothing is red: the tag step reruns the whole run once it
  // tags. With the tag in place, a first failure reruns the whole run here; a metadata failure
  // that survives a full rerun with the tag in place is a real break and marks `main` red.
  if (kind === "release_metadata") {
    if (!input.tagged) return { action: "none", cause: "release_metadata" };
    if (attempt < FINAL_ATTEMPT) return { action: "rerun_all", cause: "release_metadata" };
    return mark(input);
  }
  if (attempt < FINAL_ATTEMPT) return { action: "rerun", cause: null };
  return mark(input);
}

/** The marker's failing jobs and files with a run's added, sorted and bounded. */
export function mergedFailures(marker, failedJobs, failedFiles) {
  const files = [...new Set([...(marker?.failedFiles ?? []), ...failedFiles])].sort();
  const jobs = [...new Set([...(marker?.failedJobs ?? []), ...failedJobs])].sort();
  return { failedJobs: jobs, failedFiles: files.slice(0, MAXIMUM_FILES) };
}

function mark({
  attempt,
  commit,
  subject,
  marker,
  containsRed,
  precedesRed,
  containsLastRed,
  parentPassed,
  carriesRelease,
  kind,
  failedJobs,
  failedFiles,
  proofMissed,
  unwrittenStop = null,
  selectionMiss,
  runId,
  now,
}) {
  const failures = mergedFailures(marker, failedJobs, failedFiles);
  // Without failing files, with more than the marker names, or with a failure outside the tests, the
  // files cannot stand for the break, so a pull request on this base runs the full suite.
  const selectFull =
    (marker?.selectFull ?? false) ||
    kind !== "tests" ||
    failedFiles.length === 0 ||
    failures.failedFiles.length >= MAXIMUM_FILES;
  const cause =
    kind === "release_metadata"
      ? "release_metadata"
      : proofMissed
        ? "proof_missed"
        : kind !== "tests" || failedFiles.length === 0 || selectionMiss === null
          ? "unknown"
          : selectionMiss
            ? "selection_miss"
            : "combined";
  const owed = marker?.unwrittenStop;
  const stop =
    unwrittenStop !== null && owed !== undefined
      ? joinFindings(owed, unwrittenStop, containsLastRed)
      : (unwrittenStop ?? owed);
  const bounded = {
    ...failures,
    selectFull,
    ...(stop === undefined ? {} : { unwrittenStop: stop }),
  };
  // A later commit of an already red `main` adds what it saw and becomes the latest red commit.
  if (marker !== null && containsRed) {
    // A pass that waited for the stop (ADR-1215) says nothing about a run that failed after it.
    const { passedCommit: _, ...standing } = marker;
    return {
      action: "mark",
      cause,
      marker: {
        ...standing,
        ...bounded,
        lastRedCommit: containsLastRed ? commit : marker.lastRedCommit,
      },
    };
  }
  const pullRequest = mergedPullRequest(subject);
  const next = {
    schemaVersion: 1,
    redCommit: commit,
    lastRedCommit: marker !== null && precedesRed ? marker.lastRedCommit : commit,
    run: runId,
    attempt,
    ...bounded,
    pullRequest,
    revertPullRequest: null,
    cause,
    at: now.toISOString(),
  };
  // An earlier commit that failed late moves the mark back to it; its revert is not certain.
  // Its revert pull request, if any, stays recorded, so a passing commit still closes it.
  if (marker !== null && precedesRed)
    return {
      action: "mark",
      cause,
      marker: { ...next, revertPullRequest: marker.revertPullRequest ?? null },
    };
  // A release merge is never reverted: its tag may already name its preparation (decision 4).
  // Stale release metadata is fixed by refreshing it, not by undoing the merge that outdated it.
  const revertable =
    parentPassed &&
    pullRequest !== null &&
    marker === null &&
    !carriesRelease &&
    kind !== "release_metadata";
  return {
    action: "mark",
    cause,
    marker: next,
    revert: revertable ? { pullRequest, commit } : null,
  };
}
