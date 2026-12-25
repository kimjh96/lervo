import { link, lstat, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

import { sha256 } from "./integrity.js";

function isCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

/** The hash of a regular file, null when nothing is there, and "other" for a link or a folder. */
export async function fileHash(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) return "other";
    return sha256(await readFile(path));
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  }
}

/** Moves a file away. Answers false when nothing was there to move. */
export async function moveAside(from: string, to: string): Promise<boolean> {
  try {
    await rename(from, to);
    return true;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false;
    throw error;
  }
}

/** Moves a file to a free place. Answers false, and moves nothing, when the place is taken. */
export async function placeIfFree(from: string, to: string): Promise<boolean> {
  await mkdir(dirname(to), { recursive: true });
  if ((await lstat(from)).isFile()) {
    try {
      // A hard link never replaces a file, so a save that arrived first stays.
      await link(from, to);
      await unlink(from);
      return true;
    } catch (error) {
      if (isCode(error, "EEXIST")) return false;
      if (!isCode(error, "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK")) throw error;
    }
  }
  // A link, a folder, or a disk without hard links: look first, then move.
  if ((await fileHash(to)) !== null) return false;
  await rename(from, to);
  return true;
}
