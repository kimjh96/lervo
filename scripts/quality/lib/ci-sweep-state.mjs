// What a sweep hands to the next one, as an artifact of its run on `main`, so that a count over many
// days needs no file in the repository.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import {
  ciTestNamedArtifactsPath,
  downloadCiTestHistoryArtifacts,
} from "./ci-test-shadow-history-github.mjs";

const STATE_FILE = "state.json";

/**
 * The newest state that a sweep on `main` left as `artifact`, with the run that left it, or `null`
 * when none was ever left. `contractCode` names the failure of a state of another contract.
 */
export async function readSweepState({
  repository,
  directory,
  request,
  artifact,
  contract,
  contractCode,
  download = downloadCiTestHistoryArtifacts,
}) {
  const { artifacts } = await request(ciTestNamedArtifactsPath({ repository, name: artifact }));
  const [newest] = artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        !expired &&
        run?.head_branch === MAIN_BRANCH &&
        run.head_repository_id === run.repository_id,
    )
    .toSorted((left, right) => right.id - left.id);
  if (newest === undefined) return null;
  const runId = newest.workflow_run.id;
  await download({ repository, runId, names: [artifact], directory });
  const state = await readStateFile(directory);
  if (state.contract !== contract)
    throw new Error(`${contractCode}: run ${runId} left ${state.contract}`);
  return { state, from: runId };
}

export const readStateFile = async (directory) =>
  JSON.parse(await readFile(resolve(directory, STATE_FILE), "utf8"));

export async function writeStateFile(directory, state) {
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, STATE_FILE), `${JSON.stringify(state)}\n`);
}
