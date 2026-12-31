// The job of repeat-tests.yml (ADR-1142): applies the request's difference to the checkout, runs its
// test files again and again, and writes the result. A failed repetition does not fail the job; the
// command that asked reads the result. Or it tries the removable parts of the checkout's change, with
// the checkout's own program (ADR-1090).
//
//   node repeat-tests-run.mjs apply|run|try
//   (REQUEST_BASE, REQUEST_PATCH, REQUEST_FILES, REQUEST_TIMES, REQUEST_TRIAL)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readTrial } from "./lib/parts-request.mjs";
import { unpackPatch } from "./lib/repeat-tests-change.mjs";
import { REPEAT_LIMIT_MS, RESULT_FILE, refusalOf } from "./lib/repeat-tests-contract.mjs";
import { repeat } from "./lib/repeat-tests-loop.mjs";
import { describeResult } from "./lib/repeat-tests-result.mjs";
import { runVitest } from "./lib/repeat-tests-vitest.mjs";

const TRIAL_PROGRAM = "scripts/quality/untried-parts.mjs";
const REPORT_BYTES = 64 * 1024 * 1024;
/** As much of what a failed trial said as its answer gives. */
const TAIL_CHARACTERS = 2_000;

/**
 * Writes the result the command that asked reads. The runner names its own system, so the answer
 * stays true when the job moves to another.
 */
function written(outcome) {
  const { REQUEST_BASE: base, RUNNER_OS: system, RESULT_DIRECTORY: directory } = process.env;
  const result = { base, system, ...outcome };
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, RESULT_FILE), JSON.stringify(result));
  return result;
}

function request() {
  const files = JSON.parse(process.env.REQUEST_FILES);
  const times = Number(process.env.REQUEST_TIMES);
  const refusal = refusalOf({ files, times, exists: existsSync });
  if (refusal !== null) throw new Error(refusal);
  return { files, times };
}

/** Into the index too: a trial does not look at files Git does not hold. */
function apply() {
  const patch = unpackPatch(process.env.REQUEST_PATCH ?? "");
  if (patch.length > 0)
    execFileSync("git", ["apply", "--index", "--binary", "-"], { input: patch });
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
  const result = written({ files, asked: times, ...ended });
  process.stdout.write(`${describeResult(result)}\n`);
}

function tryParts() {
  const { since, minutes, paths } = JSON.parse(process.env.REQUEST_TRIAL);
  const { status, signal, stdout, stderr } = spawnSync(
    process.execPath,
    [
      ...[TRIAL_PROGRAM, "--here", `--since=${since}`, `--minutes=${minutes}`],
      ...paths.map((path) => `--path=${path}`),
    ],
    { encoding: "utf8", maxBuffer: REPORT_BYTES },
  );
  process.stderr.write(stderr);
  const tail = stderr.slice(-TAIL_CHARACTERS);
  const result = written({ exitCode: status ?? signal, report: stdout, tail });
  process.stdout.write(`${readTrial(result).text}\n`);
}

const step = { apply, run, try: tryParts }[process.argv[2]];
if (step === undefined) throw new Error("usage: repeat-tests-run.mjs apply|run|try");
await step();
