import { randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { PRIVATE_DIRECTORY_INVALID } from "./private-directory.js";

const OWNER_ONLY_FILE_MODE = 0o600;
const OWNER_ONLY_DIRECTORY_MODE = 0o700;
const PERMISSION_BITS = 0o777;

/**
 * Owner-only JSON files for ADR-0469 continuity state. Writes are atomic (temporary file plus
 * rename) with mode 0600 inside 0700 directories; symbolic links are refused at every level the
 * writer creates. Their paths are absolute and some lie in the owner's Lervo home, outside every
 * repository, so they cannot be written by `private-file-replace.ts`, whose place for files being
 * written is one directory of the repository.
 */
export async function ensurePrivateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw Object.assign(new Error("A private state directory is invalid."), {
      code: PRIVATE_DIRECTORY_INVALID,
    });
}

export async function writePrivateJsonFile(path: string, value: unknown): Promise<void> {
  await writePrivateTextFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * `writePrivateJsonFile`, unless the file holds exactly this value already: a writer that records
 * what it saw many times a minute then changes the file only when it saw something else.
 */
export async function writeChangedPrivateJsonFile(path: string, value: unknown): Promise<void> {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (!(await isPrivateFileOf(path, content))) await writePrivateTextFile(path, content);
}

/** Whether `path` is an owner-only regular file with this content; false when it cannot be read. */
async function isPrivateFileOf(path: string, content: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return (
      stat.isFile() &&
      (stat.mode & PERMISSION_BITS) === OWNER_ONLY_FILE_MODE &&
      stat.size === Buffer.byteLength(content) &&
      (await readFile(path, "utf8")) === content
    );
  } catch {
    // The write that follows meets the same obstacle and says so.
    return false;
  }
}

/** Writes `content` as an owner-only file, atomically, like `writePrivateJsonFile`. */
export async function writePrivateTextFile(path: string, content: string): Promise<void> {
  const target = resolve(path);
  const directory = dirname(target);
  await ensurePrivateDirectory(directory);
  const temporary = resolve(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { mode: OWNER_ONLY_FILE_MODE, flag: "wx" });
    await chmod(temporary, OWNER_ONLY_FILE_MODE);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Creates the file only when absent; returns false when another writer created it first. The whole
 * content appears at once, so a run cut while it writes never leaves a part of the file at `path`.
 * It is written to `draftPath` first, beside `path`. A caller that must find the draft of a cut run
 * again names it; whoever then removes it knows that `path` exists.
 */
export async function createPrivateJsonFile(
  path: string,
  value: unknown,
  draftPath = resolve(dirname(resolve(path)), `.${randomUUID()}.tmp`),
): Promise<boolean> {
  const target = resolve(path);
  await ensurePrivateDirectory(dirname(target));
  try {
    await writeFile(draftPath, `${JSON.stringify(value, null, 2)}\n`, {
      mode: OWNER_ONLY_FILE_MODE,
      flag: "wx",
    });
    await link(draftPath, target);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EEXIST") return false;
    // The draft is gone because another writer created the file and removed what lost to it.
    if (code === "ENOENT" && (await lstat(target).catch(() => null)) !== null) return false;
    throw error;
  } finally {
    await rm(draftPath, { force: true });
  }
}

/** `absent` for a missing file; `invalid` for a non-regular, oversized, or non-JSON file. */
export async function readPrivateJsonFile(
  path: string,
  maximumBytes: number,
): Promise<{ status: "absent" } | { status: "invalid" } | { status: "read"; value: unknown }> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > maximumBytes) return { status: "invalid" };
    return { status: "read", value: JSON.parse(await readFile(path, "utf8")) as unknown };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    return { status: "invalid" };
  }
}
