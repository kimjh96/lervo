// The ignore file that keeps the rebuildable publication root out of Git (ADR-0927). It lies inside
// that root, which holds only what Lervo generates, so the repository's own `.gitignore` is never
// a place Lervo writes to.
import { lstat } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { gitIgnoreObservation } from "./git-ignored-status.js";
import { sha256 } from "./integrity.js";
import type { KnowledgeFileOperation } from "./types.js";

/** Leaves itself out of its own rule, so a commit carries the rule to every clone. */
const PUBLICATION_IGNORE =
  "# Lervo: the pages in this folder are generated, and each checkout builds its own (ADR-0927).\n*\n!.gitignore\n";

/** The path of the ignore file inside the publication root. */
export function publicationIgnorePath(publicationRoot: string): string {
  return posix.join(posix.normalize(publicationRoot), ".gitignore");
}

/**
 * Whether Git would keep a new file at `path`. `--no-index` asks for the rule alone: an index page
 * an earlier version committed stays tracked, and must not hide that the rule is there. Outside a
 * work tree Git keeps nothing; an answer cut at its limit is a failure, not a "no".
 */
async function gitWouldKeep(root: string, path: string): Promise<boolean> {
  try {
    await gitIgnoreObservation(root, ["check-ignore", "--no-index", "--quiet", "--", path]);
    return false;
  } catch (error) {
    const { code, killed } = error as { code?: unknown; killed?: boolean };
    if (killed === true) throw error;
    return code === 1;
  }
}

/**
 * The creation of the ignore file, or `null` when nothing is needed: a rule of the repository's own
 * already covers the generated pages, or an ignore file is there, Lervo's or a person's.
 */
export async function planPublicationIgnore(input: {
  root: string;
  publicationRoot: string;
}): Promise<KnowledgeFileOperation | null> {
  const path = publicationIgnorePath(input.publicationRoot);
  const present = await lstat(resolve(input.root, path)).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (present) return null;
  // The index is the page every generation writes.
  if (!(await gitWouldKeep(input.root, posix.join(posix.dirname(path), "index.md")))) return null;
  return {
    path,
    action: "create",
    ownership: "lervo_generated",
    mediaType: "text/plain",
    content: PUBLICATION_IGNORE,
    desiredHash: sha256(PUBLICATION_IGNORE),
  };
}
