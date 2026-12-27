import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";

/**
 * What the test reuse shadow (ADR-0565, Stage 2) asks of GitHub: the runs of its history window,
 * the runs in progress that share its token, and the artifacts of one run. Everything goes through
 * the read-only Actions API.
 */
export const CODE_QUALITY_WORKFLOW_PATH = ".github/workflows/code-quality.yml";
const pageSize = 100;
/** One page of runs or jobs is a few megabytes at most. */
const responseLimitBytes = 16 * 1024 * 1024;

/** The Actions API path of the latest attempt's jobs of one run. */
export const ciTestRunJobsPath = ({ repository, runId }) =>
  `repos/${repository}/actions/runs/${runId}/jobs?filter=latest&per_page=${pageSize}`;

/** The Actions API path of the artifacts one run published. */
export const ciTestRunArtifactsPath = ({ repository, runId }) =>
  `repos/${repository}/actions/runs/${runId}/artifacts?per_page=${pageSize}`;

/** The Actions API path of the repository's newest artifacts called `name`. */
export const ciTestNamedArtifactsPath = ({ repository, name }) =>
  `repos/${repository}/actions/artifacts?name=${name}&per_page=${pageSize}`;

// A server error or a rate limit is worth one more try; anything else fails the run at once.
const transientFailure =
  /HTTP 5\d\d|HTTP 429|API rate limit exceeded|secondary rate limit|ETIMEDOUT|ECONNRESET/iu;
const CI_TEST_HISTORY_RETRY_DELAYS_MS = Object.freeze([5_000, 20_000]);

const execFileAsync = promisify(execFile);
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** Runs `operation`, retrying transient GitHub failures after each of `delays`. */
export async function retryCiTestHistory(
  operation,
  { delays = CI_TEST_HISTORY_RETRY_DELAYS_MS, wait = sleep } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const text = [error?.stderr, error?.message].filter(Boolean).join("\n");
      if (attempt >= delays.length || !transientFailure.test(text)) throw error;
      await wait(delays[attempt]);
    }
  }
}

/** Reads one Actions API path with the job's read-only token. */
export async function readCiTestHistoryApi(path) {
  const { stdout } = await retryCiTestHistory(() =>
    execFileAsync("gh", ["api", path], { encoding: "utf8", maxBuffer: responseLimitBytes }),
  );
  return JSON.parse(stdout);
}

/**
 * Downloads named artifacts of one run into `directory`. `gh` refuses to overwrite a file, so
 * each attempt starts from an empty directory rather than a partial earlier download.
 */
export async function downloadCiTestHistoryArtifacts({
  repository,
  runId,
  names,
  directory,
  exec = execFileAsync,
  retry = {},
}) {
  await retryCiTestHistory(async () => {
    await rm(directory, { recursive: true, force: true });
    return exec("gh", [
      "run",
      "download",
      String(runId),
      "-R",
      repository,
      "-D",
      directory,
      ...names.flatMap((name) => ["-n", name]),
    ]);
  }, retry);
}

/**
 * Every completed Code quality run of one event and head branch created since `since`
 * (milliseconds). More than `maximumPages` pages is an error, because a run left out could hold a
 * failure.
 */
export async function listCiTestHistoryRuns({
  repository,
  event,
  branch,
  since,
  maximumPages,
  request,
}) {
  const filter = new URLSearchParams({
    status: "completed",
    event,
    branch,
    created: `>=${new Date(since).toISOString()}`,
    per_page: String(pageSize),
  });
  const workflow = basename(CODE_QUALITY_WORKFLOW_PATH);
  const runs = [];
  for (let page = 1; ; page += 1) {
    if (page > maximumPages) throw new Error("ci_test_history_too_many_runs");
    const { workflow_runs: batch } = await request(
      `repos/${repository}/actions/workflows/${workflow}/runs?${filter}&page=${page}`,
    );
    if (!Array.isArray(batch)) throw new Error("ci_test_history_unavailable");
    runs.push(...batch);
    if (batch.length < pageSize) return runs;
  }
}

/** The workflows whose full runs end in a shadow; the base-change workflow calls Code quality. */
const SHADOW_WORKFLOWS = new Set([
  CODE_QUALITY_WORKFLOW_PATH,
  ".github/workflows/code-quality-base-change.yml",
]);

/**
 * How many runs that can load a shadow history are in progress, this one included, in one
 * request; null when a full page leaves the count unknown.
 */
export async function countCiTestShadowRuns({ repository, request = readCiTestHistoryApi }) {
  const { workflow_runs: runs } = await request(
    `repos/${repository}/actions/runs?status=in_progress&per_page=${pageSize}`,
  );
  if (!Array.isArray(runs)) throw new Error("ci_test_history_unavailable");
  return runs.length === pageSize
    ? null
    : runs.filter((run) => SHADOW_WORKFLOWS.has(run.path)).length;
}
