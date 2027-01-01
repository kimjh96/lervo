// What earlier Code quality runs say of their test files (ADR-1183, step 3), read from the ledgers
// they published. Each run is downloaded once.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { PAGE_SIZE, allPages } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { ciTestLedgerArtifactShard } from "./ci-test-ledger-artifacts.mjs";
import {
  ciTestRunArtifactsPath,
  downloadCiTestHistoryArtifacts,
} from "./ci-test-shadow-history-github.mjs";
import { readCiTestLedgers } from "./ci-test-ledger-runs.mjs";

/** The tools a run tested with: any difference ends a proof. */
export const runtimeOf = ({ toolchain }) =>
  `${toolchain?.components?.runtime}; ${toolchain?.components?.platform}`;

/** What Git is given from a ledger: the full name of a commit or a tree, and never an option. */
const OBJECT_NAME = /^[0-9a-f]{40}$/u;

/** The commit and the tree that `run` tested; without a tree when one of them names no object. */
function testedTree({ revision, tree = null, parents = [] }) {
  const named = [revision, tree, ...parents].every((name) => OBJECT_NAME.test(name));
  return named ? { revision, tree, parents } : { revision: null, tree: null, parents: [] };
}

/** A run's ledgers as one: its commit, its tools, and each test file's result. */
export function summarizeLedgers(ledgers) {
  const [{ run }] = ledgers;
  const files = new Map();
  for (const ledger of ledgers)
    for (const { file, result, failures = [] } of ledger.files)
      // A shard that was cut off may have passed a file only so far.
      if (result === "failed" || !ledger.partial) files.set(file, { result, failures });
  return {
    attempt: run.attempt,
    ...testedTree(run),
    runtime: runtimeOf(ledgers[0]),
    files,
  };
}

/** `read(run)` answers `summarizeLedgers`, or `null` for a run that published no ledger. */
export function createRunLedgers({
  repository,
  directory,
  request,
  download = downloadCiTestHistoryArtifacts,
}) {
  const kept = new Map();
  async function read(runId) {
    const { artifacts } = await request(ciTestRunArtifactsPath({ repository, runId }));
    const names = artifacts
      .filter(({ name, expired }) => ciTestLedgerArtifactShard(name) !== null && !expired)
      .map(({ name }) => name);
    if (names.length === 0) return null;
    const target = resolve(directory, String(runId));
    await download({ repository, runId, names, directory: target });
    try {
      return summarizeLedgers(await readCiTestLedgers(target));
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  }
  return {
    read({ id }) {
      if (!kept.has(id)) kept.set(id, read(id));
      return kept.get(id);
    },
  };
}

const DAY_MS = 86_400_000;
/** About 260 runs end a day; GitHub lists no more than 1,000 of one range. */
const MAXIMUM_PAGES = 10;

/** Every ended Code quality run of this repository's own branches since `since`, newest first. */
export async function listEndedRuns({ repository, since, now, request }) {
  const runs = new Map();
  const text = (time) => new Date(time).toISOString();
  for (let day = since; day < now; day += DAY_MS) {
    const range = `${text(day)}..${text(Math.min(day + DAY_MS, now))}`;
    const listed = await allPages(
      request,
      `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?status=completed&created=${range}`,
      ({ workflow_runs: batch }) => batch,
      { pageLimit: MAXIMUM_PAGES },
    );
    // The list stops there without a word, and a run left out can be the one that passed.
    if (listed.length === MAXIMUM_PAGES * PAGE_SIZE) throw new Error("ci_proof_runs_too_many");
    for (const run of listed)
      if (run.head_repository?.full_name === repository) runs.set(run.id, run);
  }
  return [...runs.values()].toSorted((left, right) => right.id - left.id);
}
