// Git reads in a conversation's checkout (Lervo ADE coordination, "Reconciliation"): bounded by
// the caller's deadline, never redirected to another repository, and without optional locks, so a
// read never races the agent's own Git.
import { execFile } from "@lervo/bounded-process";

/** Enough for well past 10,000 paths of ordinary length; a larger listing fails as unavailable. */
const MAXIMUM_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;
/** Variables that would point Git at another repository, index, or object store. */
const REDIRECTING_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
];

/** The process environment without redirecting variables, and with optional locks off. */
export function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const name of REDIRECTING_VARIABLES) delete environment[name];
  // A read never takes the index lock to refresh it, so it never races the agent's own Git.
  environment.GIT_OPTIONAL_LOCKS = "0";
  // A recorded path is a name, never a pattern.
  environment.GIT_LITERAL_PATHSPECS = "1";
  return environment;
}

function gitOnce(
  worktree: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["--no-optional-locks", "-C", worktree, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
        env: gitEnvironment(),
        encoding: "utf8",
      },
      (error, stdout) => resolve(error === null ? stdout : null),
    );
  });
}

/**
 * Git's output, or null when it failed or `remaining()` ran out. A loaded host fails a spawn or a
 * read now and then, so a failed call runs once more while time is left; a timeout never does,
 * since it spent the time left.
 */
export async function git(
  worktree: string,
  args: readonly string[],
  remaining: () => number,
): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeoutMs = remaining();
    // An `execFile` timeout of 0 means none, so a spent deadline must not reach it.
    if (timeoutMs <= 0) return null;
    const output = await gitOnce(worktree, args, timeoutMs);
    if (output !== null) return output;
  }
  return null;
}

/** The NUL-separated fields of `-z` output. */
export function fields(output: string): string[] {
  return output.split("\0").filter((path) => path !== "");
}
