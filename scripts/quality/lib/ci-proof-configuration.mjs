import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import CiProofReporter from "./ci-proof-reporter.mjs";

/** The switch the test job sets for a run that records functions. */
export const PROOF_RECORDING_SWITCH = "LERVO_CI_TEST_FUNCTIONS";

/**
 * `test`, the Vitest configuration of a shard, with the function recorder added when this run
 * records (ADR-1183, step 3). The recorder needs the ledger beside it, which names every other
 * input, so it stays off without one. It comes before every other setup file, so that its last
 * hook runs after theirs. Test selection, order, and verdicts stay as they are.
 */
export function withProofRecorder(test, environment = process.env) {
  const directory = environment.LERVO_CI_TEST_LEDGER_DIRECTORY;
  const recording =
    environment[PROOF_RECORDING_SWITCH] === "on" &&
    environment.LERVO_CI_TEST_LEDGER !== "off" &&
    directory !== undefined &&
    isAbsolute(directory);
  if (!recording) return test;
  const recorder = fileURLToPath(new URL("./ci-proof-recorder.mjs", import.meta.url));
  return {
    ...test,
    setupFiles: [recorder, ...test.setupFiles],
    reporters: [...test.reporters, new CiProofReporter({ directory })],
  };
}
