#!/usr/bin/env node
// The function shadow (ADR-1183, step 3), run by .github/workflows/test-proof-shadow.yml.
//
//   find <output>                 Reads the failed runs and writes the state and the trees to run.
//   mark <found> <tries> <output> Marks every failure whose trees ran, and reports.
//
// Between the two, ci-proof-try.mjs runs each tree in a job of its own.
// Nothing reads its answer to choose, skip, or judge a test.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { runFind, runMark } from "./lib/ci-proof-shadow-run.mjs";

const [command, ...paths] = process.argv.slice(2);
const common = {
  root: process.cwd(),
  repository: process.env.GITHUB_REPOSITORY,
  work: resolve(process.env.RUNNER_TEMP, "lervo-ci-proof"),
  now: Date.now(),
};

async function find(output) {
  const { trees, notes } = await runFind({ ...common, output: resolve(output) });
  for (const note of notes) process.stdout.write(`::notice::${note}\n`);
  await appendFile(process.env.GITHUB_OUTPUT, `trees=${JSON.stringify(trees)}\n`);
}

async function mark(found, tries, output) {
  const { summary, markdown } = await runMark({
    ...common,
    found: resolve(found),
    tries: resolve(tries),
    output: resolve(output),
  });
  await mkdir(resolve(output), { recursive: true });
  await writeFile(resolve(output, "report.md"), markdown);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

const commands = { find, mark };
if (commands[command] === undefined) throw new Error("ci_proof_shadow_usage");
await commands[command](...paths);
