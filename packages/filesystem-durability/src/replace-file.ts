import { constants, readFileSync, renameSync } from "node:fs";
import { chmod, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { syncDirectory } from "./directory-sync.js";
import { stagedPath } from "./staged-file.js";

export interface ReplaceFileOptions {
  /** The file mode the replacement gets, whatever the process mask; owner-only by default. */
  mode?: number;
  /** Whether the directory entry is synced too, so the rename itself survives a power loss. */
  syncDirectory?: boolean;
  /**
   * The text the file held when `content` was derived from it, null for no file. When it holds
   * something else at the rename, nothing is replaced, so an edit made meanwhile stays.
   */
  expected?: string | null;
  /**
   * An existing folder on the same volume for the temporary file, beside `path` by default. A folder
   * that holds nothing else can be swept beside a write, however many files stand beside `path`.
   */
  stagingDirectory?: string;
  platform?: NodeJS.Platform;
}

/** Whether `path` still holds exactly `expected`, null for no file. */
function holds(path: string, expected: string | null): boolean {
  try {
    const found = readFileSync(path);
    return expected !== null && found.equals(Buffer.from(expected));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return expected === null;
  }
}

/**
 * Replaces `path` with `content` so a reader sees the old bytes or the new, never a mix: the
 * content goes to a hidden temporary file, is synced, and is renamed over `path`; the
 * directory is then synced. A failure leaves `path` as it was and removes the temporary file.
 * Returns whether it replaced the file: false only when `expected` is given and no longer holds.
 */
export async function replaceFile(
  path: string,
  content: string | Uint8Array,
  options: ReplaceFileOptions = {},
): Promise<boolean> {
  const mode = options.mode ?? 0o600;
  const temporary = stagedPath(path, options.stagingDirectory);
  let renamed = false;
  try {
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      mode,
    );
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // The process mask may have narrowed the mode the file was created with.
    await chmod(temporary, mode);
    if (options.expected === undefined) await rename(temporary, path);
    else {
      // Nothing of this process runs between the comparison and the rename.
      if (!holds(path, options.expected)) return false;
      renameSync(temporary, path);
    }
    renamed = true;
    if (options.syncDirectory ?? true) await syncDirectory(dirname(path), options.platform);
    return true;
  } finally {
    if (!renamed) await rm(temporary, { force: true });
  }
}
