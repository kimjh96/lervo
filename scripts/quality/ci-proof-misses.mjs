#!/usr/bin/env node
// Names the test files that failed in this run although its choice called them proven (ADR-1211).
//
//   ci-proof-misses.mjs <choice> <ledgers> <output>
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  CHOICE_FILE,
  MISSES_FILE,
  missesMarkdown,
  missesOf,
  readChoice,
} from "./lib/ci-proof-choice-report.mjs";
import { readCiTestLedgers } from "./lib/ci-test-ledger-runs.mjs";

const [choiceDirectory, ledgers, output] = process.argv.slice(2).map((path) => resolve(path));
if (output === undefined)
  throw new Error(
    "ci_proof_misses_usage: it needs three directories. Run ci-proof-misses.mjs <choice> <ledgers> <output>.",
  );

const choice = readChoice(await readFile(resolve(choiceDirectory, CHOICE_FILE), "utf8"));
const failed = new Set(
  (await readCiTestLedgers(ledgers)).flatMap(({ files }) =>
    files.filter(({ result }) => result === "failed").map(({ file }) => file),
  ),
);
const missed = missesOf(choice, failed);
process.stdout.write(`ci_proof_misses: ${missed.length} of ${failed.size} failed files\n`);
if (missed.length > 0) {
  await mkdir(output, { recursive: true });
  await writeFile(
    resolve(output, MISSES_FILE),
    JSON.stringify({ run: choice.run, tree: choice.tree, missed }),
  );
  await appendFile(process.env.GITHUB_STEP_SUMMARY, missesMarkdown(missed));
  await appendFile(process.env.GITHUB_OUTPUT, "missed=true\n");
}
