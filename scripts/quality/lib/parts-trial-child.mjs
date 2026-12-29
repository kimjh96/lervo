// One kept Vitest that runs one test file with one part of the file taken out (ADR-1090). The
// changed text replaces the file's while Vitest loads it, so no file is written for a part.
// Its parent, `parts-trial.mjs`, asks over IPC and ends it when a run does not come back.
import { getPriority, setPriority } from "node:os";
import { resolve } from "node:path";

import { createVitest } from "vitest/node";

const NICENESS = 10;
const root = process.cwd();
let shown = null;
let loaded = false;
let otherText = false;

const showChangedText = {
  name: "lervo-part-taken-out",
  enforce: "pre",
  transform(code, id) {
    if (shown === null || id.split("?")[0] !== shown.path) return;
    loaded = true;
    otherText = code !== shown.from;
    return { code: shown.to, map: null };
  },
};

// The system refuses to take niceness away, so more of it, given by whoever started the trial, stays.
if (getPriority() < NICENESS) setPriority(NICENESS);
const vitest = await createVitest(
  "test",
  { root, watch: false, reporters: [{}], silent: true, bail: 1 },
  // The other ways to load the configuration write it as a new file beside the installed packages.
  { configLoader: "runner", plugins: [showChangedText] },
);
await vitest.init();

async function run({ file, test, from, to }) {
  const path = resolve(root, file);
  // Vitest keeps what it loaded, and the file asked about before is still kept without a part.
  if (shown !== null) vitest.invalidateFile(shown.path);
  shown = { path, from, to };
  loaded = false;
  otherText = false;
  vitest.invalidateFile(path);
  vitest.state.filesMap.clear();
  const started = performance.now();
  // A filter also finds the files whose path only holds this one.
  const specifications = (await vitest.globTestSpecifications([test])).filter(
    ({ moduleId }) => moduleId === resolve(root, test),
  );
  if (specifications.length === 0) return { runs: false };
  const { testModules, unhandledErrors } = await vitest.runTestSpecifications(specifications, true);
  if (otherText) throw new Error(`${file} is not the text its parts were read from`);
  const passed = unhandledErrors.length === 0 && testModules.every((module) => module.ok());
  return { runs: true, passed, loaded, ms: performance.now() - started };
}

// The parent is gone, also when it was killed and could end nothing. This process leads its own group,
// and a test that a missing part keeps busy never ends by itself, so the whole group ends here.
process.on("disconnect", () => process.kill(-process.pid, "SIGKILL"));
process.on("message", (request) => {
  run(request).then(
    (answer) => process.send(answer),
    (error) => process.send({ failure: error instanceof Error ? error.message : String(error) }),
  );
});
process.send({ ready: true });
