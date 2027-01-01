import { readFile, readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { mapBounded } from "./bounded-map.mjs";
import { isMainCheck } from "./ci-main-check.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { ciTestLedgerArtifact, ciTestLedgerArtifactShard } from "./ci-test-ledger-artifacts.mjs";
import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";
import { readCiTestLedgers } from "./ci-test-ledger-runs.mjs";
import {
  affordableCiTestHistoryRuns,
  affordsCiTestHistoryLookup,
  guardCiTestHistoryBudget,
} from "./ci-test-shadow-history-budget.mjs";
import {
  CODE_QUALITY_WORKFLOW_PATH,
  ciTestRunArtifactsPath,
  ciTestRunJobsPath,
  countCiTestShadowRuns,
  downloadCiTestHistoryArtifacts,
  listCiTestHistoryRuns,
  readCiTestHistoryApi,
} from "./ci-test-shadow-history-github.mjs";
import { openCiTestHistoryStore } from "./ci-test-shadow-history-store.mjs";
import { CI_TEST_INPUT_INDEX_ARTIFACT, readCiTestInputIndex } from "./ci-test-shadow-index.mjs";
import {
  CI_TEST_SHARD_JOB,
  CI_TEST_SHARD_STEP,
  holdsEveryCiTestShard,
} from "./ci-test-shard-jobs.mjs";
import { readGitHubApiBudget } from "./github-api-budget.mjs";

/**
 * Loads earlier Code quality runs for the shadow predictor (ADR-0565, Stage 2). Only runs of this
 * workflow in this repository count; forks never do. Only runs of the current run's event and head
 * branch are read: the toolchain digest G covers both, so another run's results can neither be
 * reused nor revoke a reuse. Each run is read from GitHub once and then handed from shadow to
 * shadow in the history store (ADR-0998).
 *
 * A run is trusted when it verified `main` (a check of `main`, pushed or dispatched, or the daily audit that succeeded with every
 * test shard of its matrix passing) or when it is a pull request whose test shards all succeeded.
 * A run is judged by its own matrix, so runs from before a shard count change still count.
 * Untrusted runs still load their ledgers, because a failure they recorded revokes reuse; a reused
 * result only ever comes from a trusted run. Any API or download failure makes the whole history
 * incomplete, so every file reruns.
 */
const unavailableCode = "ci_test_history_unavailable";
const missingLedgerCode = "ci_test_history_ledger_missing";
const budgetCode = "ci_test_history_api_budget";
const defaultMaximumPages = 10;
/** Runs read at once; each takes a few seconds to fetch. */
const defaultConcurrency = 8;

/** Whether `run` is the daily audit of `main`. */
const isDailyMainRun = ({ event, head_branch: branch }) =>
  event === "schedule" && branch === MAIN_BRANCH;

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
    (isMainCheck(run) || isDailyMainRun(run)) && run.conclusion === "success" && shardsPassed;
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

/**
 * Reads one run's files as the predictor's history entry. Every ledger must name that run, and
 * `published`, `{ trusted, shards, index }`, must all be there: `gh run download` succeeds when one
 * of several names is missing, and a ledger that went missing could hold the failure that revokes
 * reuse. A shard is known by its ledger, since `gh` unpacks a single artifact without its folder.
 */
async function readRunFiles({ run, published, directory }) {
  const { trusted } = published;
  const ledgers = await readCiTestLedgers(directory);
  const held = new Set(ledgers.map((ledger) => ledger.run.shard.index));
  if (published.shards.some((shard) => !held.has(shard))) throw new Error(missingLedgerCode);
  if (ledgers.some((ledger) => ledger.run.id !== String(run.id)))
    throw new Error("ci_test_history_run_mismatch");
  const files = new Map();
  for (const ledger of ledgers)
    for (const record of readCiTestLedgerFiles(ledger)) files.set(record.file, record);
  let index = null;
  if (published.index) {
    const indexPath = await findIndex(directory);
    if (indexPath === null) throw new Error("ci_test_history_index_missing");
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
  error?.message?.startsWith("ci_") ? error.message : unavailableCode;
/** Shards whose `Run tests` step started in this run, so their ledgers must exist. */
function shardsThatRanTests(jobs) {
  const shards = [];
  for (const job of jobs) {
    const shard = CI_TEST_SHARD_JOB.exec(job.name ?? "")?.[1];
    const step = (job.steps ?? []).find(({ name }) => name === CI_TEST_SHARD_STEP);
    if (shard && step && ["success", "failure", "cancelled"].includes(step.conclusion))
      shards.push(Number(shard));
  }
  return shards;
}

/** Whether a test shard of this run was given a machine, so it may have published a ledger. */
const startedShards = (jobs) =>
  jobs.some((job) => CI_TEST_SHARD_JOB.test(job.name ?? "") && job.conclusion !== "skipped");

/**
 * What one run published, as `{ trusted, shards, index }`: the shards that have a ledger, none for
 * a run that tested nothing, and whether its input index is needed and there. A run whose shards never started costs one request.
 */
async function inspectRun({ run, repository, request }) {
  const { jobs } = await request(ciTestRunJobsPath({ repository, runId: run.id }));
  if (!Array.isArray(jobs)) throw new Error(unavailableCode);
  const { trusted } = classifyCiTestHistoryRun({ run, jobs, repository });
  if (!startedShards(jobs)) return { trusted, shards: [], index: false };
  const { artifacts } = await request(ciTestRunArtifactsPath({ repository, runId: run.id }));
  if (!Array.isArray(artifacts)) throw new Error(unavailableCode);
  const live = artifacts.filter((artifact) => !artifact.expired).map((artifact) => artifact.name);
  const shards = live.map(ciTestLedgerArtifactShard).filter((shard) => shard !== null);
  if (shardsThatRanTests(jobs).some((shard) => !shards.includes(shard)))
    throw new Error(missingLedgerCode);
  const index = shards.length > 0 && trusted && live.includes(CI_TEST_INPUT_INDEX_ARTIFACT);
  return { trusted, shards, index };
}

const artifactNames = ({ shards, index }) => [
  ...shards.map(ciTestLedgerArtifact),
  ...(index ? [CI_TEST_INPUT_INDEX_ARTIFACT] : []),
];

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
      const published = await inspectRun({ run, repository, request });
      const names = artifactNames(published);
      const directory = store.runDirectory(run);
      if (names.length > 0) await download({ repository, runId: run.id, names, directory });
      store.add(run, published);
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

/**
 * The predictor's entries of every run that ran tests, just downloaded or from the store alike. One
 * that cannot be read, or lacks a file it published, leaves the store.
 */
async function readStoredRuns({ candidates, store }) {
  const entries = [];
  const problems = [];
  for (const run of candidates.filter((candidate) => store.get(candidate)?.shards.length > 0)) {
    const published = store.get(run);
    try {
      entries.push(await readRunFiles({ run, published, directory: store.runDirectory(run) }));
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
 * ran tests without a ledger, a published file that is missing, more than `maximumPages` pages of runs, or a run left for a later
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
  if (!affordsCiTestHistoryLookup({ budget: budget(), maximumPages }))
    return incomplete(budgetCode, github.requests());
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
