import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";

/**
 * ADR-0676: whether the checkout a Node moves to already holds every event record the
 * checkout it leaves holds. A move carries no `.lervo/data`, so the Node that restarts at the new
 * root reads only that root's store. `contained` means no record is left behind: the old root has
 * no record, or the new root's chain has the old head at the same sequence with the same hash,
 * which the hash chain extends to every earlier record. `diverged` means the new root's store is
 * missing, shorter, or forked. `unreadable` means either store or manifest could not be proved.
 */
export type NodeRootMoveStoreComparison = "contained" | "diverged" | "unreadable";

async function hasEventStore(root: string): Promise<boolean> {
  const metadata = await lstat(resolve(root, lervoRelativePaths.eventDatabase)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  return metadata !== null;
}

/** Opens a root's existing stores without creating, migrating, or rebinding anything there. */
async function withReadOnlyStorage<T>(
  root: string,
  projectId: string,
  read: (storage: ProjectStorage) => T,
): Promise<T> {
  const storage = await openReadOnlyProjectStorage(root);
  try {
    if (storage.manifest.projectId !== projectId)
      throw new Error("The checkout manifest names another project.");
    return read(storage);
  } finally {
    await storage.close();
  }
}

/** Read-only on both roots; it never writes a store, a manifest, or a file in either checkout. */
export async function compareNodeRootMoveStores(input: {
  fromRoot: string;
  toRoot: string;
  projectId: string;
}): Promise<NodeRootMoveStoreComparison> {
  try {
    if (!(await hasEventStore(input.fromRoot))) return "contained";
    const head = await withReadOnlyStorage(input.fromRoot, input.projectId, (storage) =>
      storage.events.latest(),
    );
    if (head === null) return "contained";
    if (!(await hasEventStore(input.toRoot))) return "diverged";
    const match = await withReadOnlyStorage(
      input.toRoot,
      input.projectId,
      (storage) => storage.events.list({ afterSeq: head.seq - 1, limit: 1 })[0] ?? null,
    );
    return match !== null && match.seq === head.seq && match.eventHash === head.eventHash
      ? "contained"
      : "diverged";
  } catch {
    return "unreadable";
  }
}
