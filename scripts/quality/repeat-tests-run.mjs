// The job of repeat-tests.yml (ADR-1142): applies the request's difference to the checkout, runs its
// test files again and again, and writes the result. A failed repetition does not fail the job; the
// command that asked reads the result.
//
//   node repeat-tests-run.mjs apply|run     (REQUEST_BASE, REQUEST_PATCH, REQUEST_FILES, REQUEST_TIMES)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { unpackPatch } from "./lib/repeat-tests-change.mjs";
import { REPEAT_LIMIT_MS, RESULT_FILE, refusalOf } from "./lib/repeat-tests-contract.mjs";
import { repeat } from "./lib/repeat-tests-loop.mjs";
import { describeResult } from "./lib/repeat-tests-result.mjs";
import { runVitest } from "./lib/repeat-tests-vitest.mjs";

function request() {
  const files = JSON.parse(process.env.REQUEST_FILES);
  const times = Number(process.env.REQUEST_TIMES);
  const refusal = refusalOf({ files, times, exists: existsSync });
  if (refusal !== null) throw new Error(refusal);
  return { files, times };
}

function apply() {
  const patch = unpackPatch(process.env.REQUEST_PATCH ?? "");
  if (patch.length > 0) execFileSync("git", ["apply", "--binary", "-"], { input: patch });
}

async function run() {
  const { files, times } = request();
  const directory = mkdtempSync(join(tmpdir(), "repeat-tests-"));
  const ended = await repeat({
    files,
    times,
    limitMs: REPEAT_LIMIT_MS,
    runOnce: (number, limitMs) =>
      runVitest({ files, output: join(directory, `${number}.json`), limitMs }),
  });
  // The runner names its own system, so the answer stays true when the job moves to another.
  const system = process.env.RUNNER_OS;
  const result = { base: process.env.REQUEST_BASE, system, files, asked: times, ...ended };
  mkdirSync(process.env.RESULT_DIRECTORY, { recursive: true });
  writeFileSync(join(process.env.RESULT_DIRECTORY, RESULT_FILE), JSON.stringify(result));
  process.stdout.write(`${describeResult(result)}\n`);
}

const step = { apply, run }[process.argv[2]];
if (step === undefined) throw new Error("usage: repeat-tests-run.mjs apply|run");
await step();
