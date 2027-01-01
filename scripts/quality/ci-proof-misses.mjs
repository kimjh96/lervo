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
  missesRecord,
  readChoice,
} from "./lib/ci-proof-choice-report.mjs";
import { namesEveryResult, readShardLedgers } from "./lib/ci-test-ledger-runs.mjs";

const [choiceDirectory, ledgers, output] = process.argv.slice(2).map((path) => resolve(path));
if (output === undefined)
  throw new Error(
    "ci_proof_misses_usage: it needs three directories. Run ci-proof-misses.mjs <choice> <ledgers> <output>.",
  );

const choice = readChoice(await readFile(resolve(choiceDirectory, CHOICE_FILE), "utf8"));
await mkdir(ledgers, { recursive: true });
const read = await readShardLedgers(ledgers);
const record = missesRecord(choice, {
  attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
  failedFiles: new Set(
    read.flatMap(({ files }) =>
      files.filter(({ result }) => result === "failed").map(({ file }) => file),
    ),
  ),
  everyResult: namesEveryResult(read),
});
const { complete, failed, missed } = record;
process.stdout.write(`ci_proof_misses: ${missed.length} of ${failed} failed files\n`);
if (!complete)
  process.stdout.write(
    "::warning::ci_proof_misses_unknown: not every shard says how its tests ended, so this run counts as unknown, not as one without a miss.\n",
  );
// Always, so that whoever counts the misses finds each run that failed and whether it could be judged.
await mkdir(output, { recursive: true });
await writeFile(resolve(output, MISSES_FILE), JSON.stringify(record));
if (missed.length > 0) await appendFile(process.env.GITHUB_STEP_SUMMARY, missesMarkdown(missed));
