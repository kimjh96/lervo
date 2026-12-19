import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** The nearest folder at or above `start` that holds `.lervo/project.yaml`, or null. */
export async function nearestProjectRoot(start: string): Promise<string | null> {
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
