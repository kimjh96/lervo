import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

/** The checkout-relative directory of the private state files. */
export const PRIVATE_STATE_DIRECTORY = ".lervo/state";

/**
 * Reads one private view: a file its writer makes again whole from the repository or the store.
 * Absent, over `maximumBytes`, and not JSON are all null, because the answer to each is the same,
 * making the view again, and nothing is lost by writing over it. A file that keeps what nothing
 * else holds is a record, not a view: `readPrivateRecord` moves an unreadable one aside instead
 * (pli_563773e2).
 */
export async function readPrivateStateView(
  root: string,
  file: string,
  maximumBytes: number,
): Promise<unknown> {
  try {
    const path = resolve(root, PRIVATE_STATE_DIRECTORY, file);
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > maximumBytes) return null;
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** A view over the bound its reader names. Nothing was written, and the view before it stays. */
export class PrivateViewTooLargeError extends Error {
  constructor(
    file: string,
    readonly bytes: number,
    maximumBytes: number,
  ) {
    super(`private_view_too_large: ${file} would hold ${bytes} bytes, over ${maximumBytes}`);
    this.name = "PrivateViewTooLargeError";
  }
}

/**
 * Replaces one private view atomically with mode 0600, refusing a linked directory. One over
 * `maximumBytes`, the bound its reader names, is refused: it would never read, and its writer
 * would make it again at every look. The view before it stays.
 */
export async function writePrivateStateView(
  root: string,
  file: string,
  value: unknown,
  maximumBytes: number,
): Promise<void> {
  const text = `${JSON.stringify(value)}\n`;
  const bytes = Buffer.byteLength(text);
  if (bytes > maximumBytes) throw new PrivateViewTooLargeError(file, bytes, maximumBytes);
  const directory = resolve(root, PRIVATE_STATE_DIRECTORY);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new Error("Unsafe Lervo state directory.");
  const temporary = resolve(directory, `.${file}-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(text);
    await handle.close();
    handle = undefined;
    await rename(temporary, resolve(directory, file));
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
}
