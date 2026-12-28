/**
 * GitHub's answer to `git/trees/<commit>?recursive=1` for a commit with the files at `paths`; it
 * also lists each folder. `blobs` gives a path another content or mode than the default.
 */
export function gitTree(paths, blobs = {}) {
  const folders = new Set(
    paths.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, index, names) => names.slice(0, index + 1).join("/")),
    ),
  );
  return {
    truncated: false,
    tree: [
      ...[...folders].map((path) => ({
        path,
        mode: "040000",
        type: "tree",
        // A folder's hash follows its content, so it differs between any two commits here.
        sha: `folder of ${paths.length}`,
      })),
      ...paths.map((path) => ({
        path,
        mode: "100644",
        type: "blob",
        sha: "blob",
        ...blobs[path],
      })),
    ],
  };
}
