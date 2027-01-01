import { createRequire } from "node:module";

/** Vitest bundles its configuration; the recorder is loaded from its own place all the same. */
const load = createRequire(import.meta.url);

/**
 * Records what Vitest's global setup reads (ADR-1225). It runs in Vitest's own process, so no test
 * file's record names its inputs, although no test passes when it fails. The reporter starts the
 * recorder when the run starts, which is after Vitest looked for test files and before it loads the
 * first setup file. This setup file comes last and ends the record before any worker starts.
 */
export const startSetupRecord = () => load("./ci-test-input-recorder.cjs");

export default function setup() {
  globalThis[Symbol.for("lervo.ciTestInputRecorder")]?.setupComplete();
}
