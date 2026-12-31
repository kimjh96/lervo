// What Git lists in a worktree, read without a bound on names: every list is NUL-separated.
import { runGit } from "./workspace-base-git.js";

/** Every entry one `git ls-files` of the worktree lists. */
export async function listed(worktree: string, ...arguments_: string[]): Promise<string[]> {
  const output = await runGit(worktree, ["ls-files", "-z", ...arguments_], { raw: true });
  return output.split("\0").filter((entry) => entry !== "");
}

/**
 * What Git ignores in the worktree, or only under `within`. A directory it ignores whole, with no
 * tracked file inside, is one entry that ends in a slash.
 */
export function ignoredEntries(worktree: string, within?: string): Promise<string[]> {
  return listed(
    worktree,
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    ...(within === undefined ? [] : ["--", `:(literal)${within}`]),
  );
}

/** What Git neither tracks nor ignores in the worktree; a directory with nothing tracked is one. */
export const untrackedEntries = (worktree: string): Promise<string[]> =>
  listed(worktree, "--others", "--exclude-standard", "--directory");
