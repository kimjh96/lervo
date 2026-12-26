import { randomUUID } from "node:crypto";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { ensurePrivateDirectories, listPrivateFiles, UUID_PATTERN } from "./private-directory.js";

/**
 * Where a private file is written before it takes its record's place. All of them share this one
 * directory, so what a killed process leaves is found without knowing which record it was writing.
 */
const WRITING_ROOT = ".lervo/state/knowledge/writing";
/** Far longer than any write takes, so a file still being written is never removed. */
const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;

const WRITTEN = new RegExp(`^${UUID_PATTERN}\\.tmp$`, "u");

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
  await ensurePrivateDirectories(root, [directory, WRITING_ROOT]);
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

/**
 * Removes what killed writes left; the record each was for still holds what it held before. One
 * that is gone by now was renamed into its place. Earlier releases wrote each file beside its
 * record under another name; those are not looked for here.
 */
export async function pruneLeftPrivateWrites(root: string, now: Date): Promise<void> {
  for (const { name, modifiedAt } of await listPrivateFiles(root, WRITING_ROOT, WRITTEN))
    if (now.getTime() - modifiedAt >= LEFT_BEHIND_MS)
      await rm(resolve(root, WRITING_ROOT, name), { force: true });
}
