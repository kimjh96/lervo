/**
 * ADR-1094: which of the paths a document states a commit shows to be gone. That a commit's tree
 * lacks a path says so only when the tree could hold it: not below a link or a submodule, whose
 * files stand in another place, and not at a path Git ignores, which no commit is meant to hold.
 */

import { lstat } from "node:fs/promises";
import { join } from "node:path";

import type { TrackedBlobs } from "./document-code-name-sources.js";
import { residentGit } from "./document-freshness-resident-git.js";

/** The folders a path stands in, the outermost first. */
function foldersOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
}

/** Whether the checkout reaches the path through a link that the commit does not hold. */
async function behindCheckoutLink(root: string, path: string): Promise<boolean> {
  for (const folder of foldersOf(path)) {
    try {
      if ((await lstat(join(root, folder))).isSymbolicLink()) return true;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
  }
  return false;
}

/** Those of the paths Git ignores as a file or as a folder, present or not. */
async function ignoredPaths(root: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const output = await residentGit(
    root,
    ["check-ignore", "--no-index", "-z", "--stdin"],
    // Only a closing slash lets a pattern for folders match a folder that is not there.
    paths.map((path) => `${path}\0${path}/\0`).join(""),
  ).catch((error: unknown) => {
    // Git answers 1 when it ignores none of them.
    if ((error as { code?: unknown }).code === 1) return "";
    throw error;
  });
  return new Set(output.split("\0").map((path) => path.replace(/\/$/u, "")));
}

/** Those of `paths` that the commit shows to be gone. */
export async function gonePaths(
  root: string,
  tracked: Pick<TrackedBlobs, "paths" | "elsewhere">,
  paths: Iterable<string>,
): Promise<Set<string>> {
  const missing: string[] = [];
  for (const path of new Set(paths)) {
    if (tracked.paths.has(path)) continue;
    if (foldersOf(path).some((folder) => tracked.elsewhere.has(folder))) continue;
    // Git refuses the whole question when one of its paths is behind a link.
    if (!(await behindCheckoutLink(root, path))) missing.push(path);
  }
  const ignored = await ignoredPaths(root, missing);
  return new Set(missing.filter((path) => !ignored.has(path)));
}
