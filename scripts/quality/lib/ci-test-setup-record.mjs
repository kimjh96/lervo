import { createRequire } from "node:module";

/** Vitest bundles its configuration; the recorder is loaded from its own place all the same. */
const load = createRequire(import.meta.url);
/** The recorder of this process. Node loads it once, so the reporter and the setup get the same one. */
const recorderHere = () => load("./ci-test-input-recorder.cjs");

/**
 * Records what Vitest's global setup reads (ADR-1225). It runs in Vitest's own process, so no test
 * file's record names its inputs, although no test passes when it fails. The reporter starts the
 * record when the run starts, which is after Vitest looked for test files and before it loads the
 * first setup file. This setup file comes last and ends the record before any worker starts.
 */
export function startSetupRecord() {
  const recorder = recorderHere();
  if (recorder === undefined) throw new Error("the recorder is off");
  if (recorder === null) throw new Error("the recorder could not start");
  if (!recorder.setupStarted()) throw new Error("this process is a worker of test files");
}

export default function setup() {
  recorderHere()?.setupComplete();
}
