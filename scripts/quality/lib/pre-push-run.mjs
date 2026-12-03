// Runs the planned pre-push checks (ADR-0704) a few at a time, times each, and shows the output of
// each one that failed. Every check runs, so one push reports every problem.
import { spawn } from "node:child_process";

/** Three at once keeps the slowest checks (types, a cold lint) apart without crowding the host. */
const CONCURRENCY = 3;
/** The tail of a failed check's output that is shown; the full output is the command's to rerun. */
const SHOWN_OUTPUT_BYTES = 16 * 1024;

function runCommand(repositoryRoot, command) {
  return new Promise((resolve) => {
    const started = performance.now();
    const chunks = [];
    const child = spawn(command[0], command.slice(1), {
      cwd: repositoryRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const finish = (status, error) =>
      resolve({
        status,
        durationMs: Math.round(performance.now() - started),
        output: error ?? Buffer.concat(chunks).toString("utf8"),
      });
    child.on("error", (error) => finish(null, `${command[0]} could not start: ${error.message}`));
    child.on("close", (status) => finish(status));
  });
}

/** Runs `checks` and returns each with its outcome and duration, in the planned order. */
export async function runPrePushChecks(repositoryRoot, checks, report) {
  const results = new Array(checks.length);
  let next = 0;
  async function worker() {
    while (next < checks.length) {
      const index = next++;
      const check = checks[index];
      const ran = await runCommand(repositoryRoot, check.command);
      const outcome = ran.status === 0 ? "passed" : "failed";
      results[index] = { id: check.id, outcome, durationMs: ran.durationMs };
      report(
        `${outcome === "passed" ? "ok    " : "FAILED"} ${check.id} (${(ran.durationMs / 1000).toFixed(1)}s)\n`,
      );
      if (outcome === "failed") {
        const shown = ran.output.slice(-SHOWN_OUTPUT_BYTES).trimEnd();
        report(`       ${check.command.join(" ")}\n${shown}\n\n`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, checks.length) }, worker));
  return results;
}
