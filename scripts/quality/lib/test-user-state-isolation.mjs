import { inject } from "vitest";

import { useTestRunDirectory } from "./test-run-directory.mjs";
import { isolateTestUserState } from "./test-user-state.mjs";

// Vitest setup: this worker's temporary directory and its private Lervo state are inside the folder
// its run removes, so what a test leaves behind, a failed or killed one too, ends with the run.
const run = inject("lervoTestRunDirectory");
useTestRunDirectory(run);
isolateTestUserState(run);
