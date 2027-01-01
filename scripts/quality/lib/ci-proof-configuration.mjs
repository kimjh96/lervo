import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import { PROOF_RECORDING_SWITCH } from "./ci-proof-record.mjs";
import CiProofReporter from "./ci-proof-reporter.mjs";
import { CI_TEST_LEDGER_DIRECTORY } from "./ci-test-ledger-artifacts.mjs";

/**
 * `test`, the Vitest configuration of a shard, with the function recorder added when this run
 * records (ADR-1183, step 3). The recorder needs the ledger beside it, which names every other
 * input, so it stays off without one. It comes before every other setup file, so that its last
 * hook runs after theirs. The test file's own temporary directory comes last, inside the one that
 * they choose. Test selection, order, and verdicts stay as they are.
 */
export function withProofRecorder(test, environment = process.env) {
  const directory = environment[CI_TEST_LEDGER_DIRECTORY];
  const recording =
    environment[PROOF_RECORDING_SWITCH] === "on" &&
    environment.LERVO_CI_TEST_LEDGER !== "off" &&
    directory !== undefined &&
    isAbsolute(directory);
  if (!recording) return test;
  const here = (name) => fileURLToPath(new URL(name, import.meta.url));
  return {
    ...test,
    setupFiles: [
      here("./ci-proof-recorder.mjs"),
      ...test.setupFiles,
      here("./ci-proof-own-directory.mjs"),
    ],
    reporters: [...test.reporters, new CiProofReporter({ directory })],
  };
}
