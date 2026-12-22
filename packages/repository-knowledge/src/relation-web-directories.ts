import type { RelationWeb } from "./relation-web.js";

const markdownPattern = /\.mdx?$/iu;

/** The directories above a path, the top-level one first. */
export function relationAncestors(path: string): string[] {
  const segments = path.split("/");
  return segments.slice(1).map((_segment, index) => segments.slice(0, index + 1).join("/"));
}

/**
 * The directories a changed path reaches the documents of. A changed document reaches the documents
 * naming it through its header, not as a path change, and a top-level directory such as `packages/`
 * names a repository area, not a changed part.
 */
export function relationChangedDirectories(path: string): string[] {
  return markdownPattern.test(path) ? [] : relationAncestors(path).slice(1);
}

/** The directories a change empties: no tracked file stays below them. */
export function removedDirectories(
  web: Pick<RelationWeb, "trackedFiles" | "directoryFileCounts">,
  deleted: ReadonlySet<string>,
): Set<string> {
  const deletedBelow = new Map<string, number>();
  for (const path of deleted)
    if (web.trackedFiles.has(path))
      for (const directory of relationAncestors(path))
        deletedBelow.set(directory, (deletedBelow.get(directory) ?? 0) + 1);
  const removed = new Set<string>();
  for (const path of deleted)
    for (const directory of relationAncestors(path))
      if ((web.directoryFileCounts.get(directory) ?? 0) - (deletedBelow.get(directory) ?? 0) <= 0)
        removed.add(directory);
  return removed;
}
