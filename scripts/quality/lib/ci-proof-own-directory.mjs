import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { useTestRunDirectory } from "./test-run-directory.mjs";

// Vitest setup of a run that records functions (ADR-1227): this test file's own temporary directory,
// inside the run's. What one file prepares there for the others, they would use without a record of
// the code that made it, so here each file prepares it itself. The name is short because the path of
// a Unix socket has about a hundred bytes.
useTestRunDirectory(mkdtempSync(join(tmpdir(), "t-")));
