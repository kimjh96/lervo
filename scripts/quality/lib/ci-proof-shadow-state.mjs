// What the function shadow has gathered (ADR-1183, step 3), handed from sweep to sweep.
import { readStateFile, readSweepState, writeStateFile } from "./ci-sweep-state.mjs";

export const PROOF_SHADOW_CONTRACT = "lervo-ci-proof-shadow-v1";
export const PROOF_SHADOW_ARTIFACT = "lervo-ci-proof-shadow";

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
export const readShadowState = async (asked) =>
  (await readSweepState({
    ...asked,
    artifact: PROOF_SHADOW_ARTIFACT,
    contract: PROOF_SHADOW_CONTRACT,
    contractCode: "ci_proof_shadow_contract",
  })) ?? { state: structuredClone(EMPTY), from: null };

export { readStateFile as readLocalState, writeStateFile as writeShadowState };
