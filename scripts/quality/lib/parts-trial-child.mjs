// One kept Vitest that runs a file's tests with one part of the file taken out (ADR-1090). The
// changed text replaces the file's while Vitest loads it, so no file of the checkout is written.
// Its parent, `parts-trial.mjs`, asks over IPC and ends it when a run does not come back.
import { setPriority } from "node:os";
import { relative, resolve } from "node:path";

import { createVitest } from "vitest/node";

const NICENESS = 10;
/** Few workers, so the trial leaves the computer to whoever works on it. */
const WORKERS = { minWorkers: 1, maxWorkers: 2 };
const root = process.cwd();
let shown = null;
let loaded = false;

const showChangedText = {
  name: "lervo-part-taken-out",
  enforce: "pre",
  transform(code, id) {
    if (shown === null || id.split("?")[0] !== shown.path) return;
    if (code !== shown.from) throw new Error(`${shown.path} changed while its parts were tried`);
    loaded = true;
    return { code: shown.to, map: null };
  },
};

setPriority(NICENESS);
const vitest = await createVitest(
  "test",
  { root, watch: false, reporters: [{}], silent: true, bail: 1, ...WORKERS },
  { plugins: [showChangedText] },
);
await vitest.init();

async function run({ file, tests, from, to }) {
  const path = resolve(root, file);
  // Vitest keeps what it loaded, and the file asked about before is still kept without a part.
  if (shown !== null) vitest.invalidateFile(shown.path);
  shown = { path, from, to };
  loaded = false;
  vitest.invalidateFile(path);
  vitest.state.filesMap.clear();
  const started = performance.now();
  const specifications = await vitest.globTestSpecifications(tests);
  if (specifications.length === 0) return { tests: 0, passed: false, failed: [], loaded, ms: 0 };
  const result = await vitest.runTestSpecifications(specifications, true);
  const failed = result.testModules.filter((module) => !module.ok());
  return {
    tests: specifications.length,
    passed: result.unhandledErrors.length === 0 && failed.length === 0,
    failed: failed.map(({ moduleId }) => relative(root, moduleId)),
    loaded,
    ms: performance.now() - started,
  };
}

process.on("disconnect", () => process.exit(0));
process.on("message", (request) => {
  run(request).then(
    (answer) => process.send(answer),
    (error) => process.send({ failure: error instanceof Error ? error.message : String(error) }),
  );
});
process.send({ ready: true });
