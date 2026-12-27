import { lstat } from "node:fs/promises";

import { RepositorySnapshotError } from "./repository-snapshot-policy.js";

/** Refuse a snapshot root that is missing, unreadable, a file, or a symbolic link. */
export async function requireRealDirectory(root: string): Promise<void> {
  const unsafe = (cause?: unknown) =>
    new RepositorySnapshotError("The repository snapshot root is not a safe real directory.", {
      cause,
      fault: "root_unsafe",
    });
  const stats = await lstat(root).catch((cause: unknown) => {
    throw unsafe(cause);
  });
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw unsafe();
}
