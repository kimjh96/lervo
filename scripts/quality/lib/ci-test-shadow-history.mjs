import { execFile } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";
import { readCiTestLedgers } from "./ci-test-ledger-runs.mjs";
import { readCiTestInputIndex } from "./ci-test-shadow-index.mjs";
import {
  CI_TEST_SHARD_COUNT,
  CI_TEST_SHARD_JOB,
  holdsEveryCiTestShard,
} from "./ci-test-shard-jobs.mjs";
import { readGitHubApiBudget, spendableGitHubApi } from "./github-api-budget.mjs";

/**
 * Loads earlier Code quality runs for the shadow predictor (ADR-0565, Stage 2) through the
 * read-only Actions API. Only runs of this workflow in this repository count; forks never do.
 * A run is trusted when it verified `main` (a push or the daily audit that succeeded with every
 * test shard of its matrix passing) or when it is a pull request whose test shards all succeeded.
 * A run is judged by its own matrix, so runs from before a shard count change still count.
 * Untrusted runs still load their ledgers, because a failure
 * they recorded revokes reuse; a reused result only ever comes from a trusted run. Any API or
 * download failure makes the whole history incomplete, so every file reruns.
 */
const WORKFLOW_PATH = ".github/workflows/code-quality.yml";
export const CI_TEST_INPUT_INDEX_ARTIFACT = "lervo-ci-test-input-index";
const ledgerArtifact = /^lervo-ci-test-ledger-\d+$/u;
const defaultMaximumPages = 10;
/**
 * The most requests one run of the window costs: its artifacts, its jobs, and `gh run download`,
 * which lists the run's artifacts and fetches each of its ledgers, one per test shard, and the index.
 */
export const CI_TEST_HISTORY_REQUESTS_PER_RUN = 4 + CI_TEST_SHARD_COUNT;
/** Runs read at once; the window holds over a hundred runs, each a few seconds to fetch. */
const defaultConcurrency = 8;
// A server error or a rate limit is worth one more try; anything else fails the run at once.
const transientFailure =
  /HTTP 5\d\d|HTTP 429|API rate limit exceeded|secondary rate limit|ETIMEDOUT|ECONNRESET/iu;
export const CI_TEST_HISTORY_RETRY_DELAYS_MS = Object.freeze([5_000, 20_000]);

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

