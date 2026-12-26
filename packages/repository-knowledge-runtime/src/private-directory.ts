import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

/** The name `randomUUID` gives, as a pattern for the names Lervo's own writers use. */
export const UUID_PATTERN = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";

/** A link or another file stands where a private directory goes. */
export const PRIVATE_DIRECTORY_INVALID = "private_state_directory_invalid";
/** Private files whose time has passed could not be judged or removed. */
const FILES_NOT_REMOVED = "private_files_not_removed";

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

const whenThere = <T>(found: Promise<T>): Promise<T | null> =>
  found.catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  });

/** Each directory of the path below the root, from the outermost one in. */
function directoriesOf(root: string, relative: string): string[] {
  const parts = relative.split("/");
  return parts.map((_, index) => resolve(root, ...parts.slice(0, index + 1)));
}

/** Whether the directory is there; throws when a link or another file stands in its place. */
async function isPrivateDirectory(directory: string): Promise<boolean> {
  const observed = await whenThere(lstat(directory));
  if (observed === null) return false;
  if (!observed.isDirectory())
    throw Object.assign(
      new Error(`${PRIVATE_DIRECTORY_INVALID}: ${directory} is not a directory of its own`),
      { code: PRIVATE_DIRECTORY_INVALID },
    );
  return true;
}

/** Makes each directory under the root and checks every part of their paths once. */
export async function ensurePrivateDirectories(
  root: string,
  relatives: readonly string[],
): Promise<void> {
  for (const directory of new Set(relatives.flatMap((each) => directoriesOf(root, each)))) {
    await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
      if (codeOf(error) !== "EEXIST") throw error;
    });
    await isPrivateDirectory(directory);
  }
}

export interface PrivateFile {
  readonly name: string;
  readonly modifiedAt: number;
}

/**
 * The regular files directly in one private directory whose whole name `mine` matches, for a caller
 * that removes some of them. It checks the path as a write does, so a link on it fails instead of
 * leading outside the repository, and it leaves out every other file, link, and directory: Lervo
 * did not write those. A directory or a file that is not there is left out too.
 */
export async function listPrivateFiles(
  root: string,
  relative: string,
  mine: RegExp,
): Promise<readonly PrivateFile[]> {
  for (const directory of directoriesOf(root, relative))
    if (!(await isPrivateDirectory(directory))) return [];
  const directory = resolve(root, relative);
  const files: PrivateFile[] = [];
  for (const name of (await whenThere(readdir(directory))) ?? []) {
    if (!mine.test(name)) continue;
    const observed = await whenThere(lstat(resolve(directory, name)));
    if (observed?.isFile() === true) files.push({ name, modifiedAt: observed.mtimeMs });
  }
  return files;
}

/** How many of the failures had each code, or each error name where there is no code. */
function countedCodes(failures: readonly unknown[]): string {
  const counts = new Map<string, number>();
  for (const failure of failures) {
    const code = codeOf(failure) ?? (failure instanceof Error ? failure.name : "unknown");
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].map(([code, count]) => `${count} ${code}`).join(", ");
}

/**
 * Removes those of `listPrivateFiles` that `expired` picks. One that cannot be judged or removed
 * does not keep the others; after them the error counts every such file by its code.
 */
export async function removeExpiredPrivateFiles(
  root: string,
  relative: string,
  mine: RegExp,
  expired: (file: PrivateFile) => boolean | Promise<boolean>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const file of await listPrivateFiles(root, relative, mine)) {
    try {
      if (await expired(file)) await rm(resolve(root, relative, file.name), { force: true });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw Object.assign(
      new AggregateError(
        failures,
        `${FILES_NOT_REMOVED}: ${failures.length} in ${relative} (${countedCodes(failures)})`,
      ),
      { code: FILES_NOT_REMOVED },
    );
}
