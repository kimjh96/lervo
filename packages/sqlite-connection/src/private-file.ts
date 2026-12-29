import { accessSync, chmodSync, constants, lstatSync, statSync, writeFileSync } from "node:fs";

/** Lervo's private files are read and written by their owner only. */
export const OWNER_ONLY_FILE_MODE = 0o600;
/** The directories Lervo makes for such files are opened by their owner only. */
export const OWNER_ONLY_DIRECTORY_MODE = 0o700;
const PERMISSION_BITS = 0o777;
const NOT_REGULAR_FILE_CODE = "sqlite_path_not_regular_file";

/** Something else, such as a directory or a link, stands where a private SQLite file belongs. */
class SqlitePathNotRegularFileError extends Error {
  override readonly name = "SqlitePathNotRegularFileError";
  readonly code = NOT_REGULAR_FILE_CODE;

  constructor(readonly path: string) {
    // Like a system error's, the message starts with its code and ends without a period, so a
    // sentence that carries it as its reason stays one sentence.
    super(`${NOT_REGULAR_FILE_CODE}: '${path}' is not a regular file; move it away and try again`);
  }
}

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
 * Creates the file when it is missing. It refuses a path that is not a regular file with
 * `sqlite_path_not_regular_file`, and one this process may not read and write with the system's
 * own code, such as `EACCES`; both name the path.
 */
export function createPrivateSqliteFile(path: string): void {
  createMissingSqliteFile(path);
  if (!lstatSync(path).isFile()) throw new SqlitePathNotRegularFileError(path);
  accessSync(path, constants.R_OK | constants.W_OK);
}

/**
 * Takes the file away from everyone but its owner. A file that is already owner-only is not touched:
 * setting the mode it has still changes the file's status time, which a file watch reports, so a
 * watcher that opens the file to read it would wake itself without end.
 */
export function restrictSqliteFileToOwner(path: string): void {
  if ((statSync(path).mode & PERMISSION_BITS) !== OWNER_ONLY_FILE_MODE)
    chmodSync(path, OWNER_ONLY_FILE_MODE);
}