/** Applies `task` to every item with at most `limit` in flight; results keep the input order. */
export async function mapBounded(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Reads one Actions API path with the job's read-only token. */
export async function readCiTestHistoryApi(path) {
  const { stdout } = await retryCiTestHistory(() =>
    execFileAsync("gh", ["api", path], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }),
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

/** Returns `{ use: false }` or `{ use: true, trusted }` for one run and its latest jobs. */
export function classifyCiTestHistoryRun({ run, jobs, repository }) {
  if (
    run?.path !== WORKFLOW_PATH ||
    run.status !== "completed" ||
    run.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository
  )
    return { use: false };
  const succeeded = new Set(
    (jobs ?? []).filter((job) => job.conclusion === "success").map((job) => job.name),
  );
  const shardsPassed = holdsEveryCiTestShard(succeeded);
  // A main run is cancelled when the next push supersedes it, and then holds partial ledgers;
  // only a main run that finished with every shard passing verified the branch.
  const verifiedMain =
    ["push", "schedule"].includes(run.event) &&
    run.head_branch === "main" &&
    run.conclusion === "success" &&
    shardsPassed;
  const pullRequestPassed = run.event === "pull_request" && shardsPassed;
  return { use: true, trusted: verifiedMain || pullRequestPassed };
}

async function findIndex(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const entry = entries.find(
    (candidate) => candidate.isFile() && candidate.name === "input-index.json",
  );
  return entry ? resolve(entry.parentPath, entry.name) : null;
}

/** Reads one downloaded run as the predictor's history entry; ledgers must name that run. */
export async function readCiTestHistoryRun({ run, trusted, directory }) {
  const ledgers = await readCiTestLedgers(directory);
  if (ledgers.some((ledger) => ledger.run.id !== String(run.id)))
    throw new Error("ci_test_history_run_mismatch");
  const files = new Map();
  for (const ledger of ledgers)
    for (const record of readCiTestLedgerFiles(ledger)) files.set(record.file, record);
  let index = null;
  const indexPath = trusted ? await findIndex(directory) : null;
  if (indexPath !== null) {
    index = readCiTestInputIndex(JSON.parse(await readFile(indexPath, "utf8")));
    if (index.run.id !== String(run.id) || index.run.revision !== ledgers[0].run.revision)
      throw new Error("ci_test_history_run_mismatch");
  }
  return {
    run: {
      id: String(run.id),
      event: run.event,
      branch: run.head_branch,
      trusted,
      availableAt: Date.parse(run.updated_at),
    },
    files,
    index,
  };
}

/** The workflows whose full runs end in a shadow; the base-change workflow calls Code quality. */
const SHADOW_WORKFLOWS = new Set([WORKFLOW_PATH, ".github/workflows/code-quality-base-change.yml"]);

/**
 * How many runs that can load a shadow history are in progress, this one included, in one
 * request; null when a full page leaves the count unknown.
 */
export async function countCiTestShadowRuns({ repository, request = readCiTestHistoryApi }) {
  const { workflow_runs: runs } = await request(
    `repos/${repository}/actions/runs?status=in_progress&per_page=100`,
  );
  if (!Array.isArray(runs)) throw new Error("ci_test_history_unavailable");
  return runs.length === 100 ? null : runs.filter((run) => SHADOW_WORKFLOWS.has(run.path)).length;
}

const failureCode = (error) =>
  error?.message?.startsWith("ci_") ? error.message : "ci_test_history_unavailable";
/** Shards whose `Run tests` step started in this run, so their ledgers must exist. */
function shardsThatRanTests(jobs) {
  const shards = [];
  for (const job of jobs) {
    const shard = CI_TEST_SHARD_JOB.exec(job.name ?? "")?.[1];
    const step = (job.steps ?? []).find(({ name }) => name === "Run tests");
    if (shard && step && ["success", "failure", "cancelled"].includes(step.conclusion))
      shards.push(Number(shard));
  }
  return shards;
}

/**
 * Guards a shadow's runs against what other work spends while they load. A run counted as not yet
 * started, and every other workflow, still spends meanwhile. On 2026-12-06 two shadows that each
 * passed the gate spent the token to its limit by 16:39Z, so release admission was refused at
 * 16:41Z (pli_f8c11f90). So the budget is read again before every `concurrency` runs start. What
 * the token lost since the previous reading is divided by the runs this shadow finished meanwhile,
 * and not by time: a batch whose first run finishes early ends an interval before the others
 * spend, and an estimate per interval then let the last batches spend into the reserve. Loading
 * goes on only while what is left above the reserve pays, at that cost per run, for three
 * batches: the runs in flight, the next batch, and one batch for the age of the reading. Loading
 * does not resume when the hour resets: the runs it skipped would be missing from a history called
 * complete. `run(task, skipped)` returns `skipped` for a run started after the budget stopped
 * paying.
 */
function budgetGuard({ budget, concurrency }) {
  const exposed = 3 * concurrency;
  let started = 0;
  let settled = 0;
  let settledThen = 0;
  let exhausted = false;
  let previous = null;
  const affordable = () => {
    if (!exhausted && started % concurrency === 0) {
      const now = budget();
      const lost = previous === null || now === null ? 0 : Math.max(0, previous - now.remaining);
      const perRun = Math.max(
        CI_TEST_HISTORY_REQUESTS_PER_RUN,
        lost / Math.max(1, settled - settledThen),
      );
      exhausted = spendableGitHubApi(now) < exposed * perRun;
      previous = now?.remaining ?? null;
      settledThen = settled;
    }
    started += 1;
    return !exhausted;
  };
  return {
    run: (task, skipped) => async (item) => {
      if (!affordable()) return skipped;
      try {
        return await task(item);
      } finally {
        settled += 1;
      }
    },
    exhausted: () => exhausted,
  };
}

/**
 * Loads every completed run of this workflow created since `since` (milliseconds), except the
 * current run. Loading fails closed: a page, run, job list, ledger or index that cannot be read,
 * a shard that ran tests without a ledger, or more than `maximumPages` pages of runs makes the
 * history incomplete, because the missing run could hold a failure. Runs load `concurrency` at
 * a time. A problem found while listing what runs published returns before any download, with
 * no entries. So does a token whose budget, less the release reserve, cannot pay for listing, or
 * for loading every run once per run in progress that may load the same window, or that stops
 * paying for the runs in flight while they load. Returns
 * `{ complete, entries, problems }`.
 */
export async function loadCiTestShadowHistory({
  repository,
  currentRunId,
  since,
  directory,
  maximumPages = defaultMaximumPages,
  concurrency = defaultConcurrency,
  request = readCiTestHistoryApi,
  download = downloadCiTestHistoryArtifacts,
  budget = readGitHubApiBudget,
  running = countCiTestShadowRuns,
}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository))
    throw new Error("ci_test_history_repository_invalid");
  // The shadow only observes, so it never spends the requests that release approval and tagging
  // need (ADR-0704). Without them the history is incomplete, which reruns every file.
  const outOfBudget = {
    complete: false,
    entries: [],
    problems: [{ run: null, code: "ci_test_history_api_budget" }],
  };
  if (spendableGitHubApi(budget()) < maximumPages) return outOfBudget;
  const created = encodeURIComponent(`>=${new Date(since).toISOString()}`);
  const problems = [];
  const runs = [];
  try {
    for (let page = 1; ; page += 1) {
      if (page > maximumPages) throw new Error("ci_test_history_too_many_runs");
      const { workflow_runs: batch } = await request(
        `repos/${repository}/actions/workflows/code-quality.yml/runs?status=completed&created=${created}&per_page=100&page=${page}`,
      );
      if (!Array.isArray(batch)) throw new Error("ci_test_history_unavailable");
      runs.push(...batch);
      if (batch.length < 100) break;
    }
  } catch (error) {
    return { complete: false, entries: [], problems: [{ run: null, code: failureCode(error) }] };
  }
  const candidates = runs
    .filter((candidate) => String(candidate.id) !== String(currentRunId))
    // A fork or another workflow is not this repository's verification at all.
    .filter((run) => classifyCiTestHistoryRun({ run, jobs: [], repository }).use)
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
  // Every run in progress may be loading a history of the same window, and a count read at the same
  // moment by shadows that start together is shared, so the token must pay for that many loads.
  let sharing;
  try {
    sharing = await running({ repository, request });
  } catch (error) {
    return { complete: false, entries: [], problems: [{ run: null, code: failureCode(error) }] };
  }
  if (
    sharing === null ||
    spendableGitHubApi(budget()) <
      Math.max(1, sharing) * candidates.length * CI_TEST_HISTORY_REQUESTS_PER_RUN
  )
    return outOfBudget;
  const guard = budgetGuard({ budget, concurrency });
  // First learn what every run published. An incomplete history reruns every file whatever the
  // other runs hold, so one run that cannot load ends loading before any download.
  const inspected = await mapBounded(
    candidates,
    concurrency,
    guard.run(async (run) => {
      try {
        const [{ artifacts }, { jobs }] = await Promise.all([
          request(`repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`),
          request(`repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`),
        ]);
        if (!Array.isArray(artifacts) || !Array.isArray(jobs))
          throw new Error("ci_test_history_unavailable");
        const live = artifacts
          .filter((artifact) => !artifact.expired)
          .map((artifact) => artifact.name);
        const ledgers = live.filter((name) => ledgerArtifact.test(name));
        if (
          shardsThatRanTests(jobs).some(
            (shard) => !ledgers.includes(`lervo-ci-test-ledger-${shard}`),
          )
        )
          throw new Error("ci_test_history_ledger_missing");
        if (ledgers.length === 0) return null;
        const { trusted } = classifyCiTestHistoryRun({ run, jobs, repository });
        const names = [...ledgers];
        if (trusted && live.includes(CI_TEST_INPUT_INDEX_ARTIFACT))
          names.push(CI_TEST_INPUT_INDEX_ARTIFACT);
        return { run, trusted, names };
      } catch (error) {
        return { run, problem: failureCode(error) };
      }
    }, null),
  );
  for (const { run, problem } of inspected.filter((item) => item?.problem))
    problems.push({ run: String(run.id), code: problem });
  if (problems.length > 0) return { complete: false, entries: [], problems };
  const loaded = await mapBounded(
    inspected.filter(Boolean),
    concurrency,
    guard.run(async ({ run, trusted, names }) => {
      try {
        const runDirectory = resolve(directory, String(run.id));
        await download({ repository, runId: run.id, names, directory: runDirectory });
        return { entry: await readCiTestHistoryRun({ run, trusted, directory: runDirectory }) };
      } catch (error) {
        return { problem: { run: String(run.id), code: failureCode(error) } };
      }
    }, {}),
  );
  if (guard.exhausted()) return outOfBudget;
  for (const { problem } of loaded) if (problem) problems.push(problem);
  const entries = loaded.filter(({ entry }) => entry).map(({ entry }) => entry);
  return { complete: problems.length === 0, entries, problems };
}
