import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { removeAbandonedStagedFiles } from "@lervo/filesystem-durability";
import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";

/**
 * Removes the workforce state writes that a crash stopped before they took their name, and answers
 * how many. Every state file lies in the workforce home or in one of its folders. It creates
 * nothing: a repository without a workforce has no such writes.
 */
export async function removeAbandonedWorkforceWrites(repositoryRoot: string): Promise<number> {
  const home = await inspectRepositoryCoordinationHome(repositoryRoot);
  if (home === null) return 0;
  let removed = await removeAbandonedStagedFiles(home.workforce);
  for (const entry of await readdir(home.workforce, { withFileTypes: true }))
    if (entry.isDirectory())
      removed += await removeAbandonedStagedFiles(resolve(home.workforce, entry.name));
  return removed;
}
