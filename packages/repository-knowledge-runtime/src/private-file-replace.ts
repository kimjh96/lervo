import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * Where a private file is written before it takes its record's place. All of them share this one
 * directory, so what a killed process leaves is found without knowing which record it was writing.
 */
const WRITING_ROOT = ".lervo/state/knowledge/writing";
/** Far longer than any write takes, so a file still being written is never removed. */
const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;

/** Makes each directory under the root and checks every part of their paths once. */
async function ensureDirectories(root: string, relatives: readonly string[]): Promise<void> {
  const checked = new Set<string>();
  for (const relative of relatives) {
    let directory = resolve(root);
    for (const part of relative.split("/")) {
      directory = resolve(directory, part);
      if (checked.has(directory)) continue;
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const observed = await lstat(directory);
      if (!observed.isDirectory() || observed.isSymbolicLink())
        throw new Error(
          `private_state_directory_invalid: ${relative} is not a directory of its own`,
        );
      checked.add(directory);
    }
  }
}

/**
 * Puts `text` in the place of one private file, whole or not at all: 0600, in 0700 directories
 * under the repository root. A symbolic link or other non-directory on the path fails instead of
 * being followed.
 */
export async function replacePrivateFile(
  root: string,
  directory: string,
  name: string,
  text: string,
): Promise<void> {
  await ensureDirectories(root, [directory, WRITING_ROOT]);
  const temporary = resolve(root, WRITING_ROOT, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, resolve(root, directory, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Removes what killed writes left; the record each was for still holds what it held before. */
export async function pruneLeftPrivateWrites(root: string, now: Date): Promise<void> {
  const writing = resolve(root, WRITING_ROOT);
  const names = await readdir(writing).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    const path = resolve(writing, name);
    // One that is gone by now was renamed into its place.
    const written = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (written !== null && now.getTime() - written.mtimeMs >= LEFT_BEHIND_MS)
      await rm(path, { force: true });
  }
}
