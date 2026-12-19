// A conversation's worktree of a project whose `.lervo/` is not in the repository.
import { copyFile, lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { CommandFailure } from "./command-error-output.js";
import { runGit } from "./workspace-base-git.js";

const GIT_TIMEOUT_MS = 10_000;
const MANIFEST = ".lervo/project.yaml";

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

/**
 * Gives a new worktree the `.lervo/` files a commit of the project's `.lervo/` would have checked
 * out, when the project's `.lervo/` is not in the repository, such as a folder added as it is,
 * whose files Lervo never commits (pli_9e6e6b8f). They are the main checkout's untracked files
 * under `.lervo/` that Git does not ignore, so the worktree is a checkout of the project like any
 * other: every command and hook run there finds it the one way they all do, and records into the
 * main checkout as a linked worktree does (ADR-0633). The worktree's `.lervo/.gitignore` ignores
 * the whole folder, itself included, so the worktree shows nothing of Lervo's as a change and
 * nothing of the owner's is committed. A worktree that checked out a manifest is left as it is.
 * Returns how many files it placed. When Git ignores the manifest itself, no commit would carry
 * it, so the start fails with `workspace_project_manifest_ignored` instead of a conversation
 * whose commands cannot find their project.
 */
export async function keepCheckoutLervoLocal(
  repositoryRoot: string,
  workspacePath: string,
): Promise<number> {
  if (await exists(resolve(workspacePath, MANIFEST))) return 0;
  const listed = await runGit(
    repositoryRoot,
    ["ls-files", "-z", "--others", "--exclude-standard", "--", ".lervo"],
    { timeout: GIT_TIMEOUT_MS, raw: true, unset: ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] },
  );
  const files = listed.split("\0").filter((path) => path !== "");
  if (!files.includes(MANIFEST))
    throw new CommandFailure(
      "workspace_project_manifest_ignored",
      `Git ignores ${MANIFEST} in ${repositoryRoot}, so a worktree cannot carry the project. Stop ignoring it, or commit .lervo/.`,
      { repositoryRoot },
    );
  for (const path of files) {
    const target = resolve(workspacePath, path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(resolve(repositoryRoot, path), target);
  }
  await writeFile(resolve(workspacePath, ".lervo/.gitignore"), "*\n");
  return files.length;
}
