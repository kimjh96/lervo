// Launch-record files whose content did not read, kept beside the file a write puts in their place.
// Their bytes may name open conversations' worktrees, so they are never overwritten, and only the
// oldest leave, past `SET_ASIDE_FILE_LIMIT`.
import { createHash } from "node:crypto";
import { link, lstat, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { CommandFailure } from "./command-error-output.js";

/** Files kept. Each needs its own damage to the records, so more than a few means a failing disk. */
export const SET_ASIDE_FILE_LIMIT = 8;

/** One kept file. */
export interface SetAsideFile {
  readonly path: string;
  /** When it was set aside. */
  readonly at: Date;
}

const setAsidePrefix = (recordsPath: string) => `${basename(recordsPath, ".json")}.unread-`;

/** Where a file at `recordsPath` with these bytes goes; the same bytes always go to one place. */
function setAsidePath(recordsPath: string, bytes: Buffer): string {
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return resolve(dirname(recordsPath), `${setAsidePrefix(recordsPath)}${digest}.json`);
}

/** The kept files of the records at `recordsPath`, oldest first. */
export async function setAsideFiles(recordsPath: string): Promise<SetAsideFile[]> {
  const directory = dirname(recordsPath);
  const names = await readdir(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const files = await Promise.all(
    names
      .filter((name) => name.startsWith(setAsidePrefix(recordsPath)) && name.endsWith(".json"))
      .map(async (name) => {
        const path = resolve(directory, name);
        // The link that set it aside was the last change to the file itself.
        const file = await lstat(path).catch((error: unknown) => {
          // Removed since the folder was listed.
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        });
        return file === null ? [] : [{ path, at: file.ctime }];
      }),
  );
  return files.flat().sort((left, right) => left.at.getTime() - right.at.getTime());
}

/** Removes the oldest files past the limit, never `added`. One that stays goes at the next. */
async function dropOldestSetAside(recordsPath: string, added: string): Promise<void> {
  try {
    const earlier = (await setAsideFiles(recordsPath)).filter(({ path }) => path !== added);
    const excess = Math.max(0, earlier.length + 1 - SET_ASIDE_FILE_LIMIT);
    for (const { path } of earlier.slice(0, excess)) await rm(path, { force: true });
  } catch {
    // The launch goes on: the next file set aside removes every one past the limit.
  }
}

/** A records file that does not read, as its bytes. */
export interface UnreadFile {
  readonly text: string;
  /**
   * Keeps the bytes under their own name, and returns where. The file also stays where it is until the write that
   * follows replaces it, so a process that ends in between loses neither.
   */
  setAside(): Promise<string>;
}

/**
 * The file's bytes, or a refusal when they cannot be read at all: then the disk or the host failed,
 * not the content, and the file may be whole.
 */
export async function unreadFile(recordsPath: string): Promise<UnreadFile> {
  const bytes = await readFile(recordsPath).catch((error: unknown) => {
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo could not read its records of prepared sessions, so it left them as they are.",
      { cause: (error as NodeJS.ErrnoException).code ?? "unknown" },
    );
  });
  return {
    text: bytes.toString("utf8"),
    async setAside() {
      const path = setAsidePath(recordsPath, bytes);
      await link(recordsPath, path).catch((error: unknown) => {
        // The same bytes are already kept.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      await dropOldestSetAside(recordsPath, path);
      return path;
    },
  };
}
