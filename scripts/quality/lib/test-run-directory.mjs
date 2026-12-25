import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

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
// Node retries while a worker's last write lands in a folder that is being removed.
const REMOVAL = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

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
 * Removes the folders of runs whose process is gone. A killed run removes nothing itself, so the
 * next run does; a folder whose process number another program took stays until that one ends.
 */
async function removeEndedRuns(parent) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const pid = Number(RUN.exec(entry.name)?.[1]);
    if (!entry.isDirectory() || !Number.isSafeInteger(pid) || pid < 1 || runs(pid)) continue;
    try {
      await rm(resolve(parent, entry.name), REMOVAL);
    } catch (error) {
      console.warn(`An ended test run's folder stays: ${entry.name} (${error?.code ?? "unknown"})`);
    }
  }
}

/**
 * Vitest global setup: one folder for everything the setup files make for this run's workers. The
 * pool ends its workers with a signal, so no worker can remove its own; the run removes them all.
 */
export default async function setup({ provide }) {
  const parent = testTemporaryDirectory();
  await removeEndedRuns(parent);
  const directory = await mkdtemp(resolve(parent, `${PREFIX}${process.pid}-`));
  provide("lervoTestRunDirectory", directory);
  return () => rm(directory, REMOVAL);
}
