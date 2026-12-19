// A conversation's worktree of a project whose `.lervo/` is not in the repository.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * Gives a new worktree the `.lervo/` folder every checkout keeps its own state in, when the
 * checkout has none: the project's `.lervo/` is not in the repository, such as a folder added as
 * it is, whose files Lervo never commits (pli_9e6e6b8f). The worktree's project and evidence stay
 * the main checkout's (terminal roots); this folder holds only the checkout's state, such as its
 * current workstream and source gate, as `.lervo/state/` and `.lervo/data/` do in a checkout
 * whose `.lervo/` is committed. Its `.gitignore` ignores the whole folder, itself included, so
 * the worktree shows nothing of Lervo's as a change and nothing of it is committed.
 * Returns whether it created the folder; a checkout that has one keeps it as it is.
 */
export async function keepCheckoutLervoLocal(workspacePath: string): Promise<boolean> {
  const lervo = resolve(workspacePath, ".lervo");
  try {
    await mkdir(lervo);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  await writeFile(resolve(lervo, ".gitignore"), "*\n", { flag: "wx" });
  return true;
}
