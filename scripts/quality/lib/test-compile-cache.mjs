import { enableCompileCache, flushCompileCache } from "node:module";
import { resolve } from "node:path";

import { afterAll, inject } from "vitest";

// Vitest setup: every isolated test process compiles the same natively loaded modules, such as the
// generated schema validators and parser dependencies. Node's compile cache lets later processes
// reuse that work; V8 rejects an entry whose source or flags differ, so results cannot change.
// The cache lives in the run's folder, so it never outlives the run that wrote it.
const run = inject("lervoTestRunDirectory");
if (typeof run === "string") {
  enableCompileCache(resolve(run, "compile-cache"));
  // The pool usually kills a worker instead of letting it exit, so Node would never write it.
  afterAll(() => flushCompileCache());
}
