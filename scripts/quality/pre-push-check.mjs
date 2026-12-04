// The lervo repository's pre-push check (ADR-0704). Lervo's pre-push hook runs it through
// `.lervo/hooks/pre-push` with Git's arguments and the pushed refs on standard input. Run by hand
// with no arguments, it reads no input and checks the checked-out branch as a push of it would.
import { resolve } from "node:path";

import { checkPush } from "./lib/pre-push-check.mjs";
import { gitPort } from "./lib/pre-push-git.mjs";
import { recordPrePushRun } from "./lib/pre-push-ledger.mjs";

const report = (text) => process.stderr.write(text);

/**
 * The pushed refs Git writes on standard input. Git runs the hook with the remote's name and URL,
 * so input is read only then: a run by hand, or from an agent tool whose standard input is an open
 * pipe that never closes, has no arguments and checks the checked-out branch without waiting.
 */
async function readInput() {
  if (process.argv.length < 4 || process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const repositoryRoot = resolve(".");
const started = performance.now();
const result = await checkPush({
  repositoryRoot,
  remote: process.argv[2] ?? "origin",
  input: await readInput(),
  report,
}).catch((error) => ({
  outcome: "refused",
  code: "unexpected_error",
  message: error instanceof Error ? error.message : String(error),
}));
const durationMs = Math.round(performance.now() - started);
const ledger = await gitPort(repositoryRoot).tryRun([
  "rev-parse",
  "--git-path",
  "lervo/pre-push-checks.jsonl",
]);
if (ledger !== null)
  await recordPrePushRun(resolve(repositoryRoot, ledger), {
    schemaVersion: 1,
    at: new Date().toISOString(),
    outcome: result.outcome,
    durationMs,
    refs: result.refs ?? [],
    checks: result.checks ?? [],
    ...(result.baseFetched === undefined ? {} : { baseFetched: result.baseFetched }),
    // The record keeps codes and counts, never the shown message, which can name paths or quote Git.
    ...(result.code === undefined ? {} : { code: result.code }),
    ...(result.count === undefined ? {} : { count: result.count }),
  }).catch((error) => report(`pre-push: could not record this run: ${error.message}\n`));
if (result.outcome === "passed")
  report(`pre-push: passed in ${(durationMs / 1000).toFixed(1)}s.\n`);
else {
  report(`pre-push: the push is refused. ${result.message}\n`);
  process.exitCode = 1;
}
