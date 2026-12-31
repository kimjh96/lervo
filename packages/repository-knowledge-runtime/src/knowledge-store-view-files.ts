// The files of a convergence view's working tree: what they hold, what changed in them since a
// base, and putting them back at one. The checkout's own files are never touched.
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  isLervoCheckoutLocal,
  lervoCheckoutLocalEntries,
  lervoRelativePaths,
} from "@lervo/project";

import { viewGit } from "./knowledge-store-view-git.js";

/**
 * The tree the view's working tree holds now, committed or not, untracked files Git does not ignore
 * included. A copy of the view's index keeps its stat cache and its times, so unchanged files are
 * not hashed again and recent ones still are; the view's own index is untouched.
 */
async function viewWorkingTree(viewRoot: string): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "lervo-store-view-tree-"));
  try {
    const index = join(scratch, "index");
    const own = (await viewGit(viewRoot, ["rev-parse", "--git-path", "index"], "tree"))
      .toString("utf8")
      .trim();
    const source = isAbsolute(own) ? own : join(viewRoot, own);
    const copied = await copyFile(source, index).then(
      () => true,
      () => false,
    );
    // Git trusts a cached stat only for entries older than the index file itself, and checks the
    // rest by content. The copy keeps the original's times, or a file written in the same second
    // as the view's index would read as unchanged.
    if (copied) {
      const times = await stat(source);
      await utimes(index, times.atime, times.mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    await viewGit(viewRoot, ["add", "-A", "--", "."], "tree", { env });
    return (await viewGit(viewRoot, ["write-tree"], "tree", { env })).toString("utf8").trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Puts the view's files at `commit`: untracked results go, and ignored state stays. What belongs to
 * one checkout, such as convergence's state, stays also where the repository's `.lervo/.gitignore`
 * is older than one of its entries or missing.
 */
export async function putViewFilesAt(viewRoot: string, commit: string): Promise<void> {
  await viewGit(viewRoot, ["checkout", "--detach", "--force", commit], "checkout");
  const kept = lervoCheckoutLocalEntries.map(
    (entry) => `--exclude=/${lervoRelativePaths.root}/${entry}`,
  );
  await viewGit(viewRoot, ["clean", "-fd", ...kept], "clean");
}

/**
 * Paths whose bytes in the view's working tree differ from `base`, committed or not, untracked
 * files included. One checkout's own files, such as convergence's state and the delegation copied
 * into the view, are never a change, also where the repository's `.lervo/.gitignore` is older than
 * one of them or missing.
 */
export async function viewChangedPaths(viewRoot: string, base: string): Promise<string[]> {
  const tree = await viewWorkingTree(viewRoot);
  return (
    await viewGit(
      viewRoot,
      ["diff-tree", "-r", "--name-only", "-z", "--no-renames", base, tree],
      "diff",
    )
  )
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "" && !isLervoCheckoutLocal(path))
    .sort();
}
