import { accessSync, constants, lstatSync, writeFileSync } from "node:fs";

/** Lervo's private files are read and written by their owner only. */
export const OWNER_ONLY_FILE_MODE = 0o600;
const NOT_A_REGULAR_FILE = "A SQLite database path is not a regular file.";

/**
 * Creates the file of a SQLite database owner-only when it is missing, before SQLite opens it; its
 * journal takes the same mode. An existing file is left alone and never opened: POSIX drops every
 * lock a process has on a file when that process closes any handle on it, so an open and close here
 * would hand a lock this process holds to the next process that asks (ADR-0986). The creation is
 * synchronous, so nothing else in this process holds the new file before its handle is closed.
 * A caller that reports an unsafe file with its own code checks the path itself.
 */
export function createMissingSqliteFile(path: string): void {
  try {
    writeFileSync(path, "", { flag: "wx", mode: OWNER_ONLY_FILE_MODE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/**
 * Creates the file when it is missing, and refuses a path that is not a regular file or that this
 * process may not read and write, the latter with the system's own code, such as `EACCES`.
 */
export function createPrivateSqliteFile(path: string): void {
  createMissingSqliteFile(path);
  if (!lstatSync(path).isFile()) throw new Error(NOT_A_REGULAR_FILE);
  accessSync(path, constants.R_OK | constants.W_OK);
}
