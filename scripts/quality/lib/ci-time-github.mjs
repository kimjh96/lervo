// What the time watch reads from GitHub and its artifacts (ADR-1224).
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { listEndedRuns } from "./ci-ended-runs.mjs";
import { commitFetched, gitIn } from "./ci-git-commits.mjs";
import { githubApi, readCoreBudget } from "./ci-github-rest.mjs";
import { wholeMainRuns } from "./ci-main-whole-run.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { ciTestLedgerArtifactShard } from "./ci-test-ledger-artifacts.mjs";
import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";
import { readCiTestLedgerRun, readCiTestLedgers } from "./ci-test-ledger-runs.mjs";
import {
  ciTestRunArtifactsPath,
  ciTestRunJobsPath,
  downloadCiTestHistoryArtifacts,
  readCiTestHistoryApi,
} from "./ci-test-shadow-history-github.mjs";
import { JOBS_WINDOW_MS } from "./ci-time-sweep.mjs";
import { isLandingBranch } from "./landing-queue.mjs";

/** The hourly requests a sweep leaves to the checks and the releases (ADR-0718). */
const REQUESTS_LEFT = 400;

async function leavesRequests(readBudget) {
  const budget = await readBudget();
  return budget !== null && budget.remaining > REQUESTS_LEFT;
}

/** A whole run's file times and what each file read, or `null` when a shard's ledger is gone. */
async function readWholeRun({ repository, request, download, directory, runId }) {
  const { artifacts } = await request(ciTestRunArtifactsPath({ repository, runId }));
  const names = artifacts
    .filter(({ name, expired }) => ciTestLedgerArtifactShard(name) !== null && !expired)
    .map(({ name }) => name);
  if (names.length === 0) return null;
  await download({ repository, runId, names, directory });
  try {
    const { revision, complete, weights } = await readCiTestLedgerRun(directory);
    if (!complete) return null;
    const ledgers = await readCiTestLedgers(directory);
    const inputs = new Map(
      ledgers.flatMap(readCiTestLedgerFiles).map(({ file, inputs: read }) => [file, read]),
    );
    const at = ledgers[0].run.observedAt;
    return { revision, at, weights, inputs: (file) => inputs.get(file) ?? [] };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The ports of `sweepTimes`. */
export async function timeWatchPorts({
  root,
  repository,
  work,
  now,
  request = readCiTestHistoryApi,
  download = downloadCiTestHistoryArtifacts,
  readBudget = () => readCoreBudget(githubApi()),
}) {
  const ended = await listEndedRuns({ repository, since: now - JOBS_WINDOW_MS, now, request });
  const ask = gitIn(root);
  return {
    wholeRuns: await wholeMainRuns(request, repository),
    readWholeRun: (runId) =>
      readWholeRun({
        repository,
        request,
        download,
        runId,
        directory: resolve(work, `run-${runId}`),
      }),
    endedRuns: ended.filter(
      ({ conclusion, head_branch: branch }) =>
        conclusion === "success" && (branch === MAIN_BRANCH || isLandingBranch(branch)),
    ),
    readJobs: async (runId) => (await request(ciTestRunJobsPath({ repository, runId }))).jobs,
    git: {
      ask,
      owner: repository.split("/")[0],
      fetched: (commit) => commitFetched(ask, commit),
    },
    mayAsk: () => leavesRequests(readBudget),
  };
}
