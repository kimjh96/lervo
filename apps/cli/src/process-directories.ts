// Where the processes of this host work, from the process table: what tells whether a worktree is
// in use.
import { execFile } from "node:child_process";
import { readdir, readlink } from "node:fs/promises";
import { sep } from "node:path";
import { promisify } from "node:util";

import { CommandFailure } from "./command-error-output.js";

const execute = promisify(execFile);
/** Enough for the working directories of every process on a busy host. */
const MAX_LSOF_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * The working directory of every other process. Linux and WSL read `/proc`; macOS asks `lsof`,
 * which every macOS installs. A host that offers neither cannot tell, so retiring refuses.
 */
export async function processDirectories(): Promise<string[]> {
  if (process.platform === "linux") {
    const pids = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name));
    const directories = await Promise.all(
      pids
        .filter((pid) => Number(pid) !== process.pid)
        .map((pid) => readlink(`/proc/${pid}/cwd`).catch(() => null)),
    );
    return directories.filter((directory): directory is string => directory !== null);
  }
  try {
    const { stdout } = await execute("lsof", ["-a", "-d", "cwd", "-F", "pn"], {
      encoding: "utf8",
      maxBuffer: MAX_LSOF_OUTPUT_BYTES,
    });
    const directories: string[] = [];
    let own = false;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) own = Number(line.slice(1)) === process.pid;
      else if (line.startsWith("n") && !own) directories.push(line.slice(1));
    }
    return directories;
  } catch (error) {
    // lsof exits 1 when it lists nothing, and its output still holds whatever it found.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout.length > 0)
      return stdout
        .split("\n")
        .filter((line) => line.startsWith("n"))
        .map((line) => line.slice(1));
    throw new CommandFailure(
      "workspace_use_unverifiable",
      "Lervo could not list the working directories of this host's processes, so it does not retire the workspace.",
    );
  }
}

/** Whether one of the directories is `directory`, a real path, or lies inside it. */
export const worksIn = (directories: readonly string[], directory: string): boolean =>
  directories.some((path) => path === directory || path.startsWith(`${directory}${sep}`));
