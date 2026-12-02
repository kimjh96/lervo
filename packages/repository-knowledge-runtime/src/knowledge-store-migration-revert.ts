// Reverting a merged cleanup for a restore (migration.md "Rollback"). Days can pass between the two,
// and ordinary pull requests edit the documents whose links the cleanup rewrote and delete
// frozen-list lines meanwhile. A later edit always wins over the revert; what makes the repository
// hold its knowledge again, the policy's authority and the absent frozen list, is then set outright.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  withoutKnowledgeFrozenList,
  withoutPolicyStoreAuthority,
} from "@lervo/repository-knowledge";

/** Runs Git in the temporary worktree. */
export type WorktreeGit = (args: string[]) => Promise<string>;

const POLICY = ".lervo/knowledge/policy.yaml";
const PRETTIER_IGNORE = ".prettierignore";

async function conflictedPaths(git: WorktreeGit): Promise<string[]> {
  return (await git(["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
}

/**
 * The conflicts a failed revert stopped at. Git ends a conflicting revert with exit code 1; any
 * other end, or no conflicting path, is a failure whose result nobody may push, so it is thrown.
 */
async function conflictsOf(git: WorktreeGit, failure: unknown): Promise<string[]> {
  const { code } = ((failure as { cause?: unknown }).cause ?? {}) as { code?: unknown };
  const conflicted = code === 1 ? await conflictedPaths(git) : [];
  if (conflicted.length === 0) throw failure;
  return conflicted;
}

/** Whether the base still has the path: a conflicted path's stage 2 is the base's own version. */
async function onBase(git: WorktreeGit, path: string): Promise<boolean> {
  return (await git(["ls-files", "--unmerged", "-z", "--", path]))
    .split("\0")
    .some((entry) => / 2\t/u.test(entry));
}

async function revertKeepingLaterChanges(git: WorktreeGit, commit: string): Promise<string[]> {
  const parents =
    (await git(["rev-list", "--parents", "-n", "1", commit])).trim().split(" ").length - 1;
  const revert = [commit, ...(parents > 1 ? ["-m", "1"] : [])];
  try {
    await git(["revert", "--no-commit", ...revert]);
    return [];
  } catch (error) {
    const conflicted = await conflictsOf(git, error);
    // Again, keeping the base's side of each conflicting hunk and reverting every other hunk.
    await git(["reset", "--quiet", "--hard", "HEAD"]);
    const wholeFiles = await git(["revert", "--no-commit", "-X", "ours", ...revert]).then(
      () => [],
      (again: unknown) => conflictsOf(git, again),
    );
    // What is left is a whole-file conflict, such as a document deleted since.
    for (const path of wholeFiles)
      if (await onBase(git, path)) {
        await git(["checkout", "--quiet", "--ours", "--", path]);
        await git(["add", "--", path]);
      } else await git(["rm", "--quiet", "--force", "--", path]);
    return conflicted;
  }
}

async function rewrite(
  git: WorktreeGit,
  worktree: string,
  path: string,
  next: (text: string) => string,
): Promise<void> {
  const text = await readFile(join(worktree, path), "utf8").catch(() => null);
  if (text === null) return;
  const written = next(text);
  if (written === text) return;
  await writeFile(join(worktree, path), written, "utf8");
  await git(["add", "--", path]);
}

/**
 * Reverts the merged cleanup into the worktree's index, and returns the files whose conflicting
 * parts keep the text written after it.
 */
export async function revertKnowledgeCleanup(
  git: WorktreeGit,
  worktree: string,
  commit: string,
): Promise<string[]> {
  const conflicted = await revertKeepingLaterChanges(git, commit);
  await rewrite(git, worktree, POLICY, withoutPolicyStoreAuthority);
  await rewrite(git, worktree, PRETTIER_IGNORE, withoutKnowledgeFrozenList);
  return conflicted.filter((path) => path !== POLICY && path !== PRETTIER_IGNORE).sort();
}
