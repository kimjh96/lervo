// Finds the newest proof set at each place a run may take proofs from (ADR-1211, decision 2).
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { PROOF_SET_ARTIFACT, PROOF_SET_FILE, unpackProofSet } from "./ci-proof-set.mjs";
import {
  ciTestNamedArtifactsPath,
  downloadCiTestHistoryArtifacts,
} from "./ci-test-shadow-history-github.mjs";

/**
 * `[{ place, run, set }]`, one for each of `places` (from `proofPlaces`) where a run left a set. One
 * request lists the repository's newest sets. A set that does not read throws: it may name a failure
 * that ends an older proof.
 */
export async function readProofSets({
  repository,
  places,
  directory,
  request,
  download = downloadCiTestHistoryArtifacts,
}) {
  const { artifacts } = await request(
    ciTestNamedArtifactsPath({ repository, name: PROOF_SET_ARTIFACT }),
  );
  const runs = artifacts
    // A fork's run can leave an artifact of any name on a branch of any name.
    .filter(
      ({ expired, workflow_run: run }) => !expired && run.head_repository_id === run.repository_id,
    )
    .map(({ workflow_run: run }) => run)
    .toSorted((left, right) => right.id - left.id);
  const found = new Map();
  for (const { place, holds } of places) {
    const run = runs.find(holds);
    if (run !== undefined && !found.has(run.id)) found.set(run.id, place);
  }
  const read = async ([run, place]) => {
    const target = resolve(directory, String(run));
    await download({ repository, runId: run, names: [PROOF_SET_ARTIFACT], directory: target });
    try {
      return {
        place,
        run,
        set: await unpackProofSet(await readFile(resolve(target, PROOF_SET_FILE))),
      };
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  };
  return Promise.all([...found].map(read));
}
