// Lists every part of this branch's change that can be taken out, takes each out alone, and prints
// the ones no test noticed (ADR-1090). It judges nothing: the author reads the list before review.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { changedSince, checkoutState, gitIn, isTestFile } from "./lib/changed-lines.mjs";
import { changedParts, exportedNames } from "./lib/changed-parts.mjs";
import { testsOf } from "./lib/part-tests.mjs";
import { partsReport } from "./lib/parts-report.mjs";
import { tryParts } from "./lib/parts-trial.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    minutes: { type: "string", default: "20" },
    path: { type: "string", multiple: true, default: [""] },
  },
});
const limitMs = Number(values.minutes) * 60_000;
if (!(limitMs > 0)) throw new Error("--minutes takes a number above 0");

const git = gitIn(root);
const textOf = (path) => readFile(resolve(root, path), "utf8");
const change = await changedSince(git, values.base);
const listedTests = (await git("ls-files", "-z")).split("\0").filter(isTestFile);
const testTexts = await Promise.all(
  // Git still lists a test the checkout deleted; it has no text and runs nowhere.
  [...new Set([...listedTests, ...change.tests])].map(async (path) => {
    try {
      return [path, await textOf(path)];
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }),
);
const tests = new Map(testTexts.filter((entry) => entry !== null));
const files = [];
for (const [file, lines] of change.product) {
  if (!values.path.some((part) => file.includes(part))) continue;
  const text = await textOf(file);
  const parts = changedParts(file, text, lines);
  if (parts.length === 0) continue;
  const names = exportedNames(file, text);
  files.push({ file, text, parts, ...testsOf({ file, names, tests, changedTests: change.tests }) });
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
const before = await checkoutState(git);
const started = performance.now();
const results = await tryParts({
  root,
  files,
  limitMs,
  unchanged: async () => (await checkoutState(git)) === before,
  onFile: ({ file, parts, tried }) =>
    process.stderr.write(`${file}: tried ${tried.length} of ${parts.length}\n`),
});
const ms = performance.now() - started;
process.stdout.write(partsReport({ results, files, notInGit: change.notInGit, ms }));
