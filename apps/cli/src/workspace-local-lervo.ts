// A conversation's worktree of a project whose `.lervo/` is not in the repository.
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  CHECKOUT_LERVO_IGNORE,
  repositoryLervoSources,
  syncCheckoutLervo,
} from "./checkout-lervo-sync.js";
import { CommandFailure } from "./command-error-output.js";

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
 * nothing of the owner's is committed. The copy's record lets every later sync keep the two as
 * one source (`syncCheckoutLervo`). A worktree that checked out a manifest is left as it is.
 * Returns how many files it placed. When Git ignores the manifest itself, no commit would carry
 * it, so the start fails with `workspace_project_manifest_ignored` instead of a conversation
 * whose commands cannot find their project.
 */
export async function keepCheckoutLervoLocal(
  repositoryRoot: string,
  workspacePath: string,
): Promise<number> {
  if (await exists(resolve(workspacePath, MANIFEST))) return 0;
  if (!(await repositoryLervoSources(repositoryRoot)).includes(MANIFEST))
    throw new CommandFailure(
      "workspace_project_manifest_ignored",
      `Git ignores ${MANIFEST} in ${repositoryRoot}, so a worktree cannot carry the project. Stop ignoring it, or commit .lervo/.`,
      { repositoryRoot },
    );
  const ignore = resolve(workspacePath, CHECKOUT_LERVO_IGNORE);
  await mkdir(dirname(ignore), { recursive: true });
  await writeFile(ignore, "*\n");
  return (await syncCheckoutLervo(repositoryRoot, workspacePath)).toCheckout.length;
}
