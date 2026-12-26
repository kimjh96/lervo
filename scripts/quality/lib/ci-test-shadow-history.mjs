import { readFile, readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";
import { readCiTestLedgers } from "./ci-test-ledger-runs.mjs";
import {
  affordableCiTestHistoryRuns,
  guardCiTestHistoryBudget,
  mapBounded,
} from "./ci-test-shadow-history-budget.mjs";
import {
  CODE_QUALITY_WORKFLOW_PATH,
  countCiTestShadowRuns,
  downloadCiTestHistoryArtifacts,
  listCiTestHistoryRuns,
  readCiTestHistoryApi,
} from "./ci-test-shadow-history-github.mjs";
import { openCiTestHistoryStore } from "./ci-test-shadow-history-store.mjs";
import { readCiTestInputIndex } from "./ci-test-shadow-index.mjs";
import { CI_TEST_SHARD_JOB, holdsEveryCiTestShard } from "./ci-test-shard-jobs.mjs";
import { readGitHubApiBudget, spendableGitHubApi } from "./github-api-budget.mjs";

/**
 * Loads earlier Code quality runs for the shadow predictor (ADR-0565, Stage 2). Only runs of this
 * workflow in this repository count; forks never do. Only runs of the current run's event and head
 * branch are read: the toolchain digest G covers both, so another run's results can neither be
 * reused nor revoke a reuse. Each run is read from GitHub once and then handed from shadow to
 * shadow in the history store (ADR-0998).
 *
 * A run is trusted when it verified `main` (a push or the daily audit that succeeded with every
 * test shard of its matrix passing) or when it is a pull request whose test shards all succeeded.
 * A run is judged by its own matrix, so runs from before a shard count change still count.
 * Untrusted runs still load their ledgers, because a failure they recorded revokes reuse; a reused
 * result only ever comes from a trusted run. Any API or download failure makes the whole history
 * incomplete, so every file reruns.
 */
const inputIndexArtifact = "lervo-ci-test-input-index";
const ledgerArtifact = /^lervo-ci-test-ledger-\d+$/u;
const defaultMaximumPages = 10;
/** Runs read at once; each takes a few seconds to fetch. */
const defaultConcurrency = 8;

/** Returns `{ use: false }` or `{ use: true, trusted }` for one run and its latest jobs. */
export function classifyCiTestHistoryRun({ run, jobs, repository }) {
  if (
    run?.path !== CODE_QUALITY_WORKFLOW_PATH ||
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

/** Whether a test shard of this run was given a machine, so it may have published a ledger. */
const startedShards = (jobs) =>
  jobs.some((job) => CI_TEST_SHARD_JOB.test(job.name ?? "") && job.conclusion !== "skipped");

/**
 * What one run published, as `{ trusted, names }`, where `names` are the artifacts to download and
 * is empty for a run that tested nothing. A run whose shards never started costs one request.
 */
async function inspectRun({ run, repository, request }) {
  const { jobs } = await request(
    `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  if (!Array.isArray(jobs)) throw new Error("ci_test_history_unavailable");
  const { trusted } = classifyCiTestHistoryRun({ run, jobs, repository });
  if (!startedShards(jobs)) return { trusted, names: [] };
  const { artifacts } = await request(
    `repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`,
  );
  if (!Array.isArray(artifacts)) throw new Error("ci_test_history_unavailable");
  const live = artifacts.filter((artifact) => !artifact.expired).map((artifact) => artifact.name);
  const names = live.filter((name) => ledgerArtifact.test(name));
  if (shardsThatRanTests(jobs).some((shard) => !names.includes(`lervo-ci-test-ledger-${shard}`)))
    throw new Error("ci_test_history_ledger_missing");
  if (names.length > 0 && trusted && live.includes(inputIndexArtifact))
    names.push(inputIndexArtifact);
  return { trusted, names };
}

/** Passes GitHub reads through and counts them; a retried read counts once. */
function countReads({ request, download }) {
  let requests = 0;
  return {
    request: (path) => {
      requests += 1;
      return request(path);
    },
    // `gh run download` lists the run's artifacts, then fetches each.
    download: (options) => {
      requests += 1 + options.names.length;
      return download(options);
    },
    requests: () => requests,
  };
}

const incomplete = (code, requests) => ({
  complete: false,
  entries: [],
  problems: [{ run: null, code }],
  reads: { listed: null, store: null, stored: 0, read: 0, deferred: null, requests },
});
const budgetCode = "ci_test_history_api_budget";

/**
 * Reads the runs the store lacks, newest first, as far as this shadow's share of the token above
 * the release reserve pays, and adds each to the store. Returns how many it read and left, and a
 * problem for each run it could not read.
 */
async function readFreshRuns({ fresh, sharing, store, concurrency, repository, github, budget }) {
  const { request, download } = github;
  const problems = [];
  const readRun = async (run) => {
    try {
      const { trusted, names } = await inspectRun({ run, repository, request });
      const directory = store.runDirectory(run);
      if (names.length > 0) await download({ repository, runId: run.id, names, directory });
      store.add(run, { trusted, tests: names.length > 0 });
    } catch (error) {
      await store.drop(run);
      problems.push({ run: String(run.id), code: failureCode(error) });
    }
    return true;
  };
  const affordable = fresh.slice(0, affordableCiTestHistoryRuns({ budget: budget(), sharing }));
  const guard = guardCiTestHistoryBudget({ budget, concurrency });
  const outcomes = await mapBounded(affordable, concurrency, guard.run(readRun, false));
  const read = outcomes.filter(Boolean).length;
  const deferred = fresh.length - read;
  if (deferred > 0) problems.unshift({ run: null, code: budgetCode });
  return { read, deferred, problems };
}

/** The predictor's entries of every stored run that ran tests; an unreadable one leaves the store. */
async function readStoredRuns({ candidates, store }) {
  const entries = [];
  const problems = [];
  for (const run of candidates.filter((candidate) => store.get(candidate)?.tests)) {
    const { trusted } = store.get(run);
    try {
      entries.push(
        await readCiTestHistoryRun({ run, trusted, directory: store.runDirectory(run) }),
      );
    } catch (error) {
      await store.drop(run);
      problems.push({ run: String(run.id), code: failureCode(error) });
    }
  }
  return { entries, problems };
}

/**
 * Loads every completed run of this workflow for one `event` and head `branch` created since
 * `since` (milliseconds), except the current run. Runs an earlier shadow read come from its store;
 * the rest come from GitHub, `concurrency` at a time. Everything read so far is left in `directory`
 * for the next shadow, whatever else failed, so a window too large for one shadow is finished by
 * the next.
 *
 * Loading fails closed: a page, run, job list, ledger or index that cannot be read, a shard that
 * ran tests without a ledger, more than `maximumPages` pages of runs, or a run left for a later
 * shadow makes the history incomplete, because the missing run could hold a failure. Returns
 * `{ complete, entries, problems, reads }`, where `reads` says what the load cost.
 */
export async function loadCiTestShadowHistory({
  repository,
  currentRunId,
  event,
  branch,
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
  if (!event || !branch) throw new Error("ci_test_history_scope_invalid");
  const github = countReads({ request, download });
  // The shadow only observes, so it never spends the requests that release approval and tagging
  // need (ADR-0704). Without them the history is incomplete, which reruns every file.
  if (spendableGitHubApi(budget()) < maximumPages) return incomplete(budgetCode, github.requests());
  let runs;
  let sharing;
  try {
    const window = { event, branch, since, maximumPages };
    runs = await listCiTestHistoryRuns({ repository, ...window, request: github.request });
    sharing = await running({ repository, request: github.request });
  } catch (error) {
    return incomplete(failureCode(error), github.requests());
  }
  const candidates = runs
    .filter((candidate) => String(candidate.id) !== String(currentRunId))
    // A fork or another workflow is not this repository's verification at all.
    .filter((run) => classifyCiTestHistoryRun({ run, jobs: [], repository }).use)
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));

  // The store takes its final name only once it is whole, so a job stopped halfway publishes none
  // and the next shadow falls back to the store before it.
  const loading = `${directory}.loading`;
  const store = await openCiTestHistoryStore({
    repository,
    candidates,
    directory: loading,
    request: github.request,
    download: github.download,
    failureCode,
  });
  const fresh = candidates.filter((run) => !store.get(run));
  const { read, deferred, problems } = await readFreshRuns({
    fresh,
    sharing,
    store,
    concurrency,
    repository,
    github,
    budget,
  });
  const stored = await readStoredRuns({ candidates, store });
  problems.push(...stored.problems);
  await store.save();
  await rm(directory, { recursive: true, force: true });
  await rename(loading, directory);
  return {
    complete: problems.length === 0,
    entries: stored.entries,
    problems,
    reads: {
      listed: candidates.length,
      store: store.source,
      stored: candidates.length - fresh.length,
      read,
      deferred,
      requests: github.requests(),
    },
  };
}
