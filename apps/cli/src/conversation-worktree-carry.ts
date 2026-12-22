// Carrying files out of a finished conversation's worktree before it goes (ADR-0703, ADR-0868), and
// putting them back when it does not go. What they are is not asked here.
import { cp, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Moves a file or directory, across file systems too. */
async function move(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    try {
      await cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    } catch (failure) {
      // Nothing left `from` yet, so what was copied so far is no only copy.
      await rm(to, { recursive: true, force: true });
      throw failure;
    }
    await rm(from, { recursive: true, force: true });
  }
}

/** Removes `directory` when no file is anywhere under it, and tells whether it did. */
async function removeEmptied(directory: string): Promise<boolean> {
  try {
    for (const entry of await readdir(directory, { withFileTypes: true }))
      if (!entry.isDirectory() || !(await removeEmptied(resolve(directory, entry.name))))
        return false;
    await rmdir(directory);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

const isThere = (path: string) =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
  );

export interface CarriedFiles {
  /**
   * Puts back every carried file whose place is still free, and tells whether all went back. One
   * that did not stays where it was carried; nothing here deletes a file.
   */
  bringBack(): Promise<boolean>;
}

/** Some files did not move; `broughtBack` tells whether nothing of them stayed where they went. */
export class FilesNotCarried extends Error {
  constructor(readonly broughtBack: boolean) {
    super("The files Git ignores could not be carried out of the worktree.");
  }
}

/**
 * Moves `paths` of the worktree to the same places under `keep`, a directory of this carry alone,
 * which goes once everything went back. When one does not move, those that did go back first, and it
 * throws `FilesNotCarried`.
 */
export async function carryFiles(
  worktree: string,
  paths: readonly string[],
  keep: string,
): Promise<CarriedFiles> {
  const carried: string[] = [];
  const bringBack = async () => {
    for (const path of carried.splice(0).reverse()) {
      const place = resolve(worktree, path);
      // What stands there by now was written since; it is not written over.
      if (!(await isThere(place))) await move(resolve(keep, path), place).catch(() => undefined);
    }
    return removeEmptied(keep);
  };
  try {
    for (const path of paths) {
      await move(resolve(worktree, path), resolve(keep, path));
      carried.push(path);
    }
  } catch {
    throw new FilesNotCarried(await bringBack());
  }
  return { bringBack };
}
