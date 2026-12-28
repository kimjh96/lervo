// Every path a commit changed since its merge base with another, from GitHub's compare and, when
// that list may be cut off, from the trees of both commits (ADR-1052). Paths that cannot all be
// read throw with the cause, so no caller takes a cut-off list for the whole change.

/** GitHub's compare lists at most 300 files, on any page; a list that long may be cut off. */
export const COMPARE_FILE_LIMIT = 300;

/** Each file of `revision` with its content and mode, as one comparable text per path. */
async function treeFiles(api, repository, revision) {
  const answer = await api(`repos/${repository}/git/trees/${revision}?recursive=1`);
  if (!Array.isArray(answer?.tree) || answer.truncated !== false)
    throw new Error(`git_tree_incomplete: ${revision}`);
  return new Map(
    answer.tree
      .filter(({ type }) => type !== "tree")
      .map(({ path, mode, sha }) => [path, `${mode} ${sha}`]),
  );
}

async function treeChanges({ api, repository, base, head }) {
  if (!base) throw new Error(`compare_merge_base_missing: ${head}`);
  const before = await treeFiles(api, repository, base);
  const after = await treeFiles(api, repository, head);
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
}

/**
 * GitHub's comparison of `base` with `head`: its `status`, its `mergeBase`, and in `files` every
 * path `head` changed since that merge base. A `diverged` comparison lists only the head's side. A
 * renamed file counts under both names. Reading a cut-off list costs two more calls.
 */
export async function readComparison({ api, repository, base, head }) {
  const comparison = await api(`repos/${repository}/compare/${base}...${head}`);
  const listed = comparison?.files;
  if (!Array.isArray(listed)) throw new Error(`compare_files_missing: ${base}...${head}`);
  const mergeBase = comparison.merge_base_commit?.sha;
  const files =
    listed.length < COMPARE_FILE_LIMIT
      ? listed.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean))
      : await treeChanges({ api, repository, base: mergeBase, head });
  return { status: comparison.status, mergeBase, files };
}
