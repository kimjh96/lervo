// What the function shadow has gathered (ADR-1183, step 3). Each sweep hands it to the next one as
// an artifact, so a count over many days needs no file in the repository.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import {
  ciTestNamedArtifactsPath,
  downloadCiTestHistoryArtifacts,
} from "./ci-test-shadow-history-github.mjs";

export const PROOF_SHADOW_CONTRACT = "lervo-ci-proof-shadow-v1";
export const PROOF_SHADOW_ARTIFACT = "lervo-ci-proof-shadow";
const STATE_FILE = "state.json";

/**
 * `failures`: one entry for each failed test file. `read`: the failed runs already read, each with
 * when it began. `wholeRuns`: the false marks between each two whole runs of `main`.
 */
const EMPTY = Object.freeze({
  contract: PROOF_SHADOW_CONTRACT,
  failures: [],
  read: {},
  wholeRuns: [],
});

/** The newest state a sweep on `main` left. Only when none was ever left does it start anew. */
export async function readShadowState({
  repository,
  directory,
  request,
  download = downloadCiTestHistoryArtifacts,
}) {
  const { artifacts } = await request(
    ciTestNamedArtifactsPath({ repository, name: PROOF_SHADOW_ARTIFACT }),
  );
  const [newest] = artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        !expired &&
        run?.head_branch === MAIN_BRANCH &&
        run.head_repository_id === run.repository_id,
    )
    .toSorted((left, right) => right.id - left.id);
  if (newest === undefined) return { state: structuredClone(EMPTY), from: null };
  const runId = newest.workflow_run.id;
  await download({ repository, runId, names: [PROOF_SHADOW_ARTIFACT], directory });
  const state = JSON.parse(await readFile(resolve(directory, STATE_FILE), "utf8"));
  if (state.contract !== PROOF_SHADOW_CONTRACT)
    throw new Error(`ci_proof_shadow_contract: run ${runId} left ${state.contract}`);
  return { state, from: runId };
}

export async function writeShadowState(directory, state) {
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, STATE_FILE), `${JSON.stringify(state)}\n`);
}

export const readLocalState = async (directory) =>
  JSON.parse(await readFile(resolve(directory, STATE_FILE), "utf8"));
