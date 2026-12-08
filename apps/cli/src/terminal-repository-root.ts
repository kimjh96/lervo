import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/**
 * The nearest directory at or above `start` that holds `.lervo/project.yaml`, or null when none
 * does, such as a repository Lervo does not manage. A read that fails other than as missing throws.
 */
export async function findTerminalRepositoryRoot(start: string): Promise<string | null> {
  let current = resolve(start);
  while (true) {
    try {
      const manifest = await lstat(resolve(current, ".lervo/project.yaml"));
      if (manifest.isFile() && !manifest.isSymbolicLink()) return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export async function resolveTerminalRepositoryRoot(start: string): Promise<string> {
  const root = await findTerminalRepositoryRoot(start);
  if (root === null)
    throw new Error("No initialized Lervo repository contains the hook working directory.");
  return root;
}
