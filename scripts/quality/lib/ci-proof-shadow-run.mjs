// The two steps of a sweep that read and write GitHub's artifacts (ADR-1183, step 3).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { githubApi, readCoreBudget } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { workspaceBuilders } from "./ci-proof-build.mjs";
import { gitIn, proofGit } from "./ci-proof-git.mjs";
import { readProofs } from "./ci-proof-ledger.mjs";
import { environmentChange, falseMarks } from "./ci-proof-marks.mjs";
import { workspaceEntries } from "./ci-proof-modules.mjs";
import { readProofRecords } from "./ci-proof-record.mjs";
import { createRunLedgers, listEndedRuns, summarizeLedgers } from "./ci-proof-run-ledgers.mjs";
import { SETTLEMENTS, shadowReport } from "./ci-proof-shadow-report.mjs";
import { readLocalState, readShadowState, writeShadowState } from "./ci-proof-shadow-state.mjs";
import { WINDOW_MS, findFailures, judgeFailures } from "./ci-proof-shadow-sweep.mjs";
import { compareTrees } from "./ci-proof-trees.mjs";
import { readTries } from "./ci-proof-tries.mjs";
import { readVitestAliases } from "./ci-proof-vite.mjs";
import { ciTestLedgerArtifactShard } from "./ci-test-ledger-artifacts.mjs";
import { readCiTestLedgers } from "./ci-test-ledger-runs.mjs";
import {
  ciTestNamedArtifactsPath,
  ciTestRunArtifactsPath,
  downloadCiTestHistoryArtifacts,
  readCiTestHistoryApi,
} from "./ci-test-shadow-history-github.mjs";

/** The hourly requests a sweep leaves to the checks and the releases (ADR-0718). */
const REQUESTS_LEFT = 400;
/** What the test job publishes of each shard that recorded functions. */
const FUNCTIONS_ARTIFACT = "lervo-ci-test-functions-";
const REPOSITORY = new URL("../../../", import.meta.url);

const request = readCiTestHistoryApi;

async function mayAsk() {
  const budget = await readCoreBudget(githubApi());
  return budget !== null && budget.remaining > REQUESTS_LEFT;
}

/** Writes the state with the new failures to `output`, and answers the trees to run and the notes. */
export async function runFind({ root, repository, work, output, now }) {
  const { state, from } = await readShadowState({
    repository,
    directory: resolve(work, "state"),
    request,
  });
  const runs = await listEndedRuns({ repository, since: now - WINDOW_MS, now, request });
  const { trees, notes } = await findFailures({
    state,
    runs,
    ledgers: createRunLedgers({ repository, directory: resolve(work, "ledgers"), request }),
    git: proofGit({ git: gitIn(root) }),
    budget: mayAsk,
    now,
  });
  if (from === null)
    notes.push("ci_proof_shadow_started: no earlier sweep left a state, so the count starts here.");
  state.notes = notes;
  await writeShadowState(output, state);
  return { trees, notes };
}

/** The whole runs of `main` that recorded functions, newest first, as run IDs. */
async function recordedWholeRuns(repository) {
  const { artifacts } = await request(
    ciTestNamedArtifactsPath({ repository, name: `${FUNCTIONS_ARTIFACT}1` }),
  );
  return artifacts
    .filter(({ expired, workflow_run: run }) => !expired && run?.head_branch === MAIN_BRANCH)
    .map(({ workflow_run: run }) => run.id)
    .toSorted((left, right) => right - left);
}

async function readWholeRun({ repository, runId, directory }) {
  const { artifacts } = await request(ciTestRunArtifactsPath({ repository, runId }));
  const names = artifacts
    .map(({ name }) => name)
    .filter(
      (name) => name.startsWith(FUNCTIONS_ARTIFACT) || ciTestLedgerArtifactShard(name) !== null,
    );
  await downloadCiTestHistoryArtifacts({ repository, runId, names, directory });
  const ledgers = await readCiTestLedgers(directory);
  const functions = await readProofRecords(directory);
  return {
    ...summarizeLedgers(ledgers),
    proofs: ledgers.map((ledger) => readProofs(ledger, functions)),
  };
}

/** The false marks between the two newest recorded whole runs, or `null` when they are counted. */
async function countWholeRuns({ root, repository, work, entries, builders, counted }) {
  const [to, from] = await recordedWholeRuns(repository);
  if (from === undefined || counted.some((pair) => pair.to === to)) return null;
  const read = (runId) =>
    readWholeRun({ repository, runId, directory: resolve(work, `whole-${runId}`) });
  const [before, after] = [await read(from), await read(to)];
  return {
    from,
    to,
    ...falseMarks({
      before: before.proofs,
      after: after.files,
      trees: compareTrees(root, before.tree, after.tree),
      entries,
      builders,
      environmentChanged: environmentChange(before.runtime, after.runtime),
    }),
  };
}

/** Marks what the jobs left below `tries`, and writes the next state and the report to `output`. */
export async function runMark({ root, repository, work, found, tries, output, now }) {
  const state = await readLocalState(found);
  const { notes = [], ...kept } = state;
  const { countFrom, settled } = JSON.parse(
    await readFile(new URL(SETTLEMENTS, REPOSITORY), "utf8"),
  );
  const entries = workspaceEntries(await readVitestAliases(root), root);
  const builders = workspaceBuilders(root);
  const git = proofGit({ git: gitIn(root) });
  for (const entry of kept.failures)
    if (entry.failed === undefined && entry.asked > 0)
      for (const tested of [entry, ...entry.passes]) git.reaches(tested, tested.head);
  judgeFailures({
    state: kept,
    tries: await readTries(tries),
    settled,
    root,
    entries,
    builders,
    now,
  });
  try {
    const pair = await countWholeRuns({
      root,
      repository,
      work,
      entries,
      builders,
      counted: kept.wholeRuns,
    });
    if (pair !== null) kept.wholeRuns.push(pair);
  } catch (error) {
    // The failures are already marked; the next sweep counts this pair.
    notes.push(`ci_proof_whole_runs_unread: ${error.message}`);
  }
  await writeShadowState(output, kept);
  return shadowReport({ state: kept, countFrom, repository, now, notes });
}
