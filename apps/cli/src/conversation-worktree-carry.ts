// Carrying files out of a finished conversation's worktree before it goes (ADR-0703, ADR-0866), and
// putting them back when it does not go. What they are is not asked here.
import { cp, mkdir, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Moves a file or directory, across file systems too. */
async function move(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
  }
}

export interface CarriedFiles {
  /** Puts every carried file back where it was. */
  bringBack(): Promise<void>;
}

/** Some files did not move; `broughtBack` tells whether those that did went back. */
export class FilesNotCarried extends Error {
  constructor(readonly broughtBack: boolean) {
    super("The files Git ignores could not be carried out of the worktree.");
  }
}

/**
 * Moves `paths` of the worktree to the same places under `keep`. When one does not move, those
 * that did go back first, and it throws `FilesNotCarried`.
 */
export async function carryFiles(
  worktree: string,
  paths: readonly string[],
  keep: string,
): Promise<CarriedFiles> {
  const carried: string[] = [];
  const bringBack = async () => {
    for (const path of carried.splice(0).reverse())
      await move(resolve(keep, path), resolve(worktree, path));
  };
  try {
    for (const path of paths) {
      await move(resolve(worktree, path), resolve(keep, path));
      carried.push(path);
    }
  } catch {
    const broughtBack = await bringBack().then(
      () => true,
      () => false,
    );
    throw new FilesNotCarried(broughtBack);
  }
  return { bringBack };
}
