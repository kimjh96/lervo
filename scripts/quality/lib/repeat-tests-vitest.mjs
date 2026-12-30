// Runs Vitest once for a repetition, and reads what it reported (ADR-1142).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const TAIL_CHARACTERS = 1_500;
/** As the shards of code-quality.yml. */
const WORKERS = "--maxWorkers=2";

function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * One run of Vitest over `files` in a process group of its own, ended at `limitMs`: its exit code, the end
 * of its text, whether it was cut off, its seconds, and the report it wrote to `output`, or null.
 */
export function runVitest({ files, output, limitMs }) {
  return new Promise((done) => {
    const started = performance.now();
    const child = spawn(
      "pnpm",
      ["exec", "vitest", "run", WORKERS, "--reporter=json", `--outputFile=${output}`, ...files],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let tail = "";
    let late = false;
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (part) => (tail = (tail + part).slice(-TAIL_CHARACTERS)));
    const timer = setTimeout(() => {
      late = true;
      process.kill(-child.pid, "SIGKILL");
    }, limitMs);
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      const seconds = Math.round((performance.now() - started) / 1_000);
      done({ exitCode, tail, late, seconds, report: readReport(output) });
    });
  });
}
