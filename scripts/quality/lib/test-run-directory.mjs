import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

/**
 * ADR-0602: macOS gives each user a temporary directory too deep for a Unix socket path, so test
 * directories there would move process presence sockets to the developer's home directory. Tests
 * use the system temporary directory, by its real path, as they do on Linux.
 */
export function testTemporaryDirectory() {
  const own = tmpdir();
  return process.platform === "darwin" && /^(?:\/private)?\/var\/folders\//u.test(own)
    ? "/private/tmp"
    : own;
}

const PREFIX = "lervo-test-run-";
const RUN = new RegExp(`^${PREFIX}(\\d+)-`, "u");
// A worker's last write can land in a folder that is being removed, so a removal is tried again.
const REMOVAL_TRIES = 5;
const REMOVAL_PAUSE_MS = 100;

/** Whether `pid` still runs; a process this user may not signal does. */
function runs(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

/**
 * Removes a run's folder, or names it when it cannot: a folder that stays is no test's failure.
 * The tries are counted here because Node's `maxRetries` counts them again at every folder level,
 * and one file that may not be removed then holds a run for minutes.
 */
async function removeRun(directory) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await rm(directory, { recursive: true, force: true });
    } catch (error) {
      if (tries === REMOVAL_TRIES) {
        console.warn(`A test run's folder stays: ${directory} (${error?.code ?? "unknown"})`);
        return;
      }
      await setTimeout(REMOVAL_PAUSE_MS);
    }
  }
}

/**
 * Removes the folders of runs whose process is gone. A killed run removes nothing itself, so the
 * next run does; a folder whose process number another program took stays until that one ends.
 */
async function removeEndedRuns(parent) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const pid = Number(RUN.exec(entry.name)?.[1]);
    if (!entry.isDirectory() || !Number.isSafeInteger(pid) || pid < 1 || runs(pid)) continue;
    await removeRun(resolve(parent, entry.name));
  }
}

/** Makes `directory` the temporary directory of `environment`, by the name its platform reads. */
export function useTestRunDirectory(directory, environment = process.env) {
  environment[process.platform === "win32" ? "TEMP" : "TMPDIR"] = directory;
}

/** Makes this run's folder, once the folders of ended runs are gone; `end` removes it. */
export async function startTestRun() {
  const parent = testTemporaryDirectory();
  await removeEndedRuns(parent);
  const directory = await mkdtemp(resolve(parent, `${PREFIX}${process.pid}-`));
  return { directory, end: () => removeRun(directory) };
}

/** The folder of Vitest's own files, inside the run's. */
const VITEST_DIRECTORY = "vitest";

/**
 * Vitest global setup: one folder for everything this run's workers and tests make. The pool ends
 * its workers with a signal, so no worker can remove its own; the run removes them all. Vitest's
 * main process keeps the modules it transforms in the project's `tmpDir`, a folder of a random name
 * beside the run's that a killed run leaves for good. It makes that folder after this setup, so
 * here it still moves into the run's.
 */
export default async function setup(project) {
  const run = await startTestRun();
  project.tmpDir = resolve(run.directory, VITEST_DIRECTORY);
  project.provide("lervoTestRunDirectory", run.directory);
  return run.end;
}
