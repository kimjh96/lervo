// Whether a merge is exactly what Git makes of its two parents, so it carries both unchanged. What a
// result landed and what had landed before it both ask it.
import { runGit } from "./workspace-base-git.js";

/** How long Git may take to merge one commit again before the merge counts as unreadable. */
const REMERGE_TIMEOUT_MS = 20_000;

/**
 * Whether a two-parent merge is Git's own merge of its parents; null when Git gave no answer.
 * `--remerge-diff` (Git 2.36) merges the parents again and lists each file whose result differs.
 */
export const isGitsOwnMerge = (root: string, merge: string): Promise<boolean | null> =>
  runGit(
    root,
    ["show", "--remerge-diff", "--format=", "--name-only", "--no-color", "--no-ext-diff", merge],
    { timeout: REMERGE_TIMEOUT_MS },
  ).then(
    (changed) => changed.trim() === "",
    () => null,
  );
