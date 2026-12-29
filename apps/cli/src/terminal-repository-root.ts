import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** The nearest initialized Lervo project at or above `start`, which need not exist; null when none. */
export async function enclosingRepositoryRoot(start: string): Promise<string | null> {
  let current = resolve(start);
  while (true) {
    try {
      const manifest = await lstat(resolve(current, ".lervo/project.yaml"));
      if (manifest.isFile() && !manifest.isSymbolicLink()) return current;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // `ENOTDIR` is a file on the way, which holds no project.
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** The directory is in no Lervo project, so there is nothing of one to read or record. */
export class NoEnclosingRepositoryError extends Error {
  constructor() {
    super("No initialized Lervo repository contains the hook working directory.");
  }
}

export async function resolveTerminalRepositoryRoot(start: string): Promise<string> {
  const root = await enclosingRepositoryRoot(start);
  if (root === null) throw new NoEnclosingRepositoryError();
  return root;
}
