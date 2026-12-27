import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { ciTestNamedArtifactsPath } from "./ci-test-shadow-history-github.mjs";

/**
 * The history store (ADR-0998): the ledgers and input index of every run an earlier shadow read,
 * as each run published them, so the next shadow of the same event and head branch reads only the
 * runs that finished since. It is a rebuildable copy. A store that is missing or cannot be read
 * costs requests, never correctness: the run list always comes from GitHub, and a run the store
 * lacks is read again. A run is known by its ID and attempt, because a rerun replaces its ledgers.
 *
 * Layout: `history.json` names the runs, whether each is trusted, the shards whose ledgers it
 * published and whether it published an input index; `runs/<id>/` holds those files. The list is
 * what a reader compares the files with, so a file that went missing is noticed.
 */
const storeArtifact = "lervo-ci-test-history";
const storeContract = "lervo-ci-test-history-v1";
const listName = "history.json";
const runsDirectory = "runs";
const invalidStore = "ci_test_history_store_invalid";

const validRun = (run) =>
  /^\d+$/u.test(run?.id ?? "") &&
  Number.isSafeInteger(run.attempt) &&
  typeof run.trusted === "boolean" &&
  Array.isArray(run.shards) &&
  run.shards.every((shard) => Number.isSafeInteger(shard) && shard > 0) &&
  typeof run.index === "boolean";

/** The newest live store that a run of the window published, as its run ID, or null. */
async function findStoreRun({ repository, candidates, request }) {
  const { artifacts } = await request(
    ciTestNamedArtifactsPath({ repository, name: storeArtifact }),
  );
  if (!Array.isArray(artifacts)) throw new Error("ci_test_history_unavailable");
  const window = new Set(candidates.map((run) => String(run.id)));
  const [newest] = artifacts
    .filter((artifact) => !artifact.expired && window.has(String(artifact.workflow_run?.id)))
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
  return newest ? String(newest.workflow_run.id) : null;
}

async function readList(directory) {
  let list;
  try {
    list = JSON.parse(await readFile(resolve(directory, listName), "utf8"));
  } catch {
    throw new Error(invalidStore);
  }
  if (list?.contract !== storeContract || !Array.isArray(list.runs) || !list.runs.every(validRun))
    throw new Error(invalidStore);
  return list.runs;
}

/**
 * Opens the newest store among `candidates` in `directory`, keeping only the runs that are still
 * candidates with the same attempt. `source` is `{ run, problem }`: the run whose store was opened,
 * or null when there was none, and the code of what made it unusable.
 */
export async function openCiTestHistoryStore({
  repository,
  candidates,
  directory,
  request,
  download,
  failureCode,
}) {
  const attempts = new Map(candidates.map((run) => [String(run.id), run.run_attempt]));
  const runs = new Map();
  const source = { run: null, problem: null };
  const runDirectory = (id) => resolve(directory, runsDirectory, String(id));
  const drop = async (id) => {
    runs.delete(String(id));
    await rm(runDirectory(id), { recursive: true, force: true });
  };
  await rm(directory, { recursive: true, force: true });
  try {
    source.run = await findStoreRun({ repository, candidates, request });
    if (source.run !== null) {
      await download({ repository, runId: source.run, names: [storeArtifact], directory });
      for (const { id, attempt, ...published } of await readList(directory))
        if (attempts.get(id) === attempt) runs.set(id, published);
        else await drop(id);
    }
  } catch (error) {
    source.problem = failureCode(error);
    runs.clear();
    await rm(directory, { recursive: true, force: true });
  }
  await mkdir(directory, { recursive: true });
  return {
    source,
    /** What a run the store holds published, `{ trusted, shards, index }`, else undefined. */
    get: (run) => runs.get(String(run.id)),
    add: (run, { trusted, shards, index }) => runs.set(String(run.id), { trusted, shards, index }),
    drop: (run) => drop(run.id),
    runDirectory: (run) => runDirectory(run.id),
    async save() {
      const held = [...runs].map(([id, { trusted, shards, index }]) => ({
        id,
        attempt: attempts.get(id),
        trusted,
        shards,
        index,
      }));
      const list = { contract: storeContract, runs: held };
      await writeFile(resolve(directory, listName), `${JSON.stringify(list)}\n`);
    },
  };
}
