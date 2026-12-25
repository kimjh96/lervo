import { tmpdir } from "node:os";

import { inject } from "vitest";

import { testTemporaryDirectory } from "./test-run-directory.mjs";
import { isolateTestUserState } from "./test-user-state.mjs";

// Vitest setup: private Lervo state for this worker, inside the folder its run removes.
const temporary = testTemporaryDirectory();
if (temporary !== tmpdir()) process.env.TMPDIR = temporary;
isolateTestUserState(inject("lervoTestRunDirectory"));
