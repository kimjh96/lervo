/**
 * ADR-1094: which of the paths a document states a commit shows to be gone. That a commit's tree
 * lacks a path says so only when the tree could hold it: not below a link or a submodule, whose
 * files stand in another place, and not at a path Git ignores, which no commit is meant to hold. A path
 * Git gives no answer about is left out alone.
 */

import type { TrackedBlobs } from "./document-code-name-sources.js";
import { residentGit } from "./document-freshness-resident-git.js";

/** The folders a path stands in, the outermost first. */
function foldersOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
}

/** A name below no folder, which Git never refuses for where it stands. */
const PLAIN_NAME = "lervo";

/** Those of the paths, each as it is written, that Git ignores; throws when Git answers nothing. */
async function askIgnored(root: string, paths: readonly string[]): Promise<string[]> {
  const output = await residentGit(
    root,
    ["check-ignore", "--no-index", "-z", "--stdin"],
    paths.map((path) => `${path}\0`).join(""),
  ).catch((error: unknown) => {
    // Git answers 1 when it ignores none of them.
    if ((error as { code?: unknown }).code === 1) return "";
    throw error;
  });
  return output.split("\0");
}

/**
 * What Git answers about each path. One path it refuses, such as one behind a link, makes it refuse
 * the whole question, so a refused question is halved until that path stands alone.
 */
async function ignoredAndRefused(
  root: string,
  paths: readonly string[],
): Promise<{ ignored: Set<string>; refused: Set<string> }> {
  const ignored = new Set<string>();
  const refused = new Set<string>();
  const ask = async (part: readonly string[]): Promise<void> => {
    try {
      for (const path of await askIgnored(root, part)) ignored.add(path);
    } catch (error) {
      // A question of one plain name tells a refused path from a Git that answers nothing.
      if (part === paths) await askIgnored(root, [PLAIN_NAME]);
      if ((error as { code?: unknown }).code !== 128) throw error;
      if (part.length === 1) refused.add(part[0]!);
      else {
        const half = Math.ceil(part.length / 2);
        await ask(part.slice(0, half));
        await ask(part.slice(half));
      }
    }
  };
  if (paths.length > 0) await ask(paths);
  return { ignored, refused };
}

/** Those of `paths` that the commit shows to be gone. */
export async function gonePaths(
  root: string,
  tracked: Pick<TrackedBlobs, "paths" | "elsewhere">,
  paths: Iterable<string>,
): Promise<Set<string>> {
  const missing = [...new Set(paths)].filter(
    (path) =>
      !tracked.paths.has(path) && !foldersOf(path).some((folder) => tracked.elsewhere.has(folder)),
  );
  // Asked as a file and as a folder: only a closing slash lets a pattern for folders match a folder
  // that is not there. A path is left out when either question is refused or answered.
  const forms = (path: string) => [path, `${path}/`];
  const { ignored, refused } = await ignoredAndRefused(root, missing.flatMap(forms));
  return new Set(
    missing.filter((path) => !forms(path).some((form) => refused.has(form) || ignored.has(form))),
  );
}
