import { lstat, mkdir, readdir } from "node:fs/promises";
import { resolve } from "node:path";

/** The name `randomUUID` gives, as a pattern for the names Lervo's own writers use. */
export const UUID_PATTERN = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";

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
      new Error(`private_state_directory_invalid: ${directory} is not a directory of its own`),
      { code: "private_state_directory_invalid" },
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
