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

/** What stands at a path itself, or null when nothing does. */
async function standingAt(path: string): Promise<{ dev: number; ino: number } | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  }
}

/**
 * Asks the disk what a call did that reported a failure. When the disk cannot be read either, nobody
 * knows, so that error is thrown, with the call's own failure as its cause.
 */
async function lookAfter<T>(failure: unknown, look: () => Promise<T>): Promise<T> {
  try {
    return await look();
  } catch (error) {
    if (error instanceof Error) error.cause = failure;
    throw error;
  }
}

/**
 * Renames, and fails only when the file did not move. A disk can report a failure for a rename it
 * made, and a network disk reports a missing source when it repeats one. `to` was free before, so
 * a file there with none left at `from` is the one that moved.
 */
async function renameToFree(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    const moved = await lookAfter(
      error,
      async () => (await standingAt(from)) === null && (await standingAt(to)) !== null,
    );
    if (!moved) throw error;
  }
}

/** Moves a file away, to a place that is free. Answers false when nothing was there to move. */
export async function moveAside(from: string, to: string): Promise<boolean> {
  try {
    await renameToFree(from, to);
    return true;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false;
    throw error;
  }
}

/** Whether both names are one file, which is what a hard link makes. */
export async function isSameFile(first: string, second: string): Promise<boolean> {
  const [one, other] = [await standingAt(first), await standingAt(second)];
  return one !== null && other !== null && one.dev === other.dev && one.ino === other.ino;
}

/** Gives a file a second name. A hard link never replaces a file, so an earlier save stays. */
async function linkIfFree(from: string, to: string): Promise<"placed" | "taken" | "no_links"> {
  try {
    await link(from, to);
    return "placed";
  } catch (error) {
    // The disk says whether the link was made; the error alone does not.
    if (await lookAfter(error, () => isSameFile(from, to))) return "placed";
    if (isCode(error, "EEXIST")) return "taken";
    if (isCode(error, "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK")) return "no_links";
    throw error;
  }
}

/**
 * Moves a file out of one of Lervo's own folders to a free place. Answers false, and moves nothing,
 * when the place is taken. Once the file is in its place the answer is true, also when its old name
 * could not be removed: that name goes with its folder, whose removal reports its own failure.
 */
export async function placeIfFree(from: string, to: string): Promise<boolean> {
  await mkdir(dirname(to), { recursive: true });
  if ((await lstat(from)).isFile()) {
    const linked = await linkIfFree(from, to);
    if (linked === "placed") await unlink(from).catch(() => undefined);
    if (linked !== "no_links") return linked === "placed";
  }
  // A link, a folder, or a disk without hard links: look first, then move.
  if ((await fileHash(to)) !== null) return false;
  await renameToFree(from, to);
  return true;
}
