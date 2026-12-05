import { validTestFile } from "./ci-test-selection.mjs";

/**
 * ADR-0725, decision 2: what the main guard does after a Code quality push run on `main` ends.
 * A first failure reruns the failed jobs once; a second marks `main` red in `refs/lervo/main-red`
 * and reverts the merge when its parent passed; a passing commit that contains the red one clears
 * the mark. The marker is a commit whose parent is the red commit and whose tree holds one JSON
 * file, so pull request plans read it with Git alone.
 */

export const MAIN_RED_REF = "refs/lervo/main-red";
export const MAIN_RED_FILE = "main-red.json";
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
    !Array.isArray(value.failedFiles) ||
    !value.failedFiles.every(validTestFile) ||
    !Array.isArray(value.failedJobs) ||
    !value.failedJobs.every((job) => typeof job === "string")
  )
    return null;
  return value;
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
 * The guard's decision. `marker` is the current marker or null. `relation` says how the finished
 * commit relates to the marker's red commit: `contains`, `precedes`, or `unrelated`. `parentPassed`
 * is true only when the first parent's own push check passed.
 *
 * - `none`: nothing to do.
 * - `rerun`: rerun the failed jobs once, as a flaky test should not turn `main` red.
 * - `mark`: write `marker`; with `revert`, also open a revert of that merge.
 * - `clear`: delete the marker and close its revert pull request, if one is open.
 */
export function decideMainGuard({
  conclusion,
  attempt,
  commit,
  subject,
  marker,
  relation,
  parentPassed,
  failedJobs,
  failedFiles,
  runId,
  now,
}) {
  if (conclusion === "success")
    return marker !== null && relation === "contains"
      ? { action: "clear", marker }
      : { action: "none" };
  if (conclusion !== "failure" && conclusion !== "timed_out") return { action: "none" };
  if (attempt < 2) return { action: "rerun" };
  const files = [...new Set([...(marker?.failedFiles ?? []), ...failedFiles])].sort();
  const jobs = [...new Set([...(marker?.failedJobs ?? []), ...failedJobs])].sort();
  // A later commit of an already red `main` only adds what it saw; it is not a new break.
  if (marker !== null && relation === "contains")
    return {
      action: "mark",
      marker: { ...marker, failedFiles: files.slice(0, MAXIMUM_FILES), failedJobs: jobs },
    };
  const pullRequest = mergedPullRequest(subject);
  const next = {
    schemaVersion: 1,
    redCommit: commit,
    run: runId,
    attempt,
    failedJobs: jobs,
    failedFiles: files.slice(0, MAXIMUM_FILES),
    pullRequest,
    revertPullRequest: null,
    at: now.toISOString(),
  };
  // An earlier commit that failed late moves the mark back to it; its revert is not certain.
  if (marker !== null && relation === "precedes") return { action: "mark", marker: next };
  return {
    action: "mark",
    marker: next,
    revert:
      parentPassed && pullRequest !== null && marker === null ? { pullRequest, commit } : null,
  };
}
